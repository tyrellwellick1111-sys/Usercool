import {
  buildPdfFromJpegPages,
  cleanTextForPdf,
  sanitizePdfFilename,
  type PdfJpegPage,
} from '../shared/pdfAndFileVoiceUtils';

/**
 * Generates and downloads a real A4 PDF with properly shaped Hindi Devanagari text
 * using the browser's native HarfBuzz/Canvas text engine (zero paid services, zero font bloat).
 */
export async function downloadHindiTextPdf(options: {
  title: string;
  content: string;
  subtitle?: string;
}): Promise<{ ok: boolean; filename: string; pageCount: number; error?: string }> {
  if (typeof document === 'undefined') {
    return {
      ok: false,
      filename: '',
      pageCount: 0,
      error: 'PDF generation is only available in the browser.',
    };
  }

  try {
    if (document.fonts?.ready) {
      await document.fonts.ready;
    }

    const pageW = 1240; // A4 @ 150 DPI
    const pageH = 1754;
    const marginX = 96;
    const marginTop = 104;
    const marginBottom = 96;
    const usableW = pageW - marginX * 2;
    const lineH = 44;
    const codeLineH = 34;

    const fontBody =
      '26px "Noto Sans Devanagari", "Plus Jakarta Sans", "Nirmala UI", "Kohinoor Devanagari", "Mangal", sans-serif';
    const fontCode =
      '20px "JetBrains Mono", "Noto Sans Devanagari", ui-monospace, monospace';
    const fontTitle =
      'bold 38px "Noto Sans Devanagari", "Outfit", "Plus Jakarta Sans", "Nirmala UI", sans-serif';
    const fontMeta =
      '20px "Noto Sans Devanagari", "Plus Jakarta Sans", "Nirmala UI", sans-serif';

    const measureCanvas = document.createElement('canvas');
    measureCanvas.width = pageW;
    measureCanvas.height = 120;
    const mctx = measureCanvas.getContext('2d');
    if (!mctx) {
      return {
        ok: false,
        filename: '',
        pageCount: 0,
        error: 'Canvas context unavailable for PDF rendering.',
      };
    }

    interface StyledLine {
      text: string;
      kind: 'title' | 'meta' | 'body' | 'code' | 'gap';
    }

    const wrapParagraph = (text: string, font: string, kind: StyledLine['kind']) => {
      mctx.font = font;
      const lines: StyledLine[] = [];
      const words = text.split(/\s+/).filter(Boolean);
      if (words.length === 0) {
        lines.push({ text: '', kind: 'gap' });
        return lines;
      }
      let current = '';
      for (const word of words) {
        const candidate = current ? `${current} ${word}` : word;
        if (mctx.measureText(candidate).width <= usableW) {
          current = candidate;
        } else {
          if (current) lines.push({ text: current, kind });
          if (mctx.measureText(word).width <= usableW) {
            current = word;
          } else {
            // Hard-wrap very long tokens/URLs
            let chunk = '';
            for (const ch of Array.from(word)) {
              if (mctx.measureText(chunk + ch).width <= usableW) {
                chunk += ch;
              } else {
                if (chunk) lines.push({ text: chunk, kind });
                chunk = ch;
              }
            }
            current = chunk;
          }
        }
      }
      if (current) lines.push({ text: current, kind });
      return lines;
    };

    const allLines: StyledLine[] = [];
    allLines.push(...wrapParagraph(options.title || 'Project Jarvis Export', fontTitle, 'title'));
    const metaText =
      options.subtitle ||
      `Project Jarvis · ${new Date().toLocaleString('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
      })}`;
    allLines.push(...wrapParagraph(metaText, fontMeta, 'meta'));
    allLines.push({ text: '', kind: 'gap' });

    const cleaned = cleanTextForPdf(options.content);
    let inCode = false;
    for (const rawLine of cleaned.split('\n')) {
      const trimmed = rawLine.trim();
      if (trimmed === '[CODE]') {
        inCode = true;
        continue;
      }
      if (trimmed === '[/CODE]') {
        inCode = false;
        allLines.push({ text: '', kind: 'gap' });
        continue;
      }
      if (!trimmed) {
        allLines.push({ text: '', kind: 'gap' });
        continue;
      }
      if (inCode) {
        allLines.push(...wrapParagraph(rawLine, fontCode, 'code'));
      } else {
        allLines.push(...wrapParagraph(trimmed, fontBody, 'body'));
      }
    }

    // Paginate accurately using line heights
    const pagesLines: StyledLine[][] = [];
    let currentPage: StyledLine[] = [];
    let y = marginTop;
    const maxY = pageH - marginBottom - 36;

    for (const line of allLines) {
      const step =
        line.kind === 'title'
          ? 56
          : line.kind === 'meta'
            ? 36
            : line.kind === 'code'
              ? codeLineH
              : line.kind === 'gap'
                ? 22
                : lineH;
      if (y + step > maxY && currentPage.length > 0) {
        pagesLines.push(currentPage);
        currentPage = [];
        y = marginTop;
      }
      currentPage.push(line);
      y += step;
    }
    if (currentPage.length > 0) pagesLines.push(currentPage);

    const jpegPages: PdfJpegPage[] = [];
    for (let pageIdx = 0; pageIdx < pagesLines.length; pageIdx++) {
      const canvas = document.createElement('canvas');
      canvas.width = pageW;
      canvas.height = pageH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return {
          ok: false,
          filename: '',
          pageCount: 0,
          error: 'Could not initialize PDF page canvas.',
        };
      }

      // White A4 background
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, pageW, pageH);
      ctx.textBaseline = 'top';

      let drawY = marginTop;
      for (const line of pagesLines[pageIdx]) {
        if (line.kind === 'gap') {
          drawY += 22;
          continue;
        }
        if (line.kind === 'title') {
          ctx.font = fontTitle;
          ctx.fillStyle = '#0F172A';
          ctx.fillText(line.text, marginX, drawY);
          drawY += 56;
        } else if (line.kind === 'meta') {
          ctx.font = fontMeta;
          ctx.fillStyle = '#64748B';
          ctx.fillText(line.text, marginX, drawY);
          drawY += 32;
          ctx.fillStyle = '#CBD5E1';
          ctx.fillRect(marginX, drawY, usableW, 2);
          drawY += 12;
        } else if (line.kind === 'code') {
          ctx.fillStyle = '#F1F5F9';
          ctx.fillRect(marginX - 10, drawY - 4, usableW + 20, codeLineH);
          ctx.font = fontCode;
          ctx.fillStyle = '#0F172A';
          ctx.fillText(line.text, marginX, drawY + 2);
          drawY += codeLineH;
        } else {
          ctx.font = fontBody;
          ctx.fillStyle = '#1E293B';
          ctx.fillText(line.text, marginX, drawY);
          drawY += lineH;
        }
      }

      // Footer page number
      ctx.font = fontMeta;
      ctx.fillStyle = '#94A3B8';
      ctx.fillText(
        `Page ${pageIdx + 1} / ${pagesLines.length}`,
        marginX,
        pageH - marginBottom + 10
      );

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.9)
      );
      if (!blob) {
        return {
          ok: false,
          filename: '',
          pageCount: 0,
          error: 'Could not encode PDF page image.',
        };
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      jpegPages.push({ jpegBytes: bytes, widthPx: pageW, heightPx: pageH });
    }

    const pdfBytes = buildPdfFromJpegPages(jpegPages);
    const pdfBuffer = pdfBytes.buffer.slice(
      pdfBytes.byteOffset,
      pdfBytes.byteOffset + pdfBytes.byteLength
    ) as ArrayBuffer;
    const pdfBlob = new Blob([pdfBuffer], { type: 'application/pdf' });
    const filename = sanitizePdfFilename(options.title || 'jarvis-export');

    const url = URL.createObjectURL(pdfBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 5000);

    return { ok: true, filename, pageCount: jpegPages.length };
  } catch (err) {
    return {
      ok: false,
      filename: '',
      pageCount: 0,
      error: err instanceof Error ? err.message : 'PDF generation failed.',
    };
  }
}
