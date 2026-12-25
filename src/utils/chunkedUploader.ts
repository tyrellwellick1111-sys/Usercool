import type { ChunkUploadStage, UploadedFileRef } from '../shared/types';
import {
  type AttachmentKind,
  CHUNK_UPLOAD_MAX_RETRIES,
  classifyUploadOrGeminiFileError,
  UPLOAD_CHUNK_BYTES,
} from '../shared/uploadUtils';

export type AuthFetchFn = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

export interface ChunkUploadProgress {
  uploadId?: string;
  fileName: string;
  kind: AttachmentKind;
  totalBytes: number;
  uploadedBytes: number;
  percent: number;
  stage: ChunkUploadStage;
  statusText: string;
  attempt: number;
  error?: string;
  canResume?: boolean;
}

export type ChunkedUploadOutcome =
  | { ok: true; file: UploadedFileRef }
  | {
      ok: false;
      cancelled?: boolean;
      canResume: boolean;
      uploadId?: string;
      receivedBytes?: number;
      error: string;
    };

function isNonRetryableStatus(status: number): boolean {
  return (
    status === 400 ||
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 410 ||
    status === 413 ||
    status === 415 ||
    status === 422
  );
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function cancelServerUpload(
  authFetch: AuthFetchFn,
  uploadId: string
): Promise<{ warning?: string }> {
  try {
    const res = await authFetch(`/api/uploads/${encodeURIComponent(uploadId)}`, {
      method: 'DELETE',
    });
    const data = (await res.json().catch(() => ({}))) as {
      fileDeleteWarning?: string;
    };
    return data.fileDeleteWarning ? { warning: data.fileDeleteWarning } : {};
  } catch {
    return {};
  }
}

export async function deleteRemoteGeminiFile(
  authFetch: AuthFetchFn,
  ref: { geminiFileName?: string; fileUri?: string; name?: string }
): Promise<{ deleted: boolean; warning?: string }> {
  if (!ref.geminiFileName && !ref.fileUri) {
    return { deleted: false };
  }
  const label = ref.name?.trim() ? `"${ref.name.trim()}"` : 'the uploaded file';
  try {
    const res = await authFetch('/api/uploads/delete-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(ref.geminiFileName ? { geminiFileName: ref.geminiFileName } : {}),
        ...(ref.fileUri ? { fileUri: ref.fileUri } : {}),
        ...(ref.name ? { name: ref.name } : {}),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      deleted?: boolean;
      warning?: string;
      error?: string;
    };
    if (!res.ok) {
      return {
        deleted: false,
        warning:
          data.warning ||
          data.error ||
          `Could not delete ${label} from Gemini Files right now. It will auto-expire within 48 hours.`,
      };
    }
    return {
      deleted: Boolean(data.deleted),
      ...(data.warning ? { warning: data.warning } : {}),
    };
  } catch {
    return {
      deleted: false,
      warning: `Could not delete ${label} from Gemini Files right now. It will auto-expire within 48 hours.`,
    };
  }
}

export async function uploadFileInChunks(params: {
  file: Blob & { name?: string };
  fileName: string;
  kind: AttachmentKind;
  mimeType: string;
  authFetch: AuthFetchFn;
  onProgress: (progress: ChunkUploadProgress) => void;
  abortSignal?: AbortSignal;
  resumeUploadId?: string;
  maxRetriesPerChunk?: number;
}): Promise<ChunkedUploadOutcome> {
  const {
    file,
    fileName,
    kind,
    mimeType,
    authFetch,
    onProgress,
    abortSignal,
    resumeUploadId,
    maxRetriesPerChunk = CHUNK_UPLOAD_MAX_RETRIES,
  } = params;

  const totalBytes = file.size;
  let uploadId = resumeUploadId;
  let offset = 0;
  let chunkSizeBytes = UPLOAD_CHUNK_BYTES;

  const emit = (patch: Partial<ChunkUploadProgress>) => {
    const uploaded = patch.uploadedBytes ?? offset;
    const pct =
      patch.percent ??
      (totalBytes > 0 ? Math.min(100, Math.round((uploaded / totalBytes) * 100)) : 0);
    onProgress({
      uploadId,
      fileName,
      kind,
      totalBytes,
      uploadedBytes: uploaded,
      percent: pct,
      stage: patch.stage ?? 'uploading',
      statusText: patch.statusText ?? `Uploading (${pct}%)`,
      attempt: patch.attempt ?? 1,
      error: patch.error,
      canResume: patch.canResume,
    });
  };

  try {
    if (uploadId) {
      emit({
        stage: 'uploading',
        statusText: 'Checking resume checkpoint...',
      });
      const statusRes = await authFetch(
        `/api/uploads/${encodeURIComponent(uploadId)}`,
        { signal: abortSignal }
      );
      if (statusRes.ok) {
        const statusData = (await statusRes.json()) as {
          status?: string;
          receivedBytes?: number;
          chunkSizeBytes?: number;
          result?: UploadedFileRef;
        };
        if (statusData.status === 'active' && statusData.result) {
          emit({
            uploadedBytes: totalBytes,
            percent: 100,
            stage: 'active',
            statusText: 'File ready',
          });
          return { ok: true, file: statusData.result };
        }
        if (statusData.status === 'processing') {
          offset = totalBytes;
        } else if (
          typeof statusData.receivedBytes === 'number' &&
          statusData.receivedBytes >= 0
        ) {
          offset = Math.min(totalBytes, statusData.receivedBytes);
          if (statusData.chunkSizeBytes && statusData.chunkSizeBytes > 0) {
            chunkSizeBytes = statusData.chunkSizeBytes;
          }
        }
      } else {
        uploadId = undefined;
        offset = 0;
      }
    }

    if (!uploadId) {
      emit({
        uploadedBytes: 0,
        percent: 0,
        stage: 'uploading',
        statusText: 'Starting secure chunked upload...',
      });
      const initRes = await authFetch('/api/uploads/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortSignal,
        body: JSON.stringify({
          name: fileName,
          kind,
          mimeType,
          totalSizeHint: totalBytes,
        }),
      });
      const initBody = (await initRes.json().catch(() => ({}))) as {
        uploadId?: string;
        chunkSizeBytes?: number;
        error?: string;
      };
      if (!initRes.ok || !initBody.uploadId) {
        const msg =
          initBody.error ||
          classifyUploadOrGeminiFileError(
            Object.assign(new Error('Could not initialize upload.'), {
              status: initRes.status,
            })
          ).message;
        emit({
          stage: 'error',
          statusText: msg,
          error: msg,
          canResume: false,
        });
        return {
          ok: false,
          canResume: false,
          error: msg,
        };
      }
      uploadId = initBody.uploadId;
      if (initBody.chunkSizeBytes && initBody.chunkSizeBytes > 0) {
        chunkSizeBytes = initBody.chunkSizeBytes;
      }
    }

    const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkSizeBytes));

    while (offset < totalBytes) {
      if (abortSignal?.aborted) {
        await cancelServerUpload(authFetch, uploadId);
        emit({ stage: 'cancelled', statusText: 'Upload cancelled.', canResume: false });
        return {
          ok: false,
          cancelled: true,
          canResume: false,
          error: 'Upload cancelled.',
        };
      }

      const chunkIndex = Math.floor(offset / chunkSizeBytes);
      const end = Math.min(totalBytes, offset + chunkSizeBytes);
      const slice = file.slice(offset, end);

      let chunkAckBytes: number | null = null;
      let lastChunkError = 'Network connection interrupted while uploading.';
      let canRetry = true;

      for (let attempt = 1; attempt <= maxRetriesPerChunk + 1; attempt++) {
        emit({
          uploadedBytes: offset,
          percent: Math.min(98, Math.round((offset / totalBytes) * 100)),
          stage: 'uploading',
          attempt,
          statusText:
            attempt > 1
              ? `Retrying part ${chunkIndex + 1}/${totalChunks} (attempt ${attempt}/${maxRetriesPerChunk + 1})...`
              : `Uploading part ${chunkIndex + 1} of ${totalChunks}...`,
        });

        try {
          const chunkRes = await authFetch(
            `/api/uploads/${encodeURIComponent(uploadId)}/chunk`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/octet-stream',
                'X-Chunk-Offset': String(offset),
                'X-Chunk-Index': String(chunkIndex),
              },
              signal: abortSignal,
              body: slice,
            }
          );

          const chunkData = (await chunkRes.json().catch(() => ({}))) as {
            receivedBytes?: number;
            error?: string;
          };

          if (chunkRes.ok) {
            chunkAckBytes =
              typeof chunkData.receivedBytes === 'number'
                ? chunkData.receivedBytes
                : end;
            break;
          }

          if (
            chunkRes.status === 409 &&
            typeof chunkData.receivedBytes === 'number' &&
            chunkData.receivedBytes >= 0 &&
            chunkData.receivedBytes <= totalBytes
          ) {
            chunkAckBytes = chunkData.receivedBytes;
            break;
          }

          lastChunkError =
            chunkData.error ||
            classifyUploadOrGeminiFileError(
              Object.assign(new Error('Chunk upload rejected.'), {
                status: chunkRes.status,
              })
            ).message;

          if (isNonRetryableStatus(chunkRes.status)) {
            canRetry = false;
            break;
          }
        } catch (err) {
          if ((err as { name?: string })?.name === 'AbortError') {
            await cancelServerUpload(authFetch, uploadId);
            emit({
              stage: 'cancelled',
              statusText: 'Upload cancelled.',
              canResume: false,
            });
            return {
              ok: false,
              cancelled: true,
              canResume: false,
              error: 'Upload cancelled.',
            };
          }
          lastChunkError = classifyUploadOrGeminiFileError(err).message;
        }

        if (attempt <= maxRetriesPerChunk && canRetry) {
          await waitMs(400 * attempt, abortSignal);
        }
      }

      if (chunkAckBytes === null) {
        const resumable = canRetry && offset >= 0;
        if (!resumable && uploadId) {
          await cancelServerUpload(authFetch, uploadId);
        }
        emit({
          stage: resumable ? 'paused' : 'error',
          statusText: lastChunkError,
          error: lastChunkError,
          canResume: resumable,
        });
        return {
          ok: false,
          canResume: resumable,
          uploadId: resumable ? uploadId : undefined,
          receivedBytes: offset,
          error: lastChunkError,
        };
      }

      offset = chunkAckBytes;
      emit({
        uploadedBytes: offset,
        percent: Math.min(98, Math.round((offset / totalBytes) * 100)),
        stage: 'uploading',
        statusText: `Uploaded ${Math.min(98, Math.round((offset / totalBytes) * 100))}%`,
      });
    }

    // Complete upload & wait for Gemini Files API state === ACTIVE
    for (let completeAttempt = 1; completeAttempt <= 6; completeAttempt++) {
      if (abortSignal?.aborted) {
        await cancelServerUpload(authFetch, uploadId);
        emit({ stage: 'cancelled', statusText: 'Upload cancelled.', canResume: false });
        return {
          ok: false,
          cancelled: true,
          canResume: false,
          error: 'Upload cancelled.',
        };
      }

      emit({
        uploadedBytes: totalBytes,
        percent: 99,
        stage: 'processing',
        statusText:
          completeAttempt === 1
            ? 'Preparing file in Gemini Files API...'
            : 'File still processing on Gemini servers...',
      });

      const completeRes = await authFetch(
        `/api/uploads/${encodeURIComponent(uploadId)}/complete`,
        {
          method: 'POST',
          signal: abortSignal,
        }
      );
      const completeBody = (await completeRes.json().catch(() => ({}))) as {
        ok?: boolean;
        file?: UploadedFileRef;
        code?: string;
        error?: string;
      };

      if (completeRes.ok && completeBody.file) {
        emit({
          uploadedBytes: totalBytes,
          percent: 100,
          stage: 'active',
          statusText: 'Ready',
        });
        return { ok: true, file: completeBody.file };
      }

      if (
        completeRes.status === 409 &&
        completeBody.code === 'still_processing' &&
        completeAttempt < 6
      ) {
        await waitMs(1500, abortSignal);
        continue;
      }

      const errorMsg =
        completeBody.error ||
        classifyUploadOrGeminiFileError(
          Object.assign(new Error('Could not process uploaded file.'), {
            status: completeRes.status,
          })
        ).message;
      const resumable =
        completeRes.status === 409 ||
        completeRes.status === 503 ||
        completeRes.status === 504;
      emit({
        stage: resumable ? 'paused' : 'error',
        statusText: errorMsg,
        error: errorMsg,
        canResume: resumable,
      });
      return {
        ok: false,
        canResume: resumable,
        uploadId: resumable ? uploadId : undefined,
        receivedBytes: totalBytes,
        error: errorMsg,
      };
    }

    const timeoutMsg =
      'Your file is still processing on Gemini servers. Click Resume in a moment to finish attaching it.';
    emit({
      stage: 'paused',
      statusText: timeoutMsg,
      error: timeoutMsg,
      canResume: true,
    });
    return {
      ok: false,
      canResume: true,
      uploadId,
      receivedBytes: totalBytes,
      error: timeoutMsg,
    };
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') {
      if (uploadId) {
        await cancelServerUpload(authFetch, uploadId);
      }
      emit({ stage: 'cancelled', statusText: 'Upload cancelled.', canResume: false });
      return {
        ok: false,
        cancelled: true,
        canResume: false,
        error: 'Upload cancelled.',
      };
    }
    const msg = classifyUploadOrGeminiFileError(err).message;
    emit({
      stage: 'paused',
      statusText: msg,
      error: msg,
      canResume: Boolean(uploadId),
    });
    return {
      ok: false,
      canResume: Boolean(uploadId),
      uploadId,
      receivedBytes: offset,
      error: msg,
    };
  }
}
