import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ThinkingLevel } from '@google/genai';
import {
  detectSensitiveData,
  extractSafeErrorTelemetry,
  parseGeminiErrorDetails,
  sanitizeText,
} from '../src/shared/jarvisLogic.ts';
import { serverQuotaTracker } from '../src/shared/quotaGuardUtils.ts';
import {
  buildLibraryCitations,
  chunkLibraryText,
  MAX_LIBRARY_DOC_CHARS,
  MAX_LIBRARY_DOCS,
  type RankedLibraryChunk,
  searchLibraryChunks,
  TOP_LIBRARY_CHUNKS,
  validateLibraryAddPayload,
} from '../src/shared/libraryUtils.ts';
import {
  buildExpiredFileNotice,
  classifyUploadOrGeminiFileError,
  isUploadedFileExpired,
  normalizeGeminiMimeType,
} from '../src/shared/uploadUtils.ts';
import type {
  LibraryChunk,
  LibraryCitation,
  LibraryDocument,
  SensitiveDataMatch,
} from '../src/shared/types.ts';
import {
  ai,
  filesAi,
  type GeminiClientLike,
  isGeminiConfigured,
  LARGE_GEMINI_TIMEOUT_MS,
  withTimeout,
} from './geminiClient.ts';
import { extractTextFromPdfBuffer } from './pdfExtractor.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
export const DEFAULT_LIBRARY_STORE_PATH = path.resolve(
  DATA_DIR,
  'jarvis-library.json'
);

export interface LibraryStoreData {
  documents: LibraryDocument[];
  chunks: LibraryChunk[];
}

export interface LibraryStats {
  documentCount: number;
  chunkCount: number;
  totalBytes: number;
  embeddedChunkCount: number;
}

const storeCache = new Map<string, LibraryStoreData>();
const writeQueues = new Map<string, Promise<void>>();

function resolveSafeStorePath(customPath?: string): string {
  const target = customPath
    ? path.resolve(customPath)
    : DEFAULT_LIBRARY_STORE_PATH;
  const baseDir = customPath ? path.dirname(target) : DATA_DIR;
  if (!target.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid library store path.');
  }
  return target;
}

function enqueueStoreWrite(
  storePath: string,
  operation: () => Promise<void>
): Promise<void> {
  const prev = writeQueues.get(storePath) ?? Promise.resolve();
  const next = prev.then(operation);
  writeQueues.set(
    storePath,
    next.catch(() => {})
  );
  return next;
}

async function persistLibraryToDisk(
  storePath: string,
  data: LibraryStoreData
): Promise<void> {
  const dir = path.dirname(storePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.resolve(
    dir,
    `jarvis-library.${crypto.randomUUID()}.tmp`
  );
  if (!tmpPath.startsWith(dir + path.sep)) {
    throw new Error('Invalid temporary library path.');
  }
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, storePath);
}

export function resetLibraryStoreCache(customPath?: string): void {
  if (customPath) {
    storeCache.delete(resolveSafeStorePath(customPath));
  } else {
    storeCache.clear();
  }
}

export async function readLibrary(
  customPath?: string
): Promise<LibraryStoreData> {
  const storePath = resolveSafeStorePath(customPath);
  const cached = storeCache.get(storePath);
  if (cached) {
    return structuredClone(cached);
  }

  try {
    const raw = await fs.readFile(storePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LibraryStoreData>;
    const data: LibraryStoreData = {
      documents: Array.isArray(parsed.documents) ? parsed.documents : [],
      chunks: Array.isArray(parsed.chunks) ? parsed.chunks : [],
    };
    storeCache.set(storePath, data);
    return structuredClone(data);
  } catch {
    // Personal Knowledge Base always starts empty unless the user explicitly adds documents
    const empty: LibraryStoreData = { documents: [], chunks: [] };
    storeCache.set(storePath, empty);
    return structuredClone(empty);
  }
}

export function computeLibraryStats(data: LibraryStoreData): LibraryStats {
  const totalBytes = data.documents.reduce((sum, d) => sum + (d.sizeBytes || 0), 0);
  const embeddedChunkCount = data.chunks.filter(
    (c) => Array.isArray(c.embedding) && c.embedding.length > 0
  ).length;
  return {
    documentCount: data.documents.length,
    chunkCount: data.chunks.length,
    totalBytes,
    embeddedChunkCount,
  };
}

export function stripChunkEmbedding(
  chunk: LibraryChunk
): Omit<LibraryChunk, 'embedding'> & { hasEmbedding: boolean } {
  const { embedding, ...rest } = chunk;
  return {
    ...rest,
    hasEmbedding: Array.isArray(embedding) && embedding.length > 0,
  };
}

async function generateBatchEmbeddings(
  texts: string[],
  geminiClient: GeminiClientLike
): Promise<Array<number[] | undefined>> {
  if (
    !texts.length ||
    !geminiClient?.models?.embedContent ||
    (geminiClient === (ai as unknown as GeminiClientLike) && !isGeminiConfigured())
  ) {
    return texts.map(() => undefined);
  }

  const results: Array<number[] | undefined> = new Array(texts.length).fill(undefined);
  const BATCH_SIZE = 20;

  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    try {
      serverQuotaTracker.recordCall('gemini-embedding-2');
      const response = await withTimeout(
        geminiClient.models.embedContent({
          model: 'gemini-embedding-2',
          contents: batch,
        }),
        8_000,
        'Gemini Library embedding'
      );
      const embeddings = response?.embeddings ?? [];
      for (let idx = 0; idx < batch.length; idx++) {
        const values = embeddings[idx]?.values;
        if (
          Array.isArray(values) &&
          values.length > 0 &&
          values.every((v) => typeof v === 'number' && Number.isFinite(v))
        ) {
          results[start + idx] = values;
        }
      }
    } catch (err) {
      if (parseGeminiErrorDetails(err).status === 429) {
        serverQuotaTracker.record429();
      }
      console.warn(
        '[Jarvis Library] Embedding batch fell back to keyword index:',
        extractSafeErrorTelemetry(err)
      );
      break;
    }
  }

  return results;
}

async function extractPdfTextWithOptionalGeminiFallback(
  pdfBase64: string,
  geminiClient: GeminiClientLike
): Promise<string> {
  const buffer = Buffer.from(pdfBase64, 'base64');
  const localExtracted = extractTextFromPdfBuffer(buffer);
  const readableChars = localExtracted.replace(/\s+/g, '').length;
  if (readableChars >= 40) {
    return localExtracted;
  }

  const canUseGemini =
    geminiClient !== (ai as unknown as GeminiClientLike) || isGeminiConfigured();
  if (!canUseGemini || !geminiClient?.models?.generateContent) {
    return localExtracted;
  }

  try {
    serverQuotaTracker.recordCall('gemini-3.5-flash-lite');
    const res = await withTimeout(
      geminiClient.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: 'application/pdf',
                  data: pdfBase64,
                },
              },
              {
                text: 'Extract all readable text and section headings verbatim from this PDF. Preserve section headings cleanly as plain lines or Markdown # headings. Return plain extracted text only.',
              },
            ],
          },
        ],
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        },
      }),
      12_000,
      'PDF text extraction'
    );
    const geminiText = sanitizeText(res?.text ?? '', MAX_LIBRARY_DOC_CHARS);
    return geminiText.length > localExtracted.length ? geminiText : localExtracted;
  } catch (err) {
    if (parseGeminiErrorDetails(err).status === 429) {
      serverQuotaTracker.record429();
    }
    console.warn(
      '[Jarvis Library] PDF fallback extraction failed:',
      extractSafeErrorTelemetry(err)
    );
    return localExtracted;
  }
}

async function extractFileTextViaGeminiFiles(params: {
  fileUri: string;
  mimeType: string;
  kind: 'pdf' | 'text' | 'note';
  geminiClient: GeminiClientLike;
}): Promise<string> {
  const { fileUri, mimeType, kind, geminiClient } = params;
  const activeClient =
    geminiClient !== (ai as unknown as GeminiClientLike)
      ? geminiClient
      : (filesAi as unknown as GeminiClientLike);

  const canUseGemini =
    activeClient !== (filesAi as unknown as GeminiClientLike) || isGeminiConfigured();
  if (!canUseGemini || !activeClient?.models?.generateContent) {
    const err = new Error(
      'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to index uploaded files.'
    ) as Error & { status?: number };
    err.status = 503;
    throw err;
  }

  const resolvedMime =
    kind === 'pdf'
      ? 'application/pdf'
      : normalizeGeminiMimeType(kind === 'text' ? 'text' : 'text', mimeType);

  serverQuotaTracker.recordCall('gemini-3.5-flash-lite');
  let res;
  try {
    res = await withTimeout(
      activeClient.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: [
          {
            role: 'user',
            parts: [
              {
                fileData: {
                  fileUri,
                  mimeType: resolvedMime,
                },
              },
              {
                text:
                  kind === 'pdf'
                    ? 'Extract all readable text, headings, and tables cleanly from this PDF document (including scanned pages). Preserve section headings as Markdown # headings and keep table rows readable. Do not summarize or omit pages; return plain extracted text only.'
                    : 'Extract the full text content cleanly verbatim from this document. Preserve headings and structure. Return plain text only.',
              },
            ],
          },
        ],
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        },
      }),
      LARGE_GEMINI_TIMEOUT_MS,
      'Gemini Files Library extraction'
    );
  } catch (err) {
    if (parseGeminiErrorDetails(err).status === 429) {
      serverQuotaTracker.record429();
    }
    throw err;
  }

  // Do NOT truncate at 120,000 characters on the Gemini Files API path
  return String(res?.text ?? '').replace(/\0/g, '').trim();
}

export type AddLibraryDocumentResult =
  | {
      ok: true;
      document: LibraryDocument;
      documents: LibraryDocument[];
      stats: LibraryStats;
      remoteFileDeleteWarning?: string;
    }
  | {
      ok: false;
      statusCode: number;
      error: string;
      warning?: boolean;
      sensitiveMatches?: SensitiveDataMatch[];
      remoteFileDeleteWarning?: string;
    };

export async function addLibraryDocumentToStore(params: {
  payload: unknown;
  allowSensitive?: boolean;
  customPath?: string;
  geminiClient?: GeminiClientLike;
  deleteGeminiFile?: (ref: {
    geminiFileName?: string;
    fileUri?: string;
    name?: string;
  }) => Promise<{ deleted: boolean; error?: string }>;
}): Promise<AddLibraryDocumentResult> {
  const {
    payload,
    allowSensitive = false,
    customPath,
    geminiClient = ai as unknown as GeminiClientLike,
    deleteGeminiFile,
  } = params;

  const validated = validateLibraryAddPayload(payload);
  if (!validated.ok) {
    const lowerErr = validated.error.toLowerCase();
    return {
      ok: false,
      statusCode:
        lowerErr.includes('too large') || lowerErr.includes('exceeds')
          ? 413
          : lowerErr.includes('unsupported')
            ? 415
            : 400,
      error: validated.error,
    };
  }

  const storePath = resolveSafeStorePath(customPath);
  const currentPrecheck = await readLibrary(storePath);
  if (currentPrecheck.documents.length >= MAX_LIBRARY_DOCS) {
    return {
      ok: false,
      statusCode: 400,
      error: `Personal Library limit reached (${MAX_LIBRARY_DOCS} documents). Delete an old document before adding another.`,
    };
  }

  const {
    kind,
    title,
    fileName,
    sizeBytes,
    tags,
    examCourse,
    examYear,
    examSubject,
    examMaterialType,
    fileUri,
    geminiFileName,
    expiresAt,
    mimeType,
  } = validated.data;

  const cleanupRemoteFile = async (): Promise<string | undefined> => {
    if (!fileUri || !deleteGeminiFile) return undefined;
    try {
      const outcome = await deleteGeminiFile({
        geminiFileName,
        fileUri,
        name: fileName || title,
      });
      return outcome.deleted ? undefined : outcome.error;
    } catch {
      return `Could not delete "${fileName || title}" from Gemini Files right now. It will auto-expire within 48 hours.`;
    }
  };

  if (fileUri && isUploadedFileExpired(expiresAt)) {
    const remoteFileDeleteWarning = await cleanupRemoteFile();
    return {
      ok: false,
      statusCode: 410,
      error: buildExpiredFileNotice(fileName || title),
      ...(remoteFileDeleteWarning ? { remoteFileDeleteWarning } : {}),
    };
  }

  let fullText = '';
  const fromFilesApi = Boolean(fileUri);

  if (fileUri) {
    try {
      fullText = await extractFileTextViaGeminiFiles({
        fileUri,
        mimeType: mimeType || (kind === 'pdf' ? 'application/pdf' : 'text/plain'),
        kind,
        geminiClient,
      });
    } catch (err) {
      const classified = classifyUploadOrGeminiFileError(err);
      const remoteFileDeleteWarning = await cleanupRemoteFile();
      return {
        ok: false,
        statusCode: classified.status,
        error: classified.message,
        ...(remoteFileDeleteWarning ? { remoteFileDeleteWarning } : {}),
      };
    }
  } else {
    fullText =
      kind === 'pdf' && validated.data.pdfBase64
        ? await extractPdfTextWithOptionalGeminiFallback(
            validated.data.pdfBase64,
            geminiClient
          )
        : validated.data.textContent ?? '';
  }

  if (!fullText.trim()) {
    const remoteFileDeleteWarning = await cleanupRemoteFile();
    return {
      ok: false,
      statusCode: 400,
      error:
        kind === 'pdf'
          ? 'Could not extract readable text from this PDF. Check if the PDF contains readable text or scanned pages.'
          : 'Document text cannot be empty.',
      ...(remoteFileDeleteWarning ? { remoteFileDeleteWarning } : {}),
    };
  }

  const sensitive = detectSensitiveData(`${title}\n${fullText}`);
  if (sensitive.hasSensitive && !allowSensitive) {
    // Keep remote Gemini file briefly so user can click "Confirm & Add Anyway"
    return {
      ok: false,
      statusCode: 422,
      warning: true,
      sensitiveMatches: sensitive.matches,
      error: `This document appears to contain sensitive data (${sensitive.matches.map((m) => m.label).join(', ')}). Confirm before adding it to your Library.`,
    };
  }

  const docId = `lib-${crypto.randomUUID().slice(0, 8)}`;
  const rawChunks = chunkLibraryText({
    documentId: docId,
    documentTitle: title,
    text: fullText,
    noTruncate: fromFilesApi,
  });

  if (rawChunks.length === 0) {
    const remoteFileDeleteWarning = await cleanupRemoteFile();
    return {
      ok: false,
      statusCode: 400,
      error: 'Could not index any text sections from this document.',
      ...(remoteFileDeleteWarning ? { remoteFileDeleteWarning } : {}),
    };
  }

  const embeddingInputs = rawChunks.map(
    (c) => `${c.documentTitle} · ${c.sectionTitle}\n${c.text}`
  );
  const vectors = await generateBatchEmbeddings(embeddingInputs, geminiClient);
  let embeddedAny = false;
  const indexedChunks: LibraryChunk[] = rawChunks.map((chunk, idx) => {
    const vec = vectors[idx];
    if (vec && vec.length > 0) {
      embeddedAny = true;
      return { ...chunk, embedding: vec };
    }
    return chunk;
  });

  const now = new Date().toISOString();
  const newDoc: LibraryDocument = {
    id: docId,
    title,
    kind,
    ...(fileName ? { fileName } : {}),
    sizeBytes,
    chunkCount: indexedChunks.length,
    embeddingModel: embeddedAny ? 'gemini-embedding-2' : null,
    tags,
    ...(examCourse ? { examCourse } : {}),
    ...(examYear ? { examYear } : {}),
    ...(examSubject ? { examSubject } : {}),
    ...(examMaterialType ? { examMaterialType } : {}),
    createdAt: now,
    updatedAt: now,
  };

  let finalState!: LibraryStoreData;
  let limitError: string | null = null;

  await enqueueStoreWrite(storePath, async () => {
    const latest = await readLibrary(storePath);
    if (latest.documents.length >= MAX_LIBRARY_DOCS) {
      limitError = `Personal Library limit reached (${MAX_LIBRARY_DOCS} documents).`;
      return;
    }
    latest.documents.unshift(newDoc);
    latest.chunks.push(...indexedChunks);
    storeCache.set(storePath, latest);
    await persistLibraryToDisk(storePath, latest);
    finalState = structuredClone(latest);
  });

  const remoteFileDeleteWarning = await cleanupRemoteFile();

  if (limitError) {
    return {
      ok: false,
      statusCode: 400,
      error: limitError,
      ...(remoteFileDeleteWarning ? { remoteFileDeleteWarning } : {}),
    };
  }

  return {
    ok: true,
    document: newDoc,
    documents: finalState.documents,
    stats: computeLibraryStats(finalState),
    ...(remoteFileDeleteWarning ? { remoteFileDeleteWarning } : {}),
  };
}

export async function deleteLibraryDocumentFromStore(params: {
  id: string;
  customPath?: string;
}): Promise<{
  deleted: boolean;
  removedChunksCount: number;
  documents: LibraryDocument[];
  stats: LibraryStats;
}> {
  const { id, customPath } = params;
  const storePath = resolveSafeStorePath(customPath);

  let outcome = {
    deleted: false,
    removedChunksCount: 0,
    documents: [] as LibraryDocument[],
    stats: {
      documentCount: 0,
      chunkCount: 0,
      totalBytes: 0,
      embeddedChunkCount: 0,
    } as LibraryStats,
  };

  await enqueueStoreWrite(storePath, async () => {
    const latest = await readLibrary(storePath);
    const exists = latest.documents.some((d) => d.id === id);
    const beforeChunks = latest.chunks.length;
    latest.documents = latest.documents.filter((d) => d.id !== id);
    latest.chunks = latest.chunks.filter((c) => c.documentId !== id);
    const removedChunksCount = Math.max(0, beforeChunks - latest.chunks.length);

    if (!exists && removedChunksCount === 0) {
      outcome = {
        deleted: false,
        removedChunksCount: 0,
        documents: structuredClone(latest.documents),
        stats: computeLibraryStats(latest),
      };
      return;
    }

    storeCache.set(storePath, latest);
    await persistLibraryToDisk(storePath, latest);
    outcome = {
      deleted: true,
      removedChunksCount,
      documents: structuredClone(latest.documents),
      stats: computeLibraryStats(latest),
    };
  });

  return outcome;
}

export async function searchLibraryHybrid(params: {
  query: string;
  chunks: LibraryChunk[];
  geminiClient?: GeminiClientLike;
  topK?: number;
}): Promise<{
  ranked: RankedLibraryChunk[];
  citations: LibraryCitation[];
  usedEmbeddings: boolean;
}> {
  const {
    query,
    chunks,
    geminiClient = ai as unknown as GeminiClientLike,
    topK = TOP_LIBRARY_CHUNKS,
  } = params;

  const boundedTopK = Math.min(TOP_LIBRARY_CHUNKS, Math.max(1, topK));
  if (!chunks || chunks.length === 0 || !query.trim()) {
    return { ranked: [], citations: [], usedEmbeddings: false };
  }

  const hasChunkEmbeddings = chunks.some(
    (c) => Array.isArray(c.embedding) && c.embedding.length > 0
  );
  const canEmbedQuery =
    hasChunkEmbeddings &&
    Boolean(geminiClient?.models?.embedContent) &&
    (geminiClient !== (ai as unknown as GeminiClientLike) || isGeminiConfigured());

  let queryEmbedding: number[] | undefined;
  if (canEmbedQuery && geminiClient.models.embedContent) {
    try {
      serverQuotaTracker.recordCall('gemini-embedding-2');
      const res = await withTimeout(
        geminiClient.models.embedContent({
          model: 'gemini-embedding-2',
          contents: query.trim(),
        }),
        6_000,
        'Gemini Library query embedding'
      );
      const values = res?.embeddings?.[0]?.values;
      if (
        Array.isArray(values) &&
        values.length > 0 &&
        values.every((v) => typeof v === 'number' && Number.isFinite(v))
      ) {
        queryEmbedding = values;
      }
    } catch (err) {
      if (parseGeminiErrorDetails(err).status === 429) {
        serverQuotaTracker.record429();
      }
      console.warn(
        '[Jarvis Library] Query embedding skipped; using keyword search:',
        extractSafeErrorTelemetry(err)
      );
    }
  }

  const ranked = searchLibraryChunks({
    chunks,
    query,
    queryEmbedding,
    topK: boundedTopK,
  });
  const citations = buildLibraryCitations(ranked);

  return {
    ranked,
    citations,
    usedEmbeddings: Boolean(queryEmbedding?.length),
  };
}
