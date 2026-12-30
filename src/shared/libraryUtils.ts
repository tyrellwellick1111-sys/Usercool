import {
  CODE_FILE_EXTENSIONS,
  getFileExtension,
  sanitizeText,
  TEXT_FILE_EXTENSIONS,
} from './jarvisLogic.ts';
import {
  isValidGeminiFileUri,
  MAX_INLINE_BASE64_BYTES,
  MAX_PDF_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENT_BYTES,
} from './uploadUtils.ts';
import {
  buildExamMetaTags,
  normalizeExamDocumentMeta,
} from './examPrepUtils.ts';
import type {
  AgentId,
  ExamCourse,
  ExamMaterialType,
  LibraryChunk,
  LibraryCitation,
  LibraryDocKind,
  LibraryDocument,
} from './types.ts';

export const MAX_LIBRARY_DOCS = 50;
export const MAX_LIBRARY_CHUNKS_PER_DOC = 120;
export const MAX_LIBRARY_CHUNKS_NO_TRUNCATE = 600;
export const MAX_LIBRARY_DOC_CHARS = 120_000;
export const TOP_LIBRARY_CHUNKS = 3;

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'your',
  'what',
  'when',
  'where',
  'which',
  'who',
  'how',
  'why',
  'does',
  'did',
  'are',
  'was',
  'were',
  'will',
  'have',
  'has',
  'had',
  'about',
  'into',
  'over',
  'under',
  'check',
  'find',
  'tell',
  'show',
  'give',
  'library',
  'document',
  'documents',
  'file',
  'files',
  'note',
  'notes',
  'please',
  'jarvis',
  'say',
  'says',
  'according',
]);

export function tokenizeLibraryText(input: string): string[] {
  if (!input) return [];
  const raw = input
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !STOPWORDS.has(tok));
  return Array.from(new Set(raw)).slice(0, 64);
}

interface ParsedSection {
  sectionTitle: string;
  body: string;
}

function splitIntoSections(rawText: string): ParsedSection[] {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const sections: ParsedSection[] = [];
  let currentTitle = 'Overview';
  let buffer: string[] = [];

  const flush = () => {
    const joined = buffer.join('\n').trim();
    if (joined) {
      sections.push({
        sectionTitle: currentTitle,
        body: joined,
      });
    }
    buffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const mdHeading = trimmed.match(/^#{1,4}\s+(.{2,90})$/);
    const namedHeading =
      !mdHeading &&
      trimmed.length >= 3 &&
      trimmed.length <= 72 &&
      (/^(?:section|chapter|part|module|topic|unit|step)\s+\d+(?:[.: -].*)?$/i.test(
        trimmed
      ) ||
        (/^[A-Z0-9][A-Z0-9\s/&_-]{3,56}$/.test(trimmed) &&
          /[A-Z]{2,}/.test(trimmed)));

    if (mdHeading) {
      flush();
      currentTitle = sanitizeText(mdHeading[1], 90) || 'Section';
      continue;
    }

    if (namedHeading) {
      flush();
      currentTitle = sanitizeText(trimmed.replace(/[:\s]+$/, ''), 90) || 'Section';
      continue;
    }

    buffer.push(line);
  }
  flush();

  return sections;
}

function splitParagraphsToWindowChunks(
  text: string,
  maxChunkChars: number,
  overlapChars: number,
  maxChunks = MAX_LIBRARY_CHUNKS_PER_DOC
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxChunkChars) return [clean];

  const chunks: string[] = [];
  let cursor = 0;

  while (cursor < clean.length && chunks.length < maxChunks) {
    let end = Math.min(clean.length, cursor + maxChunkChars);
    if (end < clean.length) {
      const slice = clean.slice(cursor, end);
      const breakCandidates = [
        slice.lastIndexOf('\n\n'),
        slice.lastIndexOf('. '),
        slice.lastIndexOf('? '),
        slice.lastIndexOf('! '),
        slice.lastIndexOf('\n'),
        slice.lastIndexOf(' '),
      ];
      const bestBreak = breakCandidates.find((idx) => idx >= Math.floor(maxChunkChars * 0.45));
      if (bestBreak !== undefined && bestBreak > 0) {
        end = cursor + bestBreak + 1;
      }
    }

    const piece = clean.slice(cursor, end).trim();
    if (piece) {
      chunks.push(piece);
    }
    if (end >= clean.length) break;
    const nextCursor = Math.max(cursor + 1, end - Math.max(0, Math.min(overlapChars, Math.floor(maxChunkChars * 0.35))));
    cursor = nextCursor;
  }

  return chunks;
}

export function chunkLibraryText(params: {
  documentId: string;
  documentTitle: string;
  text: string;
  maxChunkChars?: number;
  overlapChars?: number;
  noTruncate?: boolean;
}): LibraryChunk[] {
  const {
    documentId,
    documentTitle,
    text,
    overlapChars = 120,
    noTruncate = false,
  } = params;

  const cleaned = typeof text === 'string' ? text.replace(/\0/g, '').trim() : '';
  const normalized = noTruncate ? cleaned : cleaned.slice(0, MAX_LIBRARY_DOC_CHARS);
  if (!normalized) return [];

  const chunkLimit = noTruncate
    ? MAX_LIBRARY_CHUNKS_NO_TRUNCATE
    : MAX_LIBRARY_CHUNKS_PER_DOC;
  const effectiveMaxChunkChars =
    params.maxChunkChars ??
    (noTruncate && normalized.length > 200_000
      ? Math.max(900, Math.ceil(normalized.length / (chunkLimit - 20)))
      : 900);

  const sections = splitIntoSections(normalized);
  const chunks: LibraryChunk[] = [];
  let chunkIndex = 0;

  for (const sec of sections) {
    const pieces = splitParagraphsToWindowChunks(
      sec.body,
      effectiveMaxChunkChars,
      overlapChars,
      chunkLimit - chunks.length
    );
    for (const piece of pieces) {
      if (chunks.length >= chunkLimit) break;
      chunks.push({
        id: `${documentId}-c${chunkIndex}`,
        documentId,
        documentTitle,
        sectionTitle:
          pieces.length > 1
            ? `${sec.sectionTitle} (Part ${chunks.filter((c) => c.sectionTitle.startsWith(sec.sectionTitle)).length + 1})`
            : sec.sectionTitle,
        chunkIndex,
        text: piece,
        keywords: tokenizeLibraryText(`${documentTitle} ${sec.sectionTitle} ${piece}`),
      });
      chunkIndex += 1;
    }
    if (chunks.length >= chunkLimit) break;
  }

  return chunks;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
    return 0;
  }
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return 0;
    dot += va * vb;
    magA += va * va;
    magB += vb * vb;
  }
  if (magA <= 0 || magB <= 0) return 0;
  const sim = dot / (Math.sqrt(magA) * Math.sqrt(magB));
  return Math.max(0, Math.min(1, sim));
}

export interface RankedLibraryChunk {
  chunk: LibraryChunk;
  score: number;
  keywordScore: number;
  semanticScore: number;
  matchedTerms: string[];
}

export function searchLibraryChunks(params: {
  chunks: LibraryChunk[];
  query: string;
  queryEmbedding?: number[];
  topK?: number;
}): RankedLibraryChunk[] {
  const { chunks, query, queryEmbedding } = params;
  const topK = Math.min(TOP_LIBRARY_CHUNKS, Math.max(1, params.topK ?? TOP_LIBRARY_CHUNKS));
  if (!chunks || chunks.length === 0) return [];

  const cleanQuery = query.trim().toLowerCase();
  const queryTokens = tokenizeLibraryText(query);
  if (!cleanQuery && (!queryEmbedding || queryEmbedding.length === 0)) {
    return [];
  }

  const ranked: RankedLibraryChunk[] = [];

  for (const chunk of chunks) {
    const bodyLower = chunk.text.toLowerCase();
    const docLower = chunk.documentTitle.toLowerCase();
    const secLower = chunk.sectionTitle.toLowerCase();
    const kwSet = new Set(chunk.keywords);

    let keywordScore = 0;
    const matchedTerms: string[] = [];

    if (cleanQuery.length >= 4 && bodyLower.includes(cleanQuery)) {
      keywordScore += 5.5;
    }

    for (const token of queryTokens) {
      let matched = false;
      if (docLower.includes(token)) {
        keywordScore += 2.2;
        matched = true;
      }
      if (secLower.includes(token)) {
        keywordScore += 2.8;
        matched = true;
      }
      if (kwSet.has(token) || bodyLower.includes(token)) {
        keywordScore += 2.0;
        matched = true;
      }
      if (matched) {
        matchedTerms.push(token);
      }
    }

    if (queryTokens.length > 0 && matchedTerms.length > 0) {
      const coverage = matchedTerms.length / queryTokens.length;
      keywordScore += coverage * 3.0;
    }

    const semanticScore =
      queryEmbedding &&
      queryEmbedding.length > 0 &&
      chunk.embedding &&
      chunk.embedding.length === queryEmbedding.length
        ? cosineSimilarity(chunk.embedding, queryEmbedding)
        : 0;

    // Honesty gate: require meaningful keyword hits OR strong semantic similarity
    const passesLexicalGate =
      matchedTerms.length >= 1 &&
      (queryTokens.length === 1 || matchedTerms.length >= 2 || keywordScore >= 4.2);
    const passesSemanticGate = semanticScore >= 0.56;

    if (!passesLexicalGate && !passesSemanticGate) {
      continue;
    }

    const totalScore = Number((keywordScore + semanticScore * 8.0).toFixed(3));
    ranked.push({
      chunk,
      score: totalScore,
      keywordScore: Number(keywordScore.toFixed(3)),
      semanticScore: Number(semanticScore.toFixed(3)),
      matchedTerms,
    });
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.chunk.chunkIndex - b.chunk.chunkIndex;
  });

  return ranked.slice(0, topK);
}

export function buildLibraryCitations(ranked: RankedLibraryChunk[]): LibraryCitation[] {
  return ranked.slice(0, TOP_LIBRARY_CHUNKS).map(({ chunk, score }) => ({
    documentId: chunk.documentId,
    documentTitle: chunk.documentTitle,
    sectionTitle: chunk.sectionTitle,
    chunkIndex: chunk.chunkIndex,
    snippet: sanitizeText(chunk.text.replace(/\s+/g, ' '), 200),
    score,
  }));
}

const EXPLICIT_LIBRARY_QUERY_RE =
  /(?:\b(?:library|knowledge\s*base|from\s+my\s+(?:library|notes|docs|documents|files|pdf|pdfs)|in\s+my\s+(?:library|notes|docs|documents|files|pdf|pdfs)|according\s+to\s+(?:my|the)\s+(?:library|doc|document|file|notes|guide|manual|pdf)|check\s+(?:my\s+)?library|search\s+(?:my\s+)?library|reference\s+(?:notes|docs|files))\b|लाइब्रेरी|मेरी\s*(?:फाइल|नोट्स|दस्तावेज़))/i;

const CASUAL_CHAT_RE =
  /^(?:hi|hello|hey|namaste|good\s*(?:morning|afternoon|evening|night)|how\s+are\s+you|thanks|thank\s+you|ok|okay|bye|who\s+are\s+you)[!?. ]*$/i;

export function isExplicitLibraryQuery(prompt: string): boolean {
  return EXPLICIT_LIBRARY_QUERY_RE.test(prompt.trim());
}

export function shouldQueryLibraryForPrompt(params: {
  prompt: string;
  documents: LibraryDocument[];
  chunks?: LibraryChunk[];
  preferredAgentId?: AgentId | 'auto';
}): boolean {
  const { prompt, documents, chunks = [], preferredAgentId = 'auto' } = params;
  if (!documents || documents.length === 0) return false;
  const trimmed = prompt.trim();
  if (!trimmed || CASUAL_CHAT_RE.test(trimmed)) return false;

  if (EXPLICIT_LIBRARY_QUERY_RE.test(trimmed)) {
    return true;
  }

  // Respect manual specialist modes except general/curator/architect/writer/research
  if (preferredAgentId === 'planner') {
    return false;
  }

  const lower = trimmed.toLowerCase();
  const mentionsDocumentTitle = documents.some((doc) => {
    const titleLower = doc.title.trim().toLowerCase();
    const fileLower = (doc.fileName ?? '').trim().toLowerCase();
    if (titleLower.length >= 4 && lower.includes(titleLower)) return true;
    if (fileLower.length >= 4 && lower.includes(fileLower)) return true;
    return false;
  });
  if (mentionsDocumentTitle) return true;

  // Fast lexical check so non-matching casual messages incur zero embedding calls
  const queryTokens = tokenizeLibraryText(trimmed);
  if (queryTokens.length === 0) return false;

  const lexicalHits = searchLibraryChunks({
    chunks,
    query: trimmed,
    topK: 1,
  });
  return lexicalHits.length > 0 && lexicalHits[0].matchedTerms.length >= 2;
}

export function validateLibraryAddPayload(raw: unknown):
  | {
      ok: true;
      data: {
        kind: LibraryDocKind;
        title: string;
        textContent?: string;
        pdfBase64?: string;
        fileUri?: string;
        geminiFileName?: string;
        expiresAt?: string;
        mimeType?: string;
        fileName?: string;
        sizeBytes: number;
        tags: string[];
        examCourse?: ExamCourse;
        examYear?: string;
        examSubject?: string;
        examMaterialType?: ExamMaterialType;
      };
    }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Invalid library payload.' };
  }

  const obj = raw as Record<string, unknown>;
  const kindRaw = sanitizeText(obj.kind, 16);
  const kind: LibraryDocKind =
    kindRaw === 'pdf' ? 'pdf' : kindRaw === 'text' ? 'text' : 'note';
  const fileName = sanitizeText(obj.fileName, 120) || undefined;
  const baseName = fileName ? fileName.replace(/\.[^/.]+$/, '') : '';
  const title = sanitizeText(obj.title, 120) || sanitizeText(baseName, 120);
  const rawFileUri = typeof obj.fileUri === 'string' ? obj.fileUri.trim() : '';
  const geminiFileName =
    typeof obj.geminiFileName === 'string' ? sanitizeText(obj.geminiFileName, 160) : undefined;
  const expiresAt =
    typeof obj.expiresAt === 'string' ? sanitizeText(obj.expiresAt, 64) : undefined;
  const mimeType =
    typeof obj.mimeType === 'string' ? sanitizeText(obj.mimeType, 64).toLowerCase() : undefined;
  const declaredSize = Number(obj.sizeBytes) || 0;
  const examMeta = normalizeExamDocumentMeta({
    examCourse: obj.examCourse,
    examYear: obj.examYear,
    examSubject: obj.examSubject,
    examMaterialType: obj.examMaterialType,
  });
  const baseTags = Array.isArray(obj.tags)
    ? obj.tags
        .map((t) => sanitizeText(t, 28).toLowerCase())
        .filter(Boolean)
    : [];
  const tags = Array.from(new Set([...baseTags, ...buildExamMetaTags(examMeta)])).slice(0, 10);

  if (!title) {
    return { ok: false, error: 'Document title is required.' };
  }

  if (kind === 'pdf') {
    if (rawFileUri) {
      if (!isValidGeminiFileUri(rawFileUri)) {
        return { ok: false, error: 'Invalid Gemini file URI for PDF document.' };
      }
      if (declaredSize <= 0 || declaredSize > MAX_PDF_ATTACHMENT_BYTES) {
        return { ok: false, error: 'PDF size must be non-empty and up to 150 MB.' };
      }
      return {
        ok: true,
        data: {
          kind: 'pdf',
          title,
          fileUri: rawFileUri,
          geminiFileName,
          expiresAt,
          mimeType: 'application/pdf',
          fileName: fileName || `${title.slice(0, 40)}.pdf`,
          sizeBytes: declaredSize,
          tags,
          ...examMeta,
        },
      };
    }

    const dataBase64 = typeof obj.dataBase64 === 'string' ? obj.dataBase64.trim() : '';
    if (!dataBase64 || !/^[A-Za-z0-9+/=]+$/.test(dataBase64)) {
      return { ok: false, error: 'Valid Gemini file URI or base64 PDF content is required.' };
    }
    const decodedBytes = Math.max(
      0,
      Math.floor((dataBase64.length * 3) / 4) -
        (dataBase64.endsWith('==') ? 2 : dataBase64.endsWith('=') ? 1 : 0)
    );
    if (decodedBytes <= 0 || decodedBytes > MAX_INLINE_BASE64_BYTES) {
      return { ok: false, error: 'Inline PDF payload exceeds 8 MB. Upload PDFs up to 150 MB via chunked upload.' };
    }
    return {
      ok: true,
      data: {
        kind: 'pdf',
        title,
        pdfBase64: dataBase64,
        fileName: fileName || `${title.slice(0, 40)}.pdf`,
        sizeBytes: decodedBytes,
        tags,
        ...examMeta,
      },
    };
  }

  if (fileName) {
    const ext = getFileExtension(fileName);
    if (
      ext &&
      !TEXT_FILE_EXTENSIONS.has(ext) &&
      !CODE_FILE_EXTENSIONS.has(ext) &&
      ext !== 'pdf'
    ) {
      return {
        ok: false,
        error: `Unsupported library file extension ".${ext}". Allowed: PDF, .txt, .md, .csv, .log, and plain text/code files.`,
      };
    }
  }

  if (rawFileUri) {
    if (!isValidGeminiFileUri(rawFileUri)) {
      return { ok: false, error: 'Invalid Gemini file URI for text document.' };
    }
    if (declaredSize <= 0 || declaredSize > MAX_TEXT_ATTACHMENT_BYTES) {
      return { ok: false, error: 'Document size must be non-empty and up to 10 MB.' };
    }
    return {
      ok: true,
      data: {
        kind,
        title,
        fileUri: rawFileUri,
        geminiFileName,
        expiresAt,
        mimeType: mimeType || 'text/plain',
        fileName,
        sizeBytes: declaredSize,
        tags,
        ...examMeta,
      },
    };
  }

  const rawText = typeof obj.textContent === 'string' ? obj.textContent : '';
  const utf8Bytes = new TextEncoder().encode(rawText).length;
  if (utf8Bytes > MAX_TEXT_ATTACHMENT_BYTES) {
    return { ok: false, error: 'Document text exceeds the 10 MB limit.' };
  }

  const textContent = sanitizeText(rawText, MAX_LIBRARY_DOC_CHARS);
  if (!textContent) {
    return { ok: false, error: 'Document content cannot be empty.' };
  }

  return {
    ok: true,
    data: {
      kind,
      title,
      textContent,
      fileName,
      sizeBytes: Number(obj.sizeBytes) > 0 ? Math.min(MAX_TEXT_ATTACHMENT_BYTES, Number(obj.sizeBytes)) : utf8Bytes,
      tags,
      ...examMeta,
    },
  };
}
