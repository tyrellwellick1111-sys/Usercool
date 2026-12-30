import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExamMetaTags,
  buildExamPrepModeInstruction,
  buildExamPrepSystemDirective,
  detectExamPrepMode,
  EXAM_PREP_MODES,
  extractExamFilterFromPrompt,
  filterChunksForExamContext,
  filterLibraryDocumentsByExamMeta,
  formatExamMaterialTypeLabel,
  formatExamMetaBadge,
  formatLibraryDocCitationLabel,
  normalizeExamCourse,
  normalizeExamDocumentMeta,
  normalizeExamMaterialType,
  normalizeExamYear,
} from './examPrepUtils.ts';
import { validateLibraryAddPayload } from './libraryUtils.ts';
import { classifyAgentIntent } from './jarvisLogic.ts';
import { DEFAULT_AGENTS, getAgentDisplayName } from './agents.ts';
import type { LibraryChunk, LibraryDocument } from './types.ts';

function makeDoc(overrides: Partial<LibraryDocument> & { id: string; title: string }): LibraryDocument {
  return {
    kind: 'text',
    sizeBytes: 240,
    tags: [],
    chunkCount: 1,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function makeChunk(
  doc: LibraryDocument,
  text: string,
  sectionTitle = 'Unit 1'
): LibraryChunk {
  return {
    id: `chunk-${doc.id}`,
    documentId: doc.id,
    documentTitle: doc.title,
    sectionTitle,
    chunkIndex: 0,
    text,
    keywords: text.toLowerCase().split(/\s+/).filter(Boolean),
  };
}

test('examPrepUtils: normalizes BA & Veterinary AHDP courses, years, and material types', () => {
  assert.equal(normalizeExamCourse('BA'), 'BA');
  assert.equal(normalizeExamCourse('B.A.'), 'BA');
  assert.equal(normalizeExamCourse('bachelor of arts'), 'BA');
  assert.equal(normalizeExamCourse('AHDP'), 'Veterinary AHDP');
  assert.equal(normalizeExamCourse('veterinary'), 'Veterinary AHDP');
  assert.equal(normalizeExamCourse('Animal Husbandry Diploma'), 'Veterinary AHDP');
  assert.equal(normalizeExamCourse('MBA'), undefined);

  assert.equal(normalizeExamYear('1st'), '1st Year');
  assert.equal(normalizeExamYear('2nd year'), '2nd Year');
  assert.equal(normalizeExamYear('3rd yr'), '3rd Year');
  assert.equal(normalizeExamYear('sem 4'), 'Semester 4');

  assert.equal(normalizeExamMaterialType('syllabus'), 'syllabus');
  assert.equal(normalizeExamMaterialType('note'), 'notes');
  assert.equal(normalizeExamMaterialType('notes'), 'notes');
  assert.equal(normalizeExamMaterialType('old question paper'), 'question_paper');
  assert.equal(normalizeExamMaterialType('PYQ'), 'question_paper');
  assert.equal(normalizeExamMaterialType('previous year paper'), 'question_paper');
  assert.equal(normalizeExamMaterialType('random'), undefined);

  assert.equal(formatExamMaterialTypeLabel('question_paper'), 'Old Question Paper');
  assert.equal(formatExamMaterialTypeLabel('syllabus'), 'Syllabus');
  assert.equal(formatExamMaterialTypeLabel('notes'), 'Notes');
});

test('examPrepUtils: formats badges, searchable tags, and citation labels', () => {
  const meta = normalizeExamDocumentMeta({
    examCourse: 'ahdp',
    examYear: '2nd',
    examSubject: '  Veterinary   Anatomy ',
    examMaterialType: 'pyq',
  });

  assert.equal(formatExamMetaBadge(meta), 'Veterinary AHDP · 2nd Year · Veterinary Anatomy · Old Question Paper');
  assert.deepEqual(buildExamMetaTags(meta), [
    'veterinary ahdp',
    '2nd year',
    'veterinary anatomy',
    'question paper',
  ]);

  const doc = makeDoc({
    id: 'doc-1',
    title: 'AHDP Anatomy PYQ 2024',
    fileName: 'ahdp-anatomy-2024.pdf',
    ...meta,
  });
  assert.equal(
    formatLibraryDocCitationLabel(doc),
    'ahdp-anatomy-2024.pdf (Veterinary AHDP · 2nd Year · Veterinary Anatomy · Old Question Paper)'
  );
});

test('examPrepUtils: extracts exam filter from prompt and isolates BA vs AHDP chunks strictly', () => {
  const baDoc = makeDoc({
    id: 'ba-hist',
    title: 'BA History Notes',
    fileName: 'ba-history-1st.txt',
    examCourse: 'BA',
    examYear: '1st Year',
    examSubject: 'History',
    examMaterialType: 'notes',
    tags: ['ba', '1st year', 'history', 'notes'],
  });
  const ahdpDoc = makeDoc({
    id: 'ahdp-anat',
    title: 'AHDP Anatomy Syllabus',
    fileName: 'ahdp-anatomy-2nd.txt',
    examCourse: 'Veterinary AHDP',
    examYear: '2nd Year',
    examSubject: 'Anatomy',
    examMaterialType: 'syllabus',
    tags: ['veterinary ahdp', '2nd year', 'anatomy', 'syllabus'],
  });

  const docs = [baDoc, ahdpDoc];
  const chunks = [
    makeChunk(baDoc, 'Mauryan Empire administration and Ashoka edicts.'),
    makeChunk(ahdpDoc, 'Ruminant digestive system: rumen, reticulum, omasum, abomasum.'),
  ];

  const ahdpFilter = extractExamFilterFromPrompt('Show AHDP 2nd year syllabus topics');
  assert.deepEqual(ahdpFilter, {
    examCourse: 'Veterinary AHDP',
    examYear: '2nd Year',
    examMaterialType: 'syllabus',
  });

  const filteredDocs = filterLibraryDocumentsByExamMeta(docs, ahdpFilter);
  assert.deepEqual(
    filteredDocs.map((d) => d.id),
    ['ahdp-anat']
  );

  const filteredChunks = filterChunksForExamContext(chunks, docs, ahdpFilter);
  assert.deepEqual(
    filteredChunks.map((c) => c.documentId),
    ['ahdp-anat']
  );

  // Strict isolation: asking for AHDP 1st year old question paper must NOT leak BA or AHDP 2nd year docs.
  const missingFilter = extractExamFilterFromPrompt('Give me AHDP 1st year old question paper');
  assert.deepEqual(missingFilter, {
    examCourse: 'Veterinary AHDP',
    examYear: '1st Year',
    examMaterialType: 'question_paper',
  });
  assert.deepEqual(filterChunksForExamContext(chunks, docs, missingFilter), []);
});

test('examPrepUtils: detects all 6 exam prep modes cleanly', () => {
  assert.equal(EXAM_PREP_MODES.length, 6);
  assert.equal(detectExamPrepMode('Explain rumen digestion simply in Hinglish'), 'explain_hinglish');
  assert.equal(detectExamPrepMode('Write a short answer for 5 marks on Ashoka'), 'short_answer');
  assert.equal(detectExamPrepMode('Give a long exam answer 15 marks on mastitis'), 'long_answer');
  assert.equal(detectExamPrepMode('Make a 5-question MCQ quiz on veterinary pharmacology'), 'mcq_quiz');
  assert.equal(detectExamPrepMode('Create quick revision notes for BA Sociology'), 'revision_notes');
  assert.equal(detectExamPrepMode('Build a study plan by exam date 20 May'), 'study_plan');

  assert.match(buildExamPrepModeInstruction('mcq_quiz'), /5 clear 4-option MCQs/i);
  assert.match(buildExamPrepModeInstruction('study_plan'), /Do NOT|ask for it instead of guessing/i);
});

test('examPrepUtils: builds strict uploaded-first, general-knowledge disclaimer, and no-guessing directives', () => {
  const matchedDirective = buildExamPrepSystemDirective({
    mode: 'short_answer',
    matchedDocsCount: 2,
    liveSearchAvailable: false,
    filter: { examCourse: 'Veterinary AHDP', examYear: '2nd Year' },
    totalLibraryDocsCount: 3,
  });
  assert.match(matchedDirective, /UPLOADED MATERIAL FIRST/i);
  assert.match(matchedDirective, /name which uploaded file/i);
  assert.match(matchedDirective, /general knowledge/i);
  assert.match(matchedDirective, /NO GUESSING RULE/i);
  assert.match(matchedDirective, /LIVE SEARCH UNAVAILABLE/i);

  const missingDirective = buildExamPrepSystemDirective({
    mode: 'explain_hinglish',
    matchedDocsCount: 0,
    liveSearchAvailable: false,
    filter: { examCourse: 'BA', examYear: '1st Year' },
    totalLibraryDocsCount: 2,
  });
  assert.match(missingDirective, /UPLOADED MATERIAL NOT FOUND/i);
  assert.match(missingDirective, /general knowledge par based hai/i);
  assert.match(missingDirective, /LIVE SEARCH UNAVAILABLE/i);

  const emptyLibraryDirective = buildExamPrepSystemDirective({
    mode: 'study_plan',
    matchedDocsCount: 0,
    liveSearchAvailable: true,
    totalLibraryDocsCount: 0,
  });
  assert.match(emptyLibraryDirective, /NO UPLOADED MATERIAL YET/i);
  assert.match(emptyLibraryDirective, /Live web search is available/i);
});

test('libraryUtils & routing: validates exam metadata and routes BA/AHDP prompts to exam_prep', () => {
  const valid = validateLibraryAddPayload({
    kind: 'note',
    title: 'AHDP Pharmacology Notes',
    textContent: 'Antibiotics overview for veterinary students.',
    examCourse: 'AHDP',
    examYear: '2nd',
    examSubject: 'Pharmacology',
    examMaterialType: 'notes',
    tags: ['exam'],
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.data.examCourse, 'Veterinary AHDP');
    assert.equal(valid.data.examYear, '2nd Year');
    assert.equal(valid.data.examSubject, 'Pharmacology');
    assert.equal(valid.data.examMaterialType, 'notes');
    assert.ok(valid.data.tags.includes('veterinary ahdp'));
    assert.ok(valid.data.tags.includes('pharmacology'));
  }

  const examAgent = DEFAULT_AGENTS.find((a) => a.id === 'exam_prep');
  assert.ok(examAgent);
  assert.equal(getAgentDisplayName('exam_prep'), 'Exam Prep');

  const route = classifyAgentIntent(
    'Prepare MCQ quiz from my AHDP 2nd year veterinary syllabus and old question paper',
    'auto',
    DEFAULT_AGENTS
  );
  assert.equal(route.agentId, 'exam_prep');
});
