import type { FileAttachment, UploadedFileRef } from './types.ts';

export const MAX_PDF_ATTACHMENT_BYTES = 150 * 1024 * 1024; // 150 MB
export const MAX_IMAGE_ATTACHMENT_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_TEXT_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_ATTACHMENT_BYTES = MAX_PDF_ATTACHMENT_BYTES; // 150 MB overall cap
export const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB raw binary chunk size
export const GEMINI_FILES_THRESHOLD_BYTES = 8 * 1024 * 1024; // Use Gemini Files API > 8 MB (and all PDFs)
export const MAX_INLINE_BASE64_BYTES = 8 * 1024 * 1024; // Reject huge base64 JSON payloads
export const MAX_IMAGE_THUMBNAIL_BYTES = 2 * 1024 * 1024; // Only render thumbnails for images under 2 MB
export const GEMINI_FILE_TTL_MS = 48 * 60 * 60 * 1000; // 48 hours
export const ABANDONED_UPLOAD_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const MAX_UPLOAD_CONCURRENCY_PER_USER = 1;
export const CHUNK_UPLOAD_MAX_RETRIES = 3;

export type AttachmentKind = 'image' | 'text' | 'code' | 'pdf';

export function getMaxBytesForKind(kind: AttachmentKind): number {
  switch (kind) {
    case 'pdf':
      return MAX_PDF_ATTACHMENT_BYTES;
    case 'image':
      return MAX_IMAGE_ATTACHMENT_BYTES;
    case 'text':
    case 'code':
      return MAX_TEXT_ATTACHMENT_BYTES;
  }
}

export function getLimitLabelForKind(kind: AttachmentKind): string {
  switch (kind) {
    case 'pdf':
      return '150 MB';
    case 'image':
      return '50 MB';
    case 'text':
    case 'code':
      return '10 MB';
  }
}

export function shouldUseGeminiFilesApi(params: {
  kind: AttachmentKind;
  sizeBytes: number;
}): boolean {
  if (params.kind === 'pdf') return true;
  return Number.isFinite(params.sizeBytes) && params.sizeBytes > GEMINI_FILES_THRESHOLD_BYTES;
}

export function normalizeGeminiMimeType(
  kind: AttachmentKind,
  mimeType: string
): string {
  if (kind === 'pdf') return 'application/pdf';
  if (kind === 'image') {
    const clean = mimeType.trim().toLowerCase();
    if (clean === 'image/png' || clean === 'image/jpeg' || clean === 'image/webp') {
      return clean;
    }
    return 'image/jpeg';
  }
  return 'text/plain';
}

export function computeGeminiExpiryIso(
  uploadedAtMs = Date.now(),
  providerExpirationIso?: string | null
): string {
  const defaultExpiry = uploadedAtMs + GEMINI_FILE_TTL_MS;
  if (providerExpirationIso) {
    const parsed = Date.parse(providerExpirationIso);
    if (Number.isFinite(parsed) && parsed > uploadedAtMs) {
      return new Date(Math.min(parsed, defaultExpiry)).toISOString();
    }
  }
  return new Date(defaultExpiry).toISOString();
}

export function isUploadedFileExpired(
  expiresAt?: string | null,
  nowMs = Date.now()
): boolean {
  if (!expiresAt) return false;
  const parsed = Date.parse(expiresAt);
  if (!Number.isFinite(parsed)) return false;
  return nowMs >= parsed;
}

export function formatRemainingFileLifetime(
  expiresAt?: string | null,
  nowMs = Date.now()
): string {
  if (!expiresAt) return 'Expires 48 hours after upload';
  const parsed = Date.parse(expiresAt);
  if (!Number.isFinite(parsed)) return 'Expires 48 hours after upload';
  const diffMs = parsed - nowMs;
  if (diffMs <= 0) {
    return 'Expired after 48 hours';
  }
  const totalMinutes = Math.floor(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours >= 1) {
    return `Active (${hours}h ${mins}m left of 48h window)`;
  }
  return `Active (${Math.max(1, mins)}m left of 48h window)`;
}

export function buildExpiredFileNotice(fileName?: string): string {
  const label = fileName?.trim() ? `"${fileName.trim()}"` : 'that uploaded file';
  return `Notice: ${label} expired after 48 hours on Gemini Files and is no longer available. Please upload the file again to continue working with it.`;
}

export function isValidGeminiFileUri(uri: unknown): uri is string {
  if (typeof uri !== 'string') return false;
  const trimmed = uri.trim();
  return (
    /^https:\/\/generativelanguage\.googleapis\.com\/v1(?:beta)?\/files\/[a-zA-Z0-9._-]+$/.test(
      trimmed
    ) || /^https:\/\/[a-zA-Z0-9.-]+\/files\/[a-zA-Z0-9._-]+$/.test(trimmed)
  );
}

const VALID_GEMINI_FILE_NAME_RE = /^files\/[a-zA-Z0-9._-]+$/;

export function extractGeminiFileName(
  ref?: {
    geminiFileName?: string | null;
    fileUri?: string | null;
  } | null
): string | null {
  if (!ref) return null;
  if (typeof ref.geminiFileName === 'string') {
    const cleaned = ref.geminiFileName.trim();
    if (VALID_GEMINI_FILE_NAME_RE.test(cleaned)) {
      return cleaned;
    }
  }
  if (typeof ref.fileUri === 'string') {
    const trimmed = ref.fileUri.trim();
    const match = trimmed.match(/\/files\/([a-zA-Z0-9._-]+)(?:[?#]|$)/);
    if (match?.[1]) {
      return `files/${match[1]}`;
    }
  }
  return null;
}

export function buildGeminiFileDeleteFailureMessage(label?: string): string {
  const cleanLabel = typeof label === 'string' ? label.trim().slice(0, 80) : '';
  const subject = cleanLabel ? `"${cleanLabel}"` : 'the uploaded file';
  return `Could not delete ${subject} from Gemini Files right now. It will auto-expire within 48 hours.`;
}

export function collectUniqueGeminiFileRefs(
  messages: ReadonlyArray<{ uploadedFileRef?: UploadedFileRef | null }>
): Array<{ geminiFileName: string; fileUri: string; name: string }> {
  const seen = new Set<string>();
  const refs: Array<{ geminiFileName: string; fileUri: string; name: string }> = [];
  for (const msg of messages) {
    const ref = msg.uploadedFileRef;
    if (!ref) continue;
    const geminiFileName = extractGeminiFileName(ref);
    if (!geminiFileName || seen.has(geminiFileName)) continue;
    seen.add(geminiFileName);
    refs.push({
      geminiFileName,
      fileUri: ref.fileUri,
      name: ref.name,
    });
  }
  return refs;
}

export function inspectMagicBytes(
  kind: AttachmentKind,
  mimeType: string,
  bytes: Uint8Array
): { ok: true } | { ok: false; error: string } {
  if (!bytes || bytes.length === 0) {
    return {
      ok: false,
      error: 'The uploaded file is empty (0 bytes). Please choose a valid file.',
    };
  }

  if (kind === 'pdf') {
    // Allow optional UTF-8 BOM / leading whitespace within the first 64 bytes
    const headLen = Math.min(bytes.length, 64);
    let ascii = '';
    for (let i = 0; i < headLen; i++) {
      ascii += String.fromCharCode(bytes[i]);
    }
    if (!ascii.includes('%PDF-')) {
      return {
        ok: false,
        error:
          'Wrong file type: this file does not look like a real PDF (missing %PDF- signature). Please upload a valid PDF document.',
      };
    }
    return { ok: true };
  }

  if (kind === 'image') {
    const isPng =
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a;
    const isJpeg =
      bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff;
    const isWebp =
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50;

    if (!isPng && !isJpeg && !isWebp) {
      return {
        ok: false,
        error:
          'Wrong file type: only real PNG, JPEG, and WebP images are supported.',
      };
    }
    const cleanMime = mimeType.trim().toLowerCase();
    if (
      (cleanMime === 'image/png' && !isPng) ||
      (cleanMime === 'image/jpeg' && !isJpeg) ||
      (cleanMime === 'image/webp' && !isWebp)
    ) {
      return {
        ok: false,
        error:
          'Wrong file type: image contents do not match the declared PNG, JPEG, or WebP format.',
      };
    }
    return { ok: true };
  }

  // Text or code: reject binary executables, PDFs, ZIPs, images, or NUL-containing binaries
  const checkLen = Math.min(bytes.length, 4096);
  const isExe = bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a; // MZ
  const isElf =
    bytes.length >= 4 &&
    bytes[0] === 0x7f &&
    bytes[1] === 0x45 &&
    bytes[2] === 0x4c &&
    bytes[3] === 0x46;
  const isZip =
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;
  if (isExe || isElf || isZip) {
    return {
      ok: false,
      error:
        'Wrong file type: binary executables and archive files cannot be uploaded as text or code.',
    };
  }
  for (let i = 0; i < checkLen; i++) {
    if (bytes[i] === 0x00) {
      return {
        ok: false,
        error:
          'Wrong file type: binary content detected inside a text/code attachment.',
      };
    }
  }
  return { ok: true };
}

export function classifyUploadOrGeminiFileError(err: unknown): {
  status: number;
  code:
    | 'too_large'
    | 'wrong_type'
    | 'too_many_pages'
    | 'still_processing'
    | 'expired'
    | 'quota'
    | 'network'
    | 'conflict'
    | 'unknown';
  message: string;
} {
  const errObj = err as { status?: unknown; code?: unknown } | null;
  const explicitStatus = typeof errObj?.status === 'number' ? errObj.status : 0;
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const upper = raw.toUpperCase();

  if (
    explicitStatus === 413 ||
    upper.includes('TOO LARGE') ||
    upper.includes('EXCEEDS THE') ||
    upper.includes('PAYLOAD TOO LARGE') ||
    upper.includes('MAXIMUM ALLOWED')
  ) {
    return {
      status: 413,
      code: 'too_large',
      message:
        raw ||
        'File is too large. Limits are 150 MB for PDFs, 50 MB for images, and 10 MB for text or code files.',
    };
  }

  if (
    upper.includes('1000 PAGES') ||
    upper.includes('1,000 PAGES') ||
    upper.includes('PAGE LIMIT') ||
    upper.includes('MAXIMUM NUMBER OF PAGES') ||
    upper.includes('TOO MANY PAGES') ||
    upper.includes('EXCEEDS THE MAXIMUM PAGE') ||
    (upper.includes('PDF') && upper.includes('PAGES') && upper.includes('EXCEED'))
  ) {
    return {
      status: 400,
      code: 'too_many_pages',
      message:
        'This PDF has too many pages for Gemini (limit is about 1,000 pages). Please split the PDF into smaller parts and upload again.',
    };
  }

  if (
    upper.includes('STILL PROCESSING') ||
    upper.includes('NOT IN AN ACTIVE STATE') ||
    upper.includes('STATE IS PROCESSING') ||
    upper.includes('FILE IS PROCESSING') ||
    upper.includes('FAILED_PRECONDITION')
  ) {
    return {
      status: 409,
      code: 'still_processing',
      message:
        'Your file is still processing on Gemini servers. Please wait a moment and try again.',
    };
  }

  if (
    explicitStatus === 410 ||
    upper.includes('EXPIRED AFTER 48 HOURS') ||
    (upper.includes('FILE') && upper.includes('EXPIRED')) ||
    (upper.includes('FILES/') &&
      (upper.includes('NOT FOUND') ||
        upper.includes('404') ||
        upper.includes('PERMISSION_DENIED') ||
        upper.includes('DOES NOT EXIST')))
  ) {
    return {
      status: 410,
      code: 'expired',
      message:
        'This uploaded file has expired after 48 hours or is no longer available on Gemini Files. Please upload it again.',
    };
  }

  if (
    explicitStatus === 415 ||
    upper.includes('WRONG FILE TYPE') ||
    upper.includes('UNSUPPORTED FILE') ||
    upper.includes('UNSUPPORTED ATTACHMENT') ||
    upper.includes('UNSUPPORTED MIME') ||
    upper.includes('MISSING %PDF-')
  ) {
    return {
      status: 415,
      code: 'wrong_type',
      message:
        raw ||
        'Wrong file type. Supported files: PDFs (up to 150 MB), PNG/JPEG/WebP images (up to 50 MB), and text/code files (up to 10 MB).',
    };
  }

  if (
    explicitStatus === 429 ||
    upper.includes('RESOURCE_EXHAUSTED') ||
    upper.includes('QUOTA') ||
    /\b429\b/.test(raw)
  ) {
    return {
      status: 429,
      code: 'quota',
      message:
        'Free-tier Gemini quota reached right now. Please wait about a minute and retry.',
    };
  }

  if (
    upper.includes('FAILED TO FETCH') ||
    upper.includes('NETWORKERROR') ||
    upper.includes('ECONNRESET') ||
    upper.includes('ECONNREFUSED') ||
    upper.includes('ENOTFOUND') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('FETCH FAILED')
  ) {
    return {
      status: 503,
      code: 'network',
      message:
        'Network connection interrupted during upload. Check your connection and click Resume.',
    };
  }

  if (explicitStatus === 409) {
    return {
      status: 409,
      code: 'conflict',
      message: raw || 'Another upload is already in progress. Finish or cancel it first.',
    };
  }

  return {
    status: explicitStatus >= 400 ? explicitStatus : 500,
    code: 'unknown',
    message: raw || 'File upload failed. Please try again.',
  };
}

export function promptReferencesUploadedFile(
  prompt: string,
  ref?: Pick<UploadedFileRef, 'name' | 'kind'> | null
): boolean {
  const trimmed = prompt.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  if (ref?.name) {
    const fileLower = ref.name.trim().toLowerCase();
    const baseLower = fileLower.replace(/\.[^/.]+$/, '');
    if (fileLower.length >= 4 && lower.includes(fileLower)) return true;
    if (baseLower.length >= 4 && lower.includes(baseLower)) return true;
  }

  return /\b(?:that|this|the|attached|uploaded|previous|last)\s+(?:file|pdf|document|doc|image|photo|picture|screenshot|paper|report|book|notes?)\b/i.test(
    lower
  ) ||
    /\b(?:expired\s+file|upload(?:ed)?\s+file|my\s+pdf|my\s+upload|above\s+(?:pdf|file|document))\b/i.test(
      lower
    );
}

export function canRenderImageThumbnail(
  att?: Pick<FileAttachment, 'kind' | 'sizeBytes' | 'thumbnailUrl'> | null
): boolean {
  if (!att || att.kind !== 'image') return false;
  if (!Number.isFinite(att.sizeBytes) || att.sizeBytes <= 0 || att.sizeBytes >= MAX_IMAGE_THUMBNAIL_BYTES) {
    return false;
  }
  if (typeof att.thumbnailUrl !== 'string' || !att.thumbnailUrl.trim()) {
    return false;
  }
  // Never render data: URLs in DOM or keep them in React state
  if (/^\s*data:/i.test(att.thumbnailUrl)) {
    return false;
  }
  return true;
}

export function stripHeavyAttachmentState(
  att: FileAttachment | null | undefined
): FileAttachment | null {
  if (!att) return null;
  const slim: FileAttachment = {
    name: att.name,
    mimeType: att.mimeType,
    kind: att.kind,
    sizeBytes: att.sizeBytes,
    ...(att.uploadId ? { uploadId: att.uploadId } : {}),
    ...(att.fileUri ? { fileUri: att.fileUri } : {}),
    ...(att.geminiFileName ? { geminiFileName: att.geminiFileName } : {}),
    ...(att.uploadedAt ? { uploadedAt: att.uploadedAt } : {}),
    ...(att.expiresAt ? { expiresAt: att.expiresAt } : {}),
    ...(att.storageMode ? { storageMode: att.storageMode } : {}),
  };
  if (canRenderImageThumbnail(att)) {
    slim.thumbnailUrl = att.thumbnailUrl;
  }
  return slim;
}

export function sanitizePersistedUploadedFileRef(
  ref: unknown
): UploadedFileRef | undefined {
  if (!ref || typeof ref !== 'object') return undefined;
  const r = ref as Record<string, unknown>;
  if (typeof r.name !== 'string' || typeof r.fileUri !== 'string') {
    return undefined;
  }
  const kind =
    r.kind === 'pdf' || r.kind === 'image' || r.kind === 'text' || r.kind === 'code'
      ? r.kind
      : 'pdf';
  return {
    name: r.name,
    mimeType: typeof r.mimeType === 'string' ? r.mimeType : 'application/octet-stream',
    kind,
    sizeBytes: typeof r.sizeBytes === 'number' && Number.isFinite(r.sizeBytes) ? r.sizeBytes : 0,
    fileUri: r.fileUri,
    ...(typeof r.geminiFileName === 'string' ? { geminiFileName: r.geminiFileName } : {}),
    uploadedAt: typeof r.uploadedAt === 'string' ? r.uploadedAt : new Date().toISOString(),
    expiresAt: typeof r.expiresAt === 'string' ? r.expiresAt : new Date().toISOString(),
  };
}

