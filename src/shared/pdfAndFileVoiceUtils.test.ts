import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPdfFromJpegPages,
  cleanTextForPdf,
  evaluateVoiceAttachmentCommand,
  isPdfExportCommand,
  paginateItems,
  sanitizePdfFilename,
} from './pdfAndFileVoiceUtils.ts';

test('evaluateVoiceAttachmentCommand uses attached file or asks clarifying question when unclear', () => {
  // Explicit file ref with file attached -> use_attachment
  assert.deepEqual(
    evaluateVoiceAttachmentCommand({
      prompt: 'is file ka summary batao',
      hasAttachment: true,
      attachmentName: 'notes.pdf',
      hasRecentAssistantReply: true,
    }),
    { status: 'use_attachment' }
  );

  // Explicit file ref with NO file attached -> ask_clarify
  const missing = evaluateVoiceAttachmentCommand({
    prompt: 'read this pdf',
    hasAttachment: false,
    hasRecentAssistantReply: false,
  });
  assert.equal(missing.status, 'ask_clarify');
  assert.equal(Boolean(missing.question), true);

  // Ambiguous short command with BOTH attachment and recent reply -> ask_clarify
  const ambiguous = evaluateVoiceAttachmentCommand({
    prompt: 'isko explain karo',
    hasAttachment: true,
    attachmentName: 'demo.ts',
    hasRecentAssistantReply: true,
  });
  assert.equal(ambiguous.status, 'ask_clarify');
  assert.equal(ambiguous.question?.includes('demo.ts'), true);

  // No attachment, ordinary prompt -> none
  assert.deepEqual(
    evaluateVoiceAttachmentCommand({
      prompt: 'what is the capital of India',
      hasAttachment: false,
      hasRecentAssistantReply: true,
    }),
    { status: 'none' }
  );
});

test('isPdfExportCommand recognizes English, Hinglish, and Hindi PDF requests', () => {
  assert.equal(isPdfExportCommand('make PDF of this'), true);
  assert.equal(isPdfExportCommand('iska pdf banao'), true);
  assert.equal(isPdfExportCommand('export as pdf'), true);
  assert.equal(isPdfExportCommand('पीडीएफ बनाओ'), true);
  assert.equal(isPdfExportCommand('explain React hooks'), false);
});

test('cleanTextForPdf preserves Hindi Devanagari text and removes markdown syntax cleanly', () => {
  const raw = '### **नमस्ते** दुनिया\nयह एक [लिंक](https://example.com) है।\n```js\nconst a = 1;\n```';
  const cleaned = cleanTextForPdf(raw);
  assert.equal(cleaned.includes('नमस्ते दुनिया'), true);
  assert.equal(cleaned.includes('यह एक लिंक (https://example.com) है।'), true);
  assert.equal(cleaned.includes('[CODE]'), true);
  assert.equal(cleaned.includes('**'), false);
});

test('buildPdfFromJpegPages creates valid multi-page %PDF-1.4 bytes with xref and EOF', () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
  const pdf = buildPdfFromJpegPages([
    { jpegBytes: fakeJpeg, widthPx: 1240, heightPx: 1754 },
    { jpegBytes: fakeJpeg, widthPx: 1240, heightPx: 1754 },
  ]);
  const ascii = new TextDecoder('latin1').decode(pdf);

  assert.equal(ascii.startsWith('%PDF-1.4'), true);
  assert.equal(ascii.includes('/Type /Catalog'), true);
  assert.equal(ascii.includes('/Count 2'), true);
  assert.equal(ascii.includes('/Filter /DCTDecode'), true);
  assert.equal(ascii.includes('xref'), true);
  assert.equal(ascii.trimEnd().endsWith('%%EOF'), true);

  assert.equal(sanitizePdfFilename('Hindi / Notes: 2026?'), 'Hindi-Notes-2026.pdf');
  assert.deepEqual(paginateItems([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});
