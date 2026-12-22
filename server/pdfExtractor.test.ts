import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { extractTextFromPdfBuffer } from './pdfExtractor.ts';

function buildMinimalPdfFromStream(contentStream: Buffer, compressed: boolean): Buffer {
  const body = compressed ? zlib.deflateSync(contentStream) : contentStream;
  const filterHeader = compressed ? ' /Filter /FlateDecode' : '';
  const header = Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Length ${body.length}${filterHeader} >>\nstream\n`,
    'latin1'
  );
  const footer = Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1');
  return Buffer.concat([header, body, footer]);
}

test('extractTextFromPdfBuffer extracts readable text from uncompressed PDF streams', () => {
  const content = Buffer.from(
    'BT\n/F1 12 Tf\n72 720 Td\n(Hello Project Jarvis) Tj\nT*\n(Tablet Invoice Total: 450 INR) Tj\nET',
    'latin1'
  );
  const pdfBuffer = buildMinimalPdfFromStream(content, false);
  const extracted = extractTextFromPdfBuffer(pdfBuffer);

  assert.equal(extracted.includes('Hello Project Jarvis'), true);
  assert.equal(extracted.includes('Tablet Invoice Total: 450 INR'), true);
});

test('extractTextFromPdfBuffer inflates FlateDecode compressed PDF streams cleanly', () => {
  const content = Buffer.from(
    'BT\n/F1 12 Tf\n72 720 Td\n[(Chapter 1: ) -20 (Quantum ) (Mechanics)] TJ\nT*\n(Exam date: Friday 10 AM IST) Tj\nET',
    'latin1'
  );
  const pdfBuffer = buildMinimalPdfFromStream(content, true);
  const extracted = extractTextFromPdfBuffer(pdfBuffer);

  assert.equal(extracted.includes('Chapter 1: Quantum Mechanics'), true);
  assert.equal(extracted.includes('Exam date: Friday 10 AM IST'), true);
});

test('extractTextFromPdfBuffer handles corrupt or empty buffers without throwing', () => {
  assert.equal(extractTextFromPdfBuffer(Buffer.alloc(0)), '');
  const badStream = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Length 5 /Filter /FlateDecode >>\nstream\nhello\nendstream\nendobj',
    'latin1'
  );
  assert.equal(extractTextFromPdfBuffer(badStream), '');
});
