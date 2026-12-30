/**
 * Pure helpers for:
 * 1. Voice commands referencing attached files (with clarification when ambiguous).
 * 2. Detecting PDF creation commands in Hindi/Hinglish/English.
 * 3. Valid zero-dependency %PDF-1.4 binary writer from JPEG page buffers (ideal for
 *    Canvas-shaped Devanagari Hindi text where standard PDF fonts break matras/conjuncts).
 */

export interface VoiceAttachmentDecision {
  status: 'use_attachment' | 'ask_clarify' | 'none';
  question?: string;
}

const EXPLICIT_FILE_REF_RE =
  /\b(?:this\s+(?:file|pdf|doc(?:ument)?|image|photo|pic(?:ture)?|screenshot|code|snippet|attachment|txt|text|note)|attached\s+(?:file|pdf|doc(?:ument)?|image|code|attachment)|uploaded\s+(?:file|pdf|doc(?:ument)?|image|code)|is\s+(?:file|pdf|doc(?:ument)?|image|photo|code|attachment)|yeh\s+(?:file|pdf|doc(?:ument)?|image|photo|code)|ye\s+(?:file|pdf|doc(?:ument)?|image|photo|code)|file\s+(?:ka|ko|ki|me|mein)|pdf\s+(?:ka|ko|ki|me|mein))\b|(?:इस|ये|यह)\s*(?:फाइल|फ़ाइल|पीडीएफ|डॉक्युमेंट|इमेज|फोटो|कोड)/i;

const AMBIGUOUS_PRONOUN_TASK_RE =
  /^(?:please\s+|jarvis\s+)?(?:summarize|explain|read|translate|review|check|analyze|analyse)\s+(?:it|this|that)\b|^(?:please\s+|jarvis\s+)?(?:isko|iska|iski|usko|uska|uski)\s+(?:summary|explain|padho|batao|translate|review|check|samjhao)\b|^(?:is\s+ka|us\s+ka)\s+(?:summary|explanation)\b/i;

export function evaluateVoiceAttachmentCommand(params: {
  prompt: string;
  hasAttachment: boolean;
  attachmentName?: string | null;
  hasRecentAssistantReply: boolean;
}): VoiceAttachmentDecision {
  const cleaned = params.prompt.trim();
  if (!cleaned) return { status: 'none' };

  const explicitFileRef = EXPLICIT_FILE_REF_RE.test(cleaned);
  const ambiguousRef = AMBIGUOUS_PRONOUN_TASK_RE.test(cleaned);

  if (explicitFileRef) {
    if (params.hasAttachment) {
      return { status: 'use_attachment' };
    }
    return {
      status: 'ask_clarify',
      question:
        'Koi file attached nahi dikh rahi hai. Please pehle file attach karein ya batayein kis text/message ka reference chahiye.',
    };
  }

  if (ambiguousRef && params.hasAttachment && params.hasRecentAssistantReply) {
    const label = params.attachmentName ? `“${params.attachmentName}”` : 'attached file';
    return {
      status: 'ask_clarify',
      question: `Kya main ${label} par kaam karun, ya pichle chat message par?`,
    };
  }

  if (params.hasAttachment) {
    return { status: 'use_attachment' };
  }

  return { status: 'none' };
}

const PDF_EXPORT_COMMAND_RE =
  /\b(?:make|create|generate|export|download|save)\s+(?:a\s+|an\s+|this\s+|it\s+(?:as|to)\s+)?(?:a\s+)?pdf\b|\b(?:as|to)\s+pdf\b|\b(?:iska|is\s+ka|uska|us\s+ka|ye|yeh|is\s+message\s+ka|last\s+reply\s+ka|is\s+answer\s+ka)\s+pdf\s*(?:banao|bana\s+do|download|export|save|chahiye)?\b|\bpdf\s+(?:banao|bana\s+do|download\s+karo)\b|पीडीएफ\s*(?:बनाओ|बना\s+दो|डाउनलोड)/i;

export function isPdfExportCommand(prompt: string): boolean {
  return PDF_EXPORT_COMMAND_RE.test(prompt.trim());
}

/**
 * Strips light markdown markers while preserving Hindi Devanagari text, headings, and lists cleanly.
 */
export function cleanTextForPdf(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code: string) => `\n[CODE]\n${code.trim()}\n[/CODE]\n`)
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .trim();
}

export function sanitizePdfFilename(title: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${cleaned || 'jarvis-note'}.pdf`;
}

export function paginateItems<T>(items: T[], perPage: number): T[][] {
  const safePerPage = Math.max(1, Math.floor(perPage));
  if (items.length === 0) return [[]];
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += safePerPage) {
    pages.push(items.slice(i, i + safePerPage));
  }
  return pages;
}

export interface PdfJpegPage {
  jpegBytes: Uint8Array;
  widthPx: number;
  heightPx: number;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Builds a valid, standards-compliant %PDF-1.4 document with one A4 page per JPEG buffer.
 * Works identically in Node.js and browsers with zero external dependencies.
 */
export function buildPdfFromJpegPages(pages: PdfJpegPage[]): Uint8Array {
  if (!pages.length) {
    throw new Error('At least one page is required to build a PDF.');
  }
  const encoder = new TextEncoder();
  const a4WidthPt = 595.28;
  const a4HeightPt = 841.89;

  // Object allocation:
  // 1 = Catalog
  // 2 = Pages
  // For each page i (0-based):
  //   pageObj = 3 + i * 3
  //   imgObj  = 4 + i * 3
  //   contentObj = 5 + i * 3
  const totalObjects = 2 + pages.length * 3;
  const chunks: Uint8Array[] = [];
  const offsets: number[] = new Array(totalObjects + 1).fill(0);
  let cursor = 0;

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    cursor += bytes.byteLength;
  };
  const pushStr = (s: string) => pushBytes(encoder.encode(s));

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  const pageRefs: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    pageRefs.push(`${3 + i * 3} 0 R`);
  }

  // 1: Catalog
  offsets[1] = cursor;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2: Pages
  offsets[2] = cursor;
  pushStr(
    `2 0 obj\n<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pages.length} >>\nendobj\n`
  );

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const pageObjNum = 3 + i * 3;
    const imgObjNum = 4 + i * 3;
    const contentObjNum = 5 + i * 3;

    // Fit image proportionally inside A4 page
    const scale = Math.min(a4WidthPt / page.widthPx, a4HeightPt / page.heightPx);
    const drawW = (page.widthPx * scale).toFixed(2);
    const drawH = (page.heightPx * scale).toFixed(2);
    const xOff = ((a4WidthPt - page.widthPx * scale) / 2).toFixed(2);
    const yOff = ((a4HeightPt - page.heightPx * scale) / 2).toFixed(2);

    const streamCmd = `q\n${drawW} 0 0 ${drawH} ${xOff} ${yOff} cm\n/Im${i} Do\nQ\n`;
    const streamBytes = encoder.encode(streamCmd);

    offsets[pageObjNum] = cursor;
    pushStr(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${a4WidthPt} ${a4HeightPt}] /Resources << /XObject << /Im${i} ${imgObjNum} 0 R >> >> /Contents ${contentObjNum} 0 R >>\nendobj\n`
    );

    offsets[imgObjNum] = cursor;
    pushStr(
      `${imgObjNum} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${Math.round(page.widthPx)} /Height ${Math.round(page.heightPx)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpegBytes.byteLength} >>\nstream\n`
    );
    pushBytes(page.jpegBytes);
    pushStr('\nendstream\nendobj\n');

    offsets[contentObjNum] = cursor;
    pushStr(
      `${contentObjNum} 0 obj\n<< /Length ${streamBytes.byteLength} >>\nstream\n`
    );
    pushBytes(streamBytes);
    pushStr('endstream\nendobj\n');
  }

  const xrefOffset = cursor;
  pushStr(`xref\n0 ${totalObjects + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let objNum = 1; objNum <= totalObjects; objNum++) {
    pushStr(`${String(offsets[objNum]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return concatUint8Arrays(chunks);
}
