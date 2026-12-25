import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { extractSafeErrorTelemetry, sanitizeText } from '../src/shared/jarvisLogic.ts';
import type { UploadedFileRef, UploadStatusResponse } from '../src/shared/types.ts';
import {
  ABANDONED_UPLOAD_TTL_MS,
  type AttachmentKind,
  buildGeminiFileDeleteFailureMessage,
  classifyUploadOrGeminiFileError,
  computeGeminiExpiryIso,
  extractGeminiFileName,
  getLimitLabelForKind,
  getMaxBytesForKind,
  inspectMagicBytes,
  normalizeGeminiMimeType,
  UPLOAD_CHUNK_BYTES,
} from '../src/shared/uploadUtils.ts';
import {
  filesAi,
  type GeminiFilesClientLike,
  isGeminiConfigured,
} from './geminiClient.ts';

const DEFAULT_TMP_UPLOAD_DIR = path.resolve(process.cwd(), 'data', 'tmp-uploads');
export const MAX_RAW_CHUNK_BYTES = UPLOAD_CHUNK_BYTES + 1024 * 1024; // 4 MB + 1 MB safety margin

export interface UploadHttpError extends Error {
  status: number;
  code?: string;
  receivedBytes?: number;
  nextChunkIndex?: number;
}

function makeUploadError(
  status: number,
  message: string,
  extra?: Partial<UploadHttpError>
): UploadHttpError {
  const err = new Error(message) as UploadHttpError;
  err.status = status;
  if (extra) {
    Object.assign(err, extra);
  }
  return err;
}

interface UploadSessionRecord {
  id: string;
  userKey: string;
  name: string;
  kind: AttachmentKind;
  mimeType: string;
  tempPath: string;
  receivedBytes: number;
  status: UploadStatusResponse['status'];
  geminiFileName?: string;
  geminiUri?: string;
  error?: string;
  result?: UploadedFileRef;
  createdAtMs: number;
  lastActivityAtMs: number;
}

export interface UploadManagerOptions {
  tempDir?: string;
  filesClient?: GeminiFilesClientLike;
  geminiConfigured?: () => boolean;
  now?: () => number;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

const VALID_KINDS: ReadonlySet<string> = new Set(['pdf', 'image', 'text', 'code']);

export class ChunkedUploadManager {
  private readonly tempDir: string;
  private readonly filesClient: GeminiFilesClientLike;
  private readonly geminiConfigured: () => boolean;
  private readonly now: () => number;
  private readonly pollIntervalMs: number;
  private readonly maxPollAttempts: number;
  private readonly sleep: (ms: number) => Promise<void>;

  private readonly sessions = new Map<string, UploadSessionRecord>();
  private readonly activeByUser = new Map<string, string>();
  private dirReady = false;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: UploadManagerOptions = {}) {
    this.tempDir = path.resolve(options.tempDir ?? DEFAULT_TMP_UPLOAD_DIR);
    this.filesClient = options.filesClient ?? (filesAi as unknown as GeminiFilesClientLike);
    this.geminiConfigured = options.geminiConfigured ?? isGeminiConfigured;
    this.now = options.now ?? (() => Date.now());
    this.pollIntervalMs = options.pollIntervalMs ?? 1200;
    this.maxPollAttempts = options.maxPollAttempts ?? 25;
    this.sleep =
      options.sleep ??
      ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private async ensureTempDir(): Promise<void> {
    if (this.dirReady) return;
    await fs.mkdir(this.tempDir, { recursive: true, mode: 0o700 });
    this.dirReady = true;
  }

  private resolveSafeTempPath(uploadId: string): string {
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId)) {
      throw makeUploadError(400, 'Invalid upload identifier.');
    }
    const candidate = path.resolve(this.tempDir, `${uploadId}.part`);
    if (!candidate.startsWith(this.tempDir + path.sep)) {
      throw makeUploadError(400, 'Invalid upload storage path.');
    }
    return candidate;
  }

  private async safeRemoveTempFile(tempPath: string): Promise<void> {
    if (!tempPath.startsWith(this.tempDir + path.sep)) return;
    try {
      await fs.rm(tempPath, { force: true });
    } catch {
      // Ignore cleanup errors for missing temp files
    }
  }

  private releaseActiveLock(session: UploadSessionRecord) {
    if (this.activeByUser.get(session.userKey) === session.id) {
      this.activeByUser.delete(session.userKey);
    }
  }

  private requireOwnedSession(userKey: string, uploadId: string): UploadSessionRecord {
    const session = this.sessions.get(uploadId);
    if (!session || session.userKey !== userKey) {
      throw makeUploadError(
        404,
        'Upload session not found or expired. Please start the upload again.'
      );
    }
    return session;
  }

  startBackgroundCleanup(intervalMs = 5 * 60 * 1000): void {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      void this.cleanupAbandonedUploads().catch(() => undefined);
    }, intervalMs);
    this.cleanupTimer.unref?.();
  }

  stopBackgroundCleanup(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  async initUpload(params: {
    userKey: string;
    name: string;
    kind: string;
    mimeType?: string;
    totalSizeHint?: number;
  }): Promise<{
    uploadId: string;
    chunkSizeBytes: number;
    maxBytes: number;
    expiresInMinutes: number;
  }> {
    await this.cleanupAbandonedUploads();
    await this.ensureTempDir();

    const existingId = this.activeByUser.get(params.userKey);
    if (existingId) {
      const existing = this.sessions.get(existingId);
      if (
        existing &&
        (existing.status === 'uploading' ||
          existing.status === 'completing' ||
          existing.status === 'processing')
      ) {
        throw makeUploadError(
          409,
          `Another upload ("${existing.name}") is already in progress. Finish or cancel it before starting a new upload.`
        );
      }
      this.activeByUser.delete(params.userKey);
    }

    const kindRaw = sanitizeText(params.kind, 16).toLowerCase();
    if (!VALID_KINDS.has(kindRaw)) {
      throw makeUploadError(
        415,
        'Wrong file type. Allowed: PDFs (up to 150 MB), PNG/JPEG/WebP images (up to 50 MB), and text/code files (up to 10 MB).'
      );
    }
    const kind = kindRaw as AttachmentKind;
    const name = sanitizeText(params.name, 120) || 'upload';
    const rawMime = sanitizeText(params.mimeType ?? '', 64).toLowerCase();

    if (kind === 'image' && rawMime && !['image/png', 'image/jpeg', 'image/webp'].includes(rawMime)) {
      throw makeUploadError(415, 'Wrong file type: only PNG, JPEG, and WebP images are supported.');
    }
    if (kind === 'pdf' && rawMime && rawMime !== 'application/pdf') {
      throw makeUploadError(415, 'Wrong file type: expected a PDF file (application/pdf).');
    }

    const maxBytes = getMaxBytesForKind(kind);
    if (
      typeof params.totalSizeHint === 'number' &&
      Number.isFinite(params.totalSizeHint) &&
      params.totalSizeHint > maxBytes
    ) {
      throw makeUploadError(
        413,
        `File "${name}" is too large. Maximum allowed size for ${kind === 'pdf' ? 'PDFs' : kind === 'image' ? 'images' : 'text/code files'} is ${getLimitLabelForKind(kind)}.`
      );
    }

    const uploadId = `upl_${crypto.randomBytes(12).toString('hex')}`;
    const tempPath = this.resolveSafeTempPath(uploadId);
    await fs.writeFile(tempPath, Buffer.alloc(0), { mode: 0o600 });

    const nowMs = this.now();
    const session: UploadSessionRecord = {
      id: uploadId,
      userKey: params.userKey,
      name,
      kind,
      mimeType: rawMime || normalizeGeminiMimeType(kind, ''),
      tempPath,
      receivedBytes: 0,
      status: 'uploading',
      createdAtMs: nowMs,
      lastActivityAtMs: nowMs,
    };

    this.sessions.set(uploadId, session);
    this.activeByUser.set(params.userKey, uploadId);

    return {
      uploadId,
      chunkSizeBytes: UPLOAD_CHUNK_BYTES,
      maxBytes,
      expiresInMinutes: Math.round(ABANDONED_UPLOAD_TTL_MS / 60_000),
    };
  }

  async appendChunk(params: {
    userKey: string;
    uploadId: string;
    offset: number;
    chunkIndex?: number;
    data: Buffer;
  }): Promise<{
    receivedBytes: number;
    nextChunkIndex: number;
    duplicate?: boolean;
  }> {
    const session = this.requireOwnedSession(params.userKey, params.uploadId);
    if (session.status !== 'uploading') {
      throw makeUploadError(
        409,
        `Cannot append chunks while upload is "${session.status}".`
      );
    }

    const offset = Number(params.offset);
    if (!Number.isInteger(offset) || offset < 0) {
      throw makeUploadError(400, 'Invalid chunk offset.');
    }
    if (!Buffer.isBuffer(params.data) || params.data.length === 0) {
      throw makeUploadError(400, 'Empty upload chunk.');
    }
    if (params.data.length > MAX_RAW_CHUNK_BYTES) {
      throw makeUploadError(413, 'Single upload chunk exceeds the 4 MB chunk limit.');
    }

    // Idempotent retry if the client already sent this exact slice before a network drop
    if (offset < session.receivedBytes && offset + params.data.length <= session.receivedBytes) {
      session.lastActivityAtMs = this.now();
      return {
        receivedBytes: session.receivedBytes,
        nextChunkIndex: Math.ceil(session.receivedBytes / UPLOAD_CHUNK_BYTES),
        duplicate: true,
      };
    }

    if (offset !== session.receivedBytes) {
      throw makeUploadError(
        409,
        `Out-of-order upload chunk. Resume from byte offset ${session.receivedBytes}.`,
        {
          receivedBytes: session.receivedBytes,
          nextChunkIndex: Math.ceil(session.receivedBytes / UPLOAD_CHUNK_BYTES),
        }
      );
    }

    const maxBytes = getMaxBytesForKind(session.kind);
    const nextRealSize = session.receivedBytes + params.data.length;
    if (nextRealSize > maxBytes) {
      const msg = `File "${session.name}" is too large (${Math.round((nextRealSize / (1024 * 1024)) * 10) / 10} MB received). Maximum size for ${session.kind === 'pdf' ? 'PDFs' : session.kind === 'image' ? 'images' : 'text/code files'} is ${getLimitLabelForKind(session.kind)}.`;
      session.status = 'error';
      session.error = msg;
      this.releaseActiveLock(session);
      await this.safeRemoveTempFile(session.tempPath);
      throw makeUploadError(413, msg);
    }

    // Validate real file header magic bytes on the very first chunk
    if (offset === 0) {
      const headerSample = params.data.subarray(0, Math.min(params.data.length, 4096));
      const magic = inspectMagicBytes(session.kind, session.mimeType, headerSample);
      if (!magic.ok) {
        session.status = 'error';
        session.error = magic.error;
        this.releaseActiveLock(session);
        await this.safeRemoveTempFile(session.tempPath);
        throw makeUploadError(415, magic.error);
      }
    }

    let handle: fs.FileHandle | null = null;
    try {
      handle = await fs.open(session.tempPath, 'r+');
      let writtenTotal = 0;
      while (writtenTotal < params.data.length) {
        const { bytesWritten } = await handle.write(
          params.data,
          writtenTotal,
          params.data.length - writtenTotal,
          offset + writtenTotal
        );
        if (bytesWritten <= 0) {
          throw new Error('Short write while writing chunk to disk.');
        }
        writtenTotal += bytesWritten;
      }
      const stat = await handle.stat();
      if (stat.size > maxBytes) {
        session.status = 'error';
        const msg = `File "${session.name}" exceeds the ${getLimitLabelForKind(session.kind)} server limit.`;
        session.error = msg;
        this.releaseActiveLock(session);
        await this.safeRemoveTempFile(session.tempPath);
        throw makeUploadError(413, msg);
      }
      session.receivedBytes = stat.size;
      session.lastActivityAtMs = this.now();
    } finally {
      if (handle) {
        await handle.close().catch(() => undefined);
      }
    }

    return {
      receivedBytes: session.receivedBytes,
      nextChunkIndex: Math.ceil(session.receivedBytes / UPLOAD_CHUNK_BYTES),
    };
  }

  getUploadStatus(userKey: string, uploadId: string): UploadStatusResponse {
    const session = this.requireOwnedSession(userKey, uploadId);
    return {
      ok: true,
      uploadId: session.id,
      name: session.name,
      kind: session.kind,
      mimeType: session.mimeType,
      receivedBytes: session.receivedBytes,
      nextChunkIndex: Math.ceil(session.receivedBytes / UPLOAD_CHUNK_BYTES),
      chunkSizeBytes: UPLOAD_CHUNK_BYTES,
      status: session.status,
      ...(session.error ? { error: session.error } : {}),
      ...(session.result ? { result: session.result } : {}),
    };
  }

  async deleteGeminiFile(ref: {
    geminiFileName?: string | null;
    fileUri?: string | null;
    name?: string | null;
  }): Promise<{
    deleted: boolean;
    alreadyGone?: boolean;
    geminiFileName?: string;
    error?: string;
  }> {
    const resourceName = extractGeminiFileName(ref);
    if (!resourceName) {
      return { deleted: false };
    }
    const label = sanitizeText(ref.name ?? '', 80) || resourceName;
    if (!this.geminiConfigured()) {
      return {
        deleted: false,
        geminiFileName: resourceName,
        error: buildGeminiFileDeleteFailureMessage(label),
      };
    }
    if (typeof this.filesClient.files.delete !== 'function') {
      return {
        deleted: false,
        geminiFileName: resourceName,
        error: buildGeminiFileDeleteFailureMessage(label),
      };
    }

    try {
      await this.filesClient.files.delete({ name: resourceName });
      return { deleted: true, geminiFileName: resourceName };
    } catch (err) {
      const e = err as { status?: number; code?: string | number; message?: string };
      const status = typeof e?.status === 'number' ? e.status : Number(e?.code);
      const msg = String(e?.message ?? '').toLowerCase();
      if (
        status === 404 ||
        msg.includes('not found') ||
        msg.includes('not_found') ||
        msg.includes('404')
      ) {
        return { deleted: true, alreadyGone: true, geminiFileName: resourceName };
      }
      console.warn(
        '[Jarvis Uploads] Failed to delete Gemini file:',
        extractSafeErrorTelemetry(err)
      );
      return {
        deleted: false,
        geminiFileName: resourceName,
        error: buildGeminiFileDeleteFailureMessage(label),
      };
    }
  }

  async deleteGeminiFiles(
    refs: ReadonlyArray<{
      geminiFileName?: string | null;
      fileUri?: string | null;
      name?: string | null;
    }>
  ): Promise<{ deletedCount: number; warnings: string[] }> {
    const seen = new Set<string>();
    let deletedCount = 0;
    const warnings: string[] = [];

    for (const ref of refs) {
      const resourceName = extractGeminiFileName(ref);
      if (!resourceName || seen.has(resourceName)) continue;
      seen.add(resourceName);
      const outcome = await this.deleteGeminiFile(ref);
      if (outcome.deleted) {
        deletedCount += 1;
      } else if (outcome.error) {
        warnings.push(outcome.error);
      }
    }

    return { deletedCount, warnings };
  }

  async cancelUpload(
    userKey: string,
    uploadId: string
  ): Promise<{ cancelled: true; fileDeleted?: boolean; fileDeleteWarning?: string }> {
    const session = this.requireOwnedSession(userKey, uploadId);
    session.status = 'cancelled';
    session.lastActivityAtMs = this.now();
    this.releaseActiveLock(session);
    await this.safeRemoveTempFile(session.tempPath);
    if (session.geminiFileName || session.geminiUri) {
      const del = await this.deleteGeminiFile({
        geminiFileName: session.geminiFileName,
        fileUri: session.geminiUri,
        name: session.name,
      });
      return {
        cancelled: true,
        fileDeleted: del.deleted,
        ...(del.error ? { fileDeleteWarning: del.error } : {}),
      };
    }
    return { cancelled: true };
  }

  async completeUpload(userKey: string, uploadId: string): Promise<UploadedFileRef> {
    const session = this.requireOwnedSession(userKey, uploadId);
    if (session.status === 'active' && session.result) {
      return session.result;
    }
    if (session.status === 'cancelled') {
      throw makeUploadError(409, 'This upload was cancelled.');
    }
    if (!this.geminiConfigured()) {
      throw makeUploadError(
        503,
        'GEMINI_API_KEY is not configured on the server. Add it in Settings > Secrets first.'
      );
    }

    session.lastActivityAtMs = this.now();

    // Step 1: If not uploaded to Gemini Files API yet, verify disk file & stream from disk to Gemini
    if (!session.geminiFileName) {
      let realSize = 0;
      try {
        const stat = await fs.stat(session.tempPath);
        realSize = stat.size;
      } catch {
        this.releaseActiveLock(session);
        throw makeUploadError(
          410,
          'Temporary upload data is missing or expired. Please upload the file again.'
        );
      }

      const maxBytes = getMaxBytesForKind(session.kind);
      if (realSize <= 0) {
        await this.safeRemoveTempFile(session.tempPath);
        this.releaseActiveLock(session);
        throw makeUploadError(400, 'Uploaded file is empty (0 bytes).');
      }
      if (realSize > maxBytes) {
        await this.safeRemoveTempFile(session.tempPath);
        this.releaseActiveLock(session);
        throw makeUploadError(
          413,
          `File "${session.name}" exceeds the ${getLimitLabelForKind(session.kind)} limit.`
        );
      }

      session.receivedBytes = realSize;
      session.status = 'completing';

      try {
        const uploaded = await this.filesClient.files.upload({
          file: session.tempPath,
          config: {
            mimeType: normalizeGeminiMimeType(session.kind, session.mimeType),
            displayName: session.name,
          },
        });
        if (!uploaded?.name) {
          throw new Error('Gemini Files API did not return a file resource name.');
        }
        session.geminiFileName = uploaded.name;
        session.geminiUri = uploaded.uri;

        // Immediately delete server temp file once streamed to Gemini
        await this.safeRemoveTempFile(session.tempPath);

        if (uploaded.state === 'ACTIVE' && uploaded.uri) {
          return this.finalizeActiveSession(session, uploaded);
        }
        if (uploaded.state === 'FAILED') {
          await this.deleteGeminiFile({
            geminiFileName: session.geminiFileName,
            fileUri: session.geminiUri,
            name: session.name,
          });
          const msg = uploaded.error?.message || 'Gemini rejected this uploaded file.';
          throw new Error(msg);
        }
      } catch (err) {
        await this.safeRemoveTempFile(session.tempPath);
        this.releaseActiveLock(session);
        session.status = 'error';
        const classified = classifyUploadOrGeminiFileError(err);
        session.error = classified.message;
        throw makeUploadError(classified.status, classified.message, { code: classified.code });
      }
    }

    // Step 2: Poll Gemini Files API until state === 'ACTIVE'
    session.status = 'processing';
    try {
      for (let attempt = 0; attempt < this.maxPollAttempts; attempt++) {
        const meta = await this.filesClient.files.get({ name: session.geminiFileName! });
        if (meta.state === 'ACTIVE' && (meta.uri || session.geminiUri)) {
          return this.finalizeActiveSession(session, meta);
        }
        if (meta.state === 'FAILED') {
          await this.deleteGeminiFile({
            geminiFileName: session.geminiFileName,
            fileUri: session.geminiUri,
            name: session.name,
          });
          const errDetail = meta.error?.message || 'Gemini could not process this file.';
          const classified = classifyUploadOrGeminiFileError(new Error(errDetail));
          session.status = 'error';
          session.error = classified.message;
          this.releaseActiveLock(session);
          throw makeUploadError(classified.status, classified.message, {
            code: classified.code,
          });
        }
        if (attempt < this.maxPollAttempts - 1) {
          await this.sleep(this.pollIntervalMs);
        }
      }

      session.status = 'processing';
      session.error =
        'Your file is still processing on Gemini servers. Please wait a moment and try again.';
      throw makeUploadError(409, session.error, { code: 'still_processing' });
    } catch (err) {
      if ((err as UploadHttpError).code === 'still_processing') {
        throw err;
      }
      const classified = classifyUploadOrGeminiFileError(err);
      session.status = 'error';
      session.error = classified.message;
      this.releaseActiveLock(session);
      throw makeUploadError(classified.status, classified.message, { code: classified.code });
    }
  }

  private finalizeActiveSession(
    session: UploadSessionRecord,
    meta: {
      name?: string;
      uri?: string;
      mimeType?: string;
      expirationTime?: string;
    }
  ): UploadedFileRef {
    const uploadedAtMs = this.now();
    const fileUri = meta.uri || session.geminiUri || '';
    if (!fileUri) {
      throw makeUploadError(502, 'Gemini Files API returned ACTIVE state without a file URI.');
    }
    const result: UploadedFileRef = {
      name: session.name,
      mimeType: normalizeGeminiMimeType(session.kind, meta.mimeType || session.mimeType),
      kind: session.kind,
      sizeBytes: session.receivedBytes,
      fileUri,
      geminiFileName: meta.name || session.geminiFileName,
      uploadedAt: new Date(uploadedAtMs).toISOString(),
      expiresAt: computeGeminiExpiryIso(uploadedAtMs, meta.expirationTime),
    };
    session.status = 'active';
    session.error = undefined;
    session.result = result;
    this.releaseActiveLock(session);
    return result;
  }

  async cleanupAbandonedUploads(nowMs = this.now()): Promise<{
    removedSessions: number;
    removedOrphanFiles: number;
  }> {
    let removedSessions = 0;
    let removedOrphanFiles = 0;

    for (const [id, session] of this.sessions.entries()) {
      const ageMs = nowMs - session.lastActivityAtMs;
      const isAbandoned =
        (session.status === 'uploading' ||
          session.status === 'completing' ||
          session.status === 'processing') &&
        ageMs >= ABANDONED_UPLOAD_TTL_MS;
      const isOldTerminal =
        (session.status === 'cancelled' ||
          session.status === 'error' ||
          session.status === 'active') &&
        ageMs >= ABANDONED_UPLOAD_TTL_MS * 2;

      if (isAbandoned || isOldTerminal) {
        // Only auto-delete Gemini remote files for abandoned/incomplete sessions, never active chat files
        if (isAbandoned && (session.geminiFileName || session.geminiUri)) {
          await this.deleteGeminiFile({
            geminiFileName: session.geminiFileName,
            fileUri: session.geminiUri,
            name: session.name,
          });
        }
        await this.safeRemoveTempFile(session.tempPath);
        this.releaseActiveLock(session);
        this.sessions.delete(id);
        removedSessions += 1;
      }
    }

    try {
      const entries = await fs.readdir(this.tempDir);
      for (const entry of entries) {
        if (!entry.endsWith('.part')) continue;
        const full = path.resolve(this.tempDir, entry);
        if (!full.startsWith(this.tempDir + path.sep)) continue;
        const id = entry.slice(0, -'.part'.length);
        const owner = this.sessions.get(id);
        if (!owner) {
          const stat = await fs.stat(full).catch(() => null);
          if (!stat || nowMs - stat.mtimeMs >= ABANDONED_UPLOAD_TTL_MS) {
            await this.safeRemoveTempFile(full);
            removedOrphanFiles += 1;
          }
        }
      }
    } catch {
      // Temp directory may not exist yet
    }

    return { removedSessions, removedOrphanFiles };
  }
}

export const uploadManager = new ChunkedUploadManager();
