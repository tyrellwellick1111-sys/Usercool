import { MAX_TEXT_ATTACHMENT_CHARS } from '../shared/jarvisLogic';
import type { FileAttachment } from '../shared/types';
import {
  type AttachmentKind,
  MAX_IMAGE_THUMBNAIL_BYTES,
  stripHeavyAttachmentState,
} from '../shared/uploadUtils';

interface LocalAttachmentEntry {
  file: File;
  kind: AttachmentKind;
  mimeType: string;
  thumbnailUrl?: string;
}

const localAttachments = new Map<string, LocalAttachmentEntry>();

function generateLocalId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image attachment.'));
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const base64 = result.split(',')[1] || '';
      if (!base64) {
        reject(new Error('Failed to read image attachment.'));
        return;
      }
      resolve(base64);
    };
    reader.readAsDataURL(file);
  });
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read text or code attachment.'));
    reader.onloadend = () => {
      const rawText = String(reader.result || '');
      if (!rawText.trim()) {
        reject(new Error('Attached text or code file is empty.'));
        return;
      }
      resolve(rawText.slice(0, MAX_TEXT_ATTACHMENT_CHARS));
    };
    reader.readAsText(file);
  });
}

/**
 * Stores the raw browser File outside React state/props.
 * Returns only lightweight metadata (name, size, type, uploadId, optional small blob: thumbnail).
 */
export function registerLocalAttachmentFile(params: {
  file: File;
  kind: AttachmentKind;
  mimeType: string;
  uploadId?: string;
}): FileAttachment {
  const { file, kind, mimeType } = params;
  const uploadId = params.uploadId || generateLocalId('local');

  let thumbnailUrl: string | undefined;
  if (
    kind === 'image' &&
    file.size > 0 &&
    file.size < MAX_IMAGE_THUMBNAIL_BYTES &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    thumbnailUrl = URL.createObjectURL(file);
  }

  localAttachments.set(uploadId, {
    file,
    kind,
    mimeType,
    thumbnailUrl,
  });

  return stripHeavyAttachmentState({
    uploadId,
    name: file.name || (kind === 'image' ? 'image.png' : 'notes.txt'),
    mimeType,
    kind,
    sizeBytes: file.size,
    storageMode: 'inline',
    thumbnailUrl,
  }) as FileAttachment;
}

export function registerResumeUploadFile(params: {
  uploadId: string;
  file: File;
  kind: AttachmentKind;
  mimeType: string;
}): void {
  const existing = localAttachments.get(params.uploadId);
  localAttachments.set(params.uploadId, {
    file: params.file,
    kind: params.kind,
    mimeType: params.mimeType,
    thumbnailUrl: existing?.thumbnailUrl,
  });
}

export function getLocalAttachmentEntry(
  uploadId?: string | null
): LocalAttachmentEntry | undefined {
  if (!uploadId) return undefined;
  return localAttachments.get(uploadId);
}

export function releaseLocalAttachment(uploadId?: string | null): void {
  if (!uploadId) return;
  const entry = localAttachments.get(uploadId);
  if (entry?.thumbnailUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(entry.thumbnailUrl);
    } catch {
      // Ignore revoke failures
    }
  }
  localAttachments.delete(uploadId);
}

export function clearAllLocalAttachments(): void {
  for (const uploadId of Array.from(localAttachments.keys())) {
    releaseLocalAttachment(uploadId);
  }
}

/**
 * Hydrates base64/text ONLY inside async network request submission,
 * never storing the payload inside React state, props, or localStorage.
 */
export async function hydrateAttachmentForRequest(
  att: FileAttachment | null | undefined
): Promise<FileAttachment | null> {
  if (!att) return null;

  if (att.fileUri) {
    return {
      name: att.name,
      mimeType: att.mimeType,
      kind: att.kind,
      sizeBytes: att.sizeBytes,
      fileUri: att.fileUri,
      ...(att.geminiFileName ? { geminiFileName: att.geminiFileName } : {}),
      ...(att.uploadedAt ? { uploadedAt: att.uploadedAt } : {}),
      ...(att.expiresAt ? { expiresAt: att.expiresAt } : {}),
      storageMode: 'files_api',
    };
  }

  if (!att.uploadId) {
    throw new Error('Attachment data is unavailable. Please attach the file again.');
  }

  const entry = localAttachments.get(att.uploadId);
  if (!entry) {
    throw new Error('Attachment is no longer in memory. Please re-attach the file.');
  }

  if (entry.kind === 'image') {
    const dataBase64 = await readFileAsBase64(entry.file);
    return {
      name: att.name,
      mimeType: entry.mimeType,
      kind: 'image',
      sizeBytes: att.sizeBytes,
      dataBase64,
      storageMode: 'inline',
    };
  }

  const textContent = await readFileAsText(entry.file);
  return {
    name: att.name,
    mimeType: entry.mimeType,
    kind: entry.kind,
    sizeBytes: att.sizeBytes,
    textContent,
    storageMode: 'inline',
  };
}

export async function hydrateInlineContentFromUploadId(
  uploadId: string
): Promise<{ dataBase64?: string; textContent?: string }> {
  const entry = localAttachments.get(uploadId);
  if (!entry) {
    throw new Error('Attachment is no longer in memory. Please re-attach the file.');
  }
  if (entry.kind === 'image') {
    return { dataBase64: await readFileAsBase64(entry.file) };
  }
  return { textContent: await readFileAsText(entry.file) };
}
