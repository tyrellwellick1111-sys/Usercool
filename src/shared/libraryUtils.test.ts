import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLibraryCitations,
  chunkLibraryText,
  cosineSimilarity,
  isExplicitLibraryQuery,
  searchLibraryChunks,
  shouldQueryLibraryForPrompt,
  TOP_LIBRARY_CHUNKS,
  validateLibraryAddPayload,
} from './libraryUtils.ts';
import type { LibraryChunk, LibraryDocument } from './types.ts';

test('chunkLibraryText splits sections by Markdown headings and section labels', () => {
  const sample = [
    '# Introduction',
    'Project Aurora uses solar microgrids for backup power in Pune.',
    '',
    '## Battery Sizing',
    'Minimum bank is 48V 200Ah LiFePO4 with dual MPPT controllers.',
    '',
    'Section 3: Maintenance',
    'Inspect inverter terminals every 90 days.',
  ].join('\n');

  const chunks = chunkLibraryText({
    documentId: 'lib-aurora',
    documentTitle: 'Aurora Spec',
    text: sample,
    maxChunkChars: 500,
  });

  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].sectionTitle, 'Introduction');
  assert.equal(chunks[1].sectionTitle, 'Battery Sizing');
  assert.equal(chunks[2].sectionTitle, 'Section 3: Maintenance');
  assert.ok(chunks[1].keywords.includes('lifepo4'));
});

test('chunkLibraryText splits oversized section into overlapping Part chunks', () => {
  const longSection = `# Manual\n${'Turbine inspection checklist step requires torque check at 45 Nm. '.repeat(35)}`;
  const chunks = chunkLibraryText({
    documentId: 'lib-long',
    documentTitle: 'Turbine Guide',
    text: longSection,
    maxChunkChars: 360,
    overlapChars: 80,
  });

  assert.ok(chunks.length >= 3);
  assert.ok(chunks[0].sectionTitle.startsWith('Manual (Part 1)'));
  assert.ok(chunks[1].sectionTitle.startsWith('Manual (Part 2)'));
});

test('searchLibraryChunks returns at most top 3 chunks and builds citations', () => {
  const chunks: LibraryChunk[] = Array.from({ length: 8 }, (_, idx) => ({
    id: `c-${idx}`,
    documentId: 'lib-solar',
    documentTitle: 'Solar Handbook',
    sectionTitle: `Module ${idx + 1}`,
    chunkIndex: idx,
    text:
      idx === 4
        ? 'MPPT charge controller efficiency peaks at 98.4 percent under 48V solar array load.'
        : `General solar panel mounting specification note ${idx + 1}.`,
    keywords:
      idx === 4
        ? ['mppt', 'controller', 'efficiency', 'solar', '48v']
        : ['general', 'solar', 'panel', 'mounting'],
  }));

  const ranked = searchLibraryChunks({
    chunks,
    query: 'MPPT solar controller efficiency',
    topK: 10, // should still clamp to TOP_LIBRARY_CHUNKS (3)
  });

  assert.equal(ranked.length, TOP_LIBRARY_CHUNKS);
  assert.equal(ranked[0].chunk.sectionTitle, 'Module 5');

  const citations = buildLibraryCitations(ranked);
  assert.equal(citations.length, 3);
  assert.equal(citations[0].documentTitle, 'Solar Handbook');
  assert.equal(citations[0].sectionTitle, 'Module 5');
});

test('searchLibraryChunks uses cosine embedding similarity when keywords differ and respects no-match gate', () => {
  const chunks: LibraryChunk[] = [
    {
      id: 'c-sem',
      documentId: 'lib-med',
      documentTitle: 'Clinic Guide',
      sectionTitle: 'Hydration Protocol',
      chunkIndex: 0,
      text: 'Consume electrolytes slowly after endurance running sessions.',
      keywords: ['consume', 'electrolytes', 'endurance', 'running'],
      embedding: [0.95, 0.25, 0.05],
    },
    {
      id: 'c-other',
      documentId: 'lib-tax',
      documentTitle: 'Tax Notes',
      sectionTitle: 'Deductions',
      chunkIndex: 0,
      text: 'Standard deduction applies to salaried filings.',
      keywords: ['standard', 'deduction', 'salaried'],
      embedding: [0.05, 0.1, 0.99],
    },
  ];

  assert.ok(cosineSimilarity([0.95, 0.25, 0.05], [0.94, 0.28, 0.04]) > 0.99);

  const semanticHits = searchLibraryChunks({
    chunks,
    query: 'marathon water recovery',
    queryEmbedding: [0.94, 0.28, 0.04],
    topK: 3,
  });
  assert.equal(semanticHits.length, 1);
  assert.equal(semanticHits[0].chunk.sectionTitle, 'Hydration Protocol');

  const noHits = searchLibraryChunks({
    chunks,
    query: 'quantum chromodynamics quarks',
    queryEmbedding: [-0.9, -0.5, 0.0],
    topK: 3,
  });
  assert.equal(noHits.length, 0);
});

test('shouldQueryLibraryForPrompt preserves fast path for simple chat', () => {
  const docs: LibraryDocument[] = [
    {
      id: 'lib-1',
      title: 'Galaxy Tab Setup',
      kind: 'note',
      sizeBytes: 420,
      chunkCount: 1,
      embeddingModel: null,
      tags: ['tablet'],
      createdAt: '2026-12-16T00:00:00.000Z',
      updatedAt: '2026-12-16T00:00:00.000Z',
    },
  ];
  const chunks: LibraryChunk[] = [
    {
      id: 'c-1',
      documentId: 'lib-1',
      documentTitle: 'Galaxy Tab Setup',
      sectionTitle: 'Display Settings',
      chunkIndex: 0,
      text: 'Enable 120Hz adaptive refresh rate and S Pen air actions.',
      keywords: ['enable', '120hz', 'adaptive', 'refresh', 'pen', 'actions'],
    },
  ];

  assert.equal(
    shouldQueryLibraryForPrompt({ prompt: 'hi', documents: docs, chunks }),
    false
  );
  assert.equal(
    shouldQueryLibraryForPrompt({ prompt: 'tell me a joke', documents: docs, chunks }),
    false
  );
  assert.equal(
    shouldQueryLibraryForPrompt({
      prompt: 'Check my library for pen actions',
      documents: docs,
      chunks,
    }),
    true
  );
  assert.equal(
    shouldQueryLibraryForPrompt({
      prompt: 'What 120hz adaptive refresh rate works best?',
      documents: docs,
      chunks,
    }),
    true
  );
  assert.equal(isExplicitLibraryQuery('Search my library for backup policy'), true);
});

test('validateLibraryAddPayload enforces size limit, allowed extensions, and non-empty text', () => {
  const validNote = validateLibraryAddPayload({
    kind: 'note',
    title: 'Architecture Notes',
    textContent: '# API Layer\nAll routes verify bearer tokens.',
    tags: ['security'],
  });
  assert.equal(validNote.ok, true);

  const badExt = validateLibraryAddPayload({
    kind: 'text',
    title: 'Binary Blob',
    fileName: 'installer.exe',
    textContent: 'MZ',
  });
  assert.equal(badExt.ok, false);

  const validPdf = validateLibraryAddPayload({
    kind: 'pdf',
    title: 'User Manual',
    fileName: 'manual.pdf',
    dataBase64: Buffer.from('%PDF-1.4\nhello').toString('base64'),
  });
  assert.equal(validPdf.ok, true);

  const oversized = validateLibraryAddPayload({
    kind: 'pdf',
    title: 'Huge PDF',
    fileName: 'huge.pdf',
    dataBase64: 'A'.repeat(14_500_000),
  });
  assert.equal(oversized.ok, false);
});
