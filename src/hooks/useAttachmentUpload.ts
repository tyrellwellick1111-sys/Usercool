import { useCallback, useEffect, useRef, useState } from 'react';
import { classifyClientAttachmentFile } from '../shared/jarvisLogic';
import type { FileAttachment } from '../shared/types';
import {
  type AttachmentKind,
  shouldUseGeminiFilesApi,
  stripHeavyAttachmentState,
} from '../shared/uploadUtils';
import {
  getLocalAttachmentEntry,
  registerLocalAttachmentFile,
  registerResumeUploadFile,
  releaseLocalAttachment,
} from '../utils/attachmentStore';
import {
  type AuthFetchFn,
  cancelServerUpload,
  type ChunkUploadProgress,
  uploadFileInChunks,
} from '../utils/chunkedUploader';

interface PendingResumeInfo {
  kind: AttachmentKind;
  mimeType: string;
  uploadId: string;
}

export function useAttachmentUpload(params: {
  authFetch: AuthFetchFn;
  onSuccess: (attachment: FileAttachment) => void;
  onError: (message: string) => void;
}) {
  const { authFetch, onSuccess, onError } = params;
  const [uploadProgress, setUploadProgress] = useState<ChunkUploadProgress | null>(
    null
  );
  const [resumeInfo, setResumeInfo] = useState<PendingResumeInfo | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeUploadIdRef = useRef<string | undefined>(undefined);
  const isUploadingRef = useRef(false);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const clearUpload = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    if (activeUploadIdRef.current) {
      const uploadId = activeUploadIdRef.current;
      releaseLocalAttachment(uploadId);
      void cancelServerUpload(authFetch, uploadId).then((res) => {
        if (res.warning) onError(res.warning);
      });
      activeUploadIdRef.current = undefined;
    }
    isUploadingRef.current = false;
    setUploadProgress(null);
    setResumeInfo(null);
  }, [authFetch, onError]);

  const runChunkedUpload = useCallback(
    async (
      file: File,
      kind: AttachmentKind,
      mimeType: string,
      resumeUploadId?: string
    ) => {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      isUploadingRef.current = true;
      setResumeInfo(null);

      const outcome = await uploadFileInChunks({
        file,
        fileName: file.name || `upload.${kind}`,
        kind,
        mimeType,
        authFetch,
        abortSignal: controller.signal,
        resumeUploadId,
        onProgress: (p) => {
          if (p.uploadId) activeUploadIdRef.current = p.uploadId;
          setUploadProgress(p);
        },
      });

      isUploadingRef.current = false;
      abortControllerRef.current = null;

      if (outcome.ok) {
        if (activeUploadIdRef.current) {
          releaseLocalAttachment(activeUploadIdRef.current);
        }
        activeUploadIdRef.current = undefined;
        setUploadProgress(null);
        setResumeInfo(null);
        const slim = stripHeavyAttachmentState({
          name: outcome.file.name,
          mimeType: outcome.file.mimeType,
          kind: outcome.file.kind,
          sizeBytes: outcome.file.sizeBytes,
          fileUri: outcome.file.fileUri,
          geminiFileName: outcome.file.geminiFileName,
          uploadedAt: outcome.file.uploadedAt,
          expiresAt: outcome.file.expiresAt,
          storageMode: 'files_api',
        });
        if (slim) {
          onSuccess(slim);
        }
        return;
      }

      if (outcome.cancelled) {
        if (activeUploadIdRef.current) {
          releaseLocalAttachment(activeUploadIdRef.current);
        }
        activeUploadIdRef.current = undefined;
        setUploadProgress(null);
        setResumeInfo(null);
        return;
      }

      if (outcome.canResume && outcome.uploadId) {
        activeUploadIdRef.current = outcome.uploadId;
        registerResumeUploadFile({
          uploadId: outcome.uploadId,
          file,
          kind,
          mimeType,
        });
        setResumeInfo({
          kind,
          mimeType,
          uploadId: outcome.uploadId,
        });
      } else {
        if (outcome.uploadId) {
          releaseLocalAttachment(outcome.uploadId);
        }
        activeUploadIdRef.current = undefined;
        setUploadProgress(null);
        setResumeInfo(null);
      }

      onError(outcome.error);
    },
    [authFetch, onError, onSuccess]
  );

  const selectFile = useCallback(
    (file: File | undefined) => {
      if (!file) return;
      if (isUploadingRef.current) {
        onError('One upload at a time. Wait for or cancel the current upload first.');
        return;
      }

      const classified = classifyClientAttachmentFile({
        name: file.name || 'attachment',
        type: file.type || '',
        size: file.size,
      });

      if (!classified.ok) {
        onError(classified.error);
        return;
      }

      // Send ALL PDFs and every file over 8 MB through chunked binary upload -> Gemini Files API
      if (shouldUseGeminiFilesApi({ kind: classified.kind, sizeBytes: file.size })) {
        void runChunkedUpload(file, classified.kind, classified.mimeType);
        return;
      }

      if (file.size === 0) {
        onError('Attached file is empty.');
        return;
      }

      // Small images / text / code (<= 8 MB): store File handle outside React state/props
      const slimAttachment = registerLocalAttachmentFile({
        file,
        kind: classified.kind,
        mimeType: classified.mimeType,
      });
      onSuccess(slimAttachment);
    },
    [onError, onSuccess, runChunkedUpload]
  );

  const resumeUpload = useCallback(() => {
    if (!resumeInfo || isUploadingRef.current) return;
    const entry = getLocalAttachmentEntry(resumeInfo.uploadId);
    if (!entry) {
      setResumeInfo(null);
      onError('Upload file handle expired. Please choose the file again.');
      return;
    }
    void runChunkedUpload(
      entry.file,
      resumeInfo.kind,
      resumeInfo.mimeType,
      resumeInfo.uploadId
    );
  }, [onError, resumeInfo, runChunkedUpload]);

  return {
    uploadProgress,
    isUploading: Boolean(
      uploadProgress &&
        (uploadProgress.stage === 'uploading' || uploadProgress.stage === 'processing')
    ),
    selectFile,
    resumeUpload: resumeInfo ? resumeUpload : undefined,
    cancelUpload: clearUpload,
  };
}
