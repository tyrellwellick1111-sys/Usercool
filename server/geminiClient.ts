import { GoogleGenAI, type GenerateContentResponse } from '@google/genai';
import { isTransientGeminiError } from '../src/shared/jarvisLogic.ts';

const apiKey = process.env.GEMINI_API_KEY ?? '';

export function isGeminiConfigured(): boolean {
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

export interface GeminiClientLike {
  models: {
    generateContent: (
      params: Record<string, unknown>
    ) => Promise<GenerateContentResponse>;
    generateContentStream: (
      params: Record<string, unknown>
    ) => Promise<AsyncIterable<GenerateContentResponse>>;
    embedContent?: (params: {
      model: string;
      contents: string | string[];
    }) => Promise<{ embeddings?: Array<{ values?: number[] }> }>;
  };
}

export const DEFAULT_GEMINI_TIMEOUT_MS = 60_000;
export const LARGE_GEMINI_TIMEOUT_MS = 180_000;
export const FILES_UPLOAD_TIMEOUT_MS = 300_000;

export interface GeminiFilesClientLike {
  files: {
    upload: (params: {
      file: string | Blob;
      config?: { mimeType?: string; displayName?: string };
    }) => Promise<{
      name?: string;
      uri?: string;
      mimeType?: string;
      sizeBytes?: string | number;
      state?: string;
      expirationTime?: string;
      error?: { message?: string };
    }>;
    get: (params: { name: string }) => Promise<{
      name?: string;
      uri?: string;
      mimeType?: string;
      sizeBytes?: string | number;
      state?: string;
      expirationTime?: string;
      error?: { message?: string };
    }>;
    delete?: (params: { name: string }) => Promise<unknown>;
  };
}

export const ai = new GoogleGenAI({
  apiKey,
  httpOptions: {
    timeout: DEFAULT_GEMINI_TIMEOUT_MS,
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Gemini Files API & fileData parts require v1beta and extended timeouts for up to 150 MB uploads / 1000-page PDFs
export const filesAi = new GoogleGenAI({
  apiKey,
  apiVersion: 'v1beta',
  httpOptions: {
    timeout: FILES_UPLOAD_TIMEOUT_MS,
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// speechMetadata and speechConfig require v1beta on @google/genai >= 3.0.0
export const ttsAi = new GoogleGenAI({
  apiKey,
  apiVersion: 'v1beta',
  httpOptions: {
    timeout: DEFAULT_GEMINI_TIMEOUT_MS,
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs = DEFAULT_GEMINI_TIMEOUT_MS,
  label = 'Gemini request'
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error(
            `${label} timed out after ${Math.round(timeoutMs / 1000)} seconds.`
          ) as Error & { status?: number; code?: string };
          timeoutErr.status = 504;
          timeoutErr.code = 'ETIMEDOUT';
          reject(timeoutErr);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export async function withGeminiRetry<T>(
  operation: () => Promise<T>,
  maxRetries = 1,
  timeoutMs = DEFAULT_GEMINI_TIMEOUT_MS
): Promise<T> {
  let attempt = 0;
  let lastErr: unknown;
  while (attempt <= maxRetries) {
    try {
      return await withTimeout(operation(), timeoutMs);
    } catch (err) {
      lastErr = err;
      if (attempt === maxRetries || !isTransientGeminiError(err)) {
        throw err;
      }
      const delayMs = 250 * (attempt + 1);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      attempt += 1;
    }
  }
  throw lastErr;
}
