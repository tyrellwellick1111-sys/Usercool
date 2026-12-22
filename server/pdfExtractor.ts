import zlib from 'node:zlib';
import { MAX_TEXT_ATTACHMENT_CHARS, sanitizeText } from '../src/shared/jarvisLogic.ts';

function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    i += 1;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (/[0-7]/.test(next)) {
      let oct = next;
      if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) {
        oct += raw[i + 1];
        i += 1;
      }
      if (i + 1 < raw.length && /[0-7]/.test(raw[i + 1])) {
        oct += raw[i + 1];
        i += 1;
      }
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

function extractTextOperators(streamText: string): string {
  const chunks: string[] = [];
  // Match BT ... ET text blocks or standalone literal text strings followed by Tj / ' / TJ
  const literalRegex = /\((?:\\.|[^\\()])*\)/g;
  const btRegex = /\bBT\b([\s\S]*?)\bET\b/g;

  const blocks = [...streamText.matchAll(btRegex)];
  const targets = blocks.length > 0 ? blocks.map((b) => b[1]) : [streamText];

  for (const block of targets) {
    const lines = block.split(/\bT\*|\bTD|\bTd|\bTm\b/);
    for (const seg of lines) {
      const strs = seg.match(literalRegex);
      if (!strs || strs.length === 0) continue;
      const lineText = strs
        .map((s) => decodePdfLiteralString(s.slice(1, -1)))
        .join('')
        .replace(/[^\x20-\x7E\u00A0-\u024F\u0900-\u097F\s]/g, ' ')
        .trim();
      if (lineText) {
        chunks.push(lineText);
      }
    }
  }
  return chunks.join('\n');
}

/**
 * Pure Node.js PDF text extractor (supports uncompressed and FlateDecode streams).
 * Used alongside native Gemini PDF inlineData so PDFs always have extracted text
 * for fast Q&A and sensitive-data scanning.
 */
export function extractTextFromPdfBuffer(buffer: Buffer): string {
  if (!buffer || buffer.byteLength === 0) return '';
  const latin1 = buffer.toString('latin1');
  const extractedParts: string[] = [];

  const streamRegex = /stream\r?\n([\s\S]*?)endstream/g;
  let match: RegExpExecArray | null;
  let streamCount = 0;

  while ((match = streamRegex.exec(latin1)) !== null && streamCount < 120) {
    streamCount += 1;
    const streamOffset = match.index;
    const headerWindow = latin1.slice(Math.max(0, streamOffset - 260), streamOffset);
    const rawStream = Buffer.from(match[1], 'latin1');

    let decodedText = '';
    if (/\/FlateDecode\b/.test(headerWindow)) {
      try {
        const inflated = zlib.inflateSync(rawStream);
        decodedText = inflated.toString('latin1');
      } catch {
        // Ignore corrupt/non-standard streams cleanly (Gemini native PDF reader still handles them)
        continue;
      }
    } else if (!/\/Filter\b/.test(headerWindow)) {
      decodedText = rawStream.toString('latin1');
    }

    if (decodedText && (decodedText.includes('Tj') || decodedText.includes('TJ'))) {
      const text = extractTextOperators(decodedText);
      if (text) {
        extractedParts.push(text);
      }
    }

    if (extractedParts.join('\n').length >= MAX_TEXT_ATTACHMENT_CHARS) {
      break;
    }
  }

  return sanitizeText(extractedParts.join('\n'), MAX_TEXT_ATTACHMENT_CHARS);
}
