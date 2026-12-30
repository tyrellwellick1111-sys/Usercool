import type {
  ExamCourse,
  ExamMaterialType,
  ExamPrepMode,
  LibraryChunk,
  LibraryDocument,
} from './types.ts';

export const EXAM_COURSES: readonly ExamCourse[] = ['BA', 'Veterinary AHDP'] as const;

export const EXAM_YEARS: readonly string[] = ['1st Year', '2nd Year', '3rd Year'] as const;

export const EXAM_MATERIAL_TYPES: ReadonlyArray<{
  value: ExamMaterialType;
  label: string;
}> = [
  { value: 'syllabus', label: 'Syllabus' },
  { value: 'notes', label: 'Notes' },
  { value: 'question_paper', label: 'Old Question Paper' },
] as const;

export const EXAM_PREP_MODES: ReadonlyArray<{
  id: ExamPrepMode;
  label: string;
  shortLabel: string;
  starter: string;
}> = [
  {
    id: 'explain_hinglish',
    label: 'Explain simply in Hinglish',
    shortLabel: 'Explain (Hinglish)',
    starter: 'Explain this simply in Hinglish: ',
  },
  {
    id: 'short_answer',
    label: 'Short exam answer',
    shortLabel: 'Short Answer',
    starter: 'Write a short exam answer (4-5 lines / 2-5 marks) on: ',
  },
  {
    id: 'long_answer',
    label: 'Long exam answer',
    shortLabel: 'Long Answer',
    starter: 'Write a detailed long exam answer (headings + points, 10-15 marks) on: ',
  },
  {
    id: 'mcq_quiz',
    label: 'MCQ quiz',
    shortLabel: 'MCQ Quiz',
    starter: 'Create a 5-question MCQ quiz with answers and short explanations on: ',
  },
  {
    id: 'revision_notes',
    label: 'Revision notes',
    shortLabel: 'Revision Notes',
    starter: 'Make crisp bullet-point revision notes for: ',
  },
  {
    id: 'study_plan',
    label: 'Study plan by exam date',
    shortLabel: 'Study Plan',
    starter: 'Make a day-wise study plan for my exam date (Date: [DD Mon YYYY], Subject: [Subject]): ',
  },
] as const;

export interface ExamDocumentMeta {
  examCourse?: ExamCourse;
  examYear?: string;
  examSubject?: string;
  examMaterialType?: ExamMaterialType;
}

export interface ExamFilterCriteria {
  examCourse?: ExamCourse;
  examYear?: string;
  examSubject?: string;
  examMaterialType?: ExamMaterialType;
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function normalizeExamCourse(raw: unknown): ExamCourse | undefined {
  const value = cleanText(raw, 40).toLowerCase();
  if (!value) return undefined;
  if (
    value === 'ba' ||
    value === 'b.a.' ||
    value === 'b.a' ||
    value === 'bachelor of arts'
  ) {
    return 'BA';
  }
  if (
    value === 'veterinary ahdp' ||
    value === 'ahdp' ||
    value === 'vet' ||
    value === 'veterinary' ||
    value === 'animal husbandry' ||
    value === 'animal husbandry diploma'
  ) {
    return 'Veterinary AHDP';
  }
  return undefined;
}

export function normalizeExamYear(raw: unknown): string | undefined {
  const value = cleanText(raw, 24).toLowerCase();
  if (!value) return undefined;
  if (/^(?:1|1st|first)(?:\s*year|\s*yr)?$/.test(value)) return '1st Year';
  if (/^(?:2|2nd|second)(?:\s*year|\s*yr)?$/.test(value)) return '2nd Year';
  if (/^(?:3|3rd|third)(?:\s*year|\s*yr)?$/.test(value)) return '3rd Year';
  if (/^sem(?:ester)?\s*[1-6]$/.test(value)) {
    const num = value.replace(/\D+/g, '');
    return `Semester ${num}`;
  }
  return cleanText(raw, 24) || undefined;
}

export function normalizeExamMaterialType(raw: unknown): ExamMaterialType | undefined {
  const value = cleanText(raw, 32).toLowerCase();
  if (!value) return undefined;
  if (value === 'syllabus') return 'syllabus';
  if (value === 'notes' || value === 'note') return 'notes';
  if (
    value === 'question_paper' ||
    value === 'question paper' ||
    value === 'old question paper' ||
    value === 'old paper' ||
    value === 'previous year' ||
    value === 'previous year paper' ||
    value === 'pyq' ||
    value === 'paper'
  ) {
    return 'question_paper';
  }
  return undefined;
}

export function normalizeExamDocumentMeta(raw: {
  examCourse?: unknown;
  examYear?: unknown;
  examSubject?: unknown;
  examMaterialType?: unknown;
}): ExamDocumentMeta {
  const examCourse = normalizeExamCourse(raw.examCourse);
  const examYear = normalizeExamYear(raw.examYear);
  const examSubject = cleanText(raw.examSubject, 60) || undefined;
  const examMaterialType = normalizeExamMaterialType(raw.examMaterialType);
  return {
    ...(examCourse ? { examCourse } : {}),
    ...(examYear ? { examYear } : {}),
    ...(examSubject ? { examSubject } : {}),
    ...(examMaterialType ? { examMaterialType } : {}),
  };
}

export function formatExamMaterialTypeLabel(type?: ExamMaterialType): string {
  if (type === 'syllabus') return 'Syllabus';
  if (type === 'notes') return 'Notes';
  if (type === 'question_paper') return 'Old Question Paper';
  return '';
}

export function formatExamMetaBadge(meta: ExamDocumentMeta): string {
  const parts: string[] = [];
  if (meta.examCourse) parts.push(meta.examCourse);
  if (meta.examYear) parts.push(meta.examYear);
  if (meta.examSubject) parts.push(meta.examSubject);
  if (meta.examMaterialType) parts.push(formatExamMaterialTypeLabel(meta.examMaterialType));
  return parts.join(' · ');
}

export function buildExamMetaTags(meta: ExamDocumentMeta): string[] {
  const tags: string[] = [];
  if (meta.examCourse) tags.push(meta.examCourse.toLowerCase());
  if (meta.examYear) tags.push(meta.examYear.toLowerCase());
  if (meta.examSubject) tags.push(meta.examSubject.toLowerCase());
  if (meta.examMaterialType) tags.push(meta.examMaterialType.replace('_', ' '));
  return tags;
}

export function extractExamFilterFromPrompt(prompt: string): ExamFilterCriteria {
  const lower = prompt.toLowerCase();
  const filter: ExamFilterCriteria = {};

  if (/\b(ahdp|veterinary|vet\b|animal\s+husbandry|pashudhan|lsa)\b/i.test(lower)) {
    filter.examCourse = 'Veterinary AHDP';
  } else if (/\b(b\.?\s*a\.?|bachelor\s+of\s+arts)\b/i.test(lower)) {
    filter.examCourse = 'BA';
  }

  if (/\b(1st|first)\s*(?:year|yr)\b/i.test(lower) || /\byear\s*1\b/i.test(lower)) {
    filter.examYear = '1st Year';
  } else if (/\b(2nd|second)\s*(?:year|yr)\b/i.test(lower) || /\byear\s*2\b/i.test(lower)) {
    filter.examYear = '2nd Year';
  } else if (/\b(3rd|third)\s*(?:year|yr)\b/i.test(lower) || /\byear\s*3\b/i.test(lower)) {
    filter.examYear = '3rd Year';
  }

  if (/\b(syllabus|course\s+outline)\b/i.test(lower)) {
    filter.examMaterialType = 'syllabus';
  } else if (/\b(old\s+paper|question\s+paper|previous\s+year|pyq|past\s+paper)\b/i.test(lower)) {
    filter.examMaterialType = 'question_paper';
  } else if (/\b(notes|revision\s+notes)\b/i.test(lower)) {
    filter.examMaterialType = 'notes';
  }

  return filter;
}

export function filterLibraryDocumentsByExamMeta(
  documents: LibraryDocument[],
  filter: ExamFilterCriteria
): LibraryDocument[] {
  const subjectNeedle = filter.examSubject?.trim().toLowerCase() || '';
  return documents.filter((doc) => {
    if (filter.examCourse && doc.examCourse !== filter.examCourse) return false;
    if (filter.examYear && doc.examYear !== filter.examYear) return false;
    if (filter.examMaterialType && doc.examMaterialType !== filter.examMaterialType) {
      return false;
    }
    if (subjectNeedle) {
      const haystack = `${doc.examSubject ?? ''} ${doc.title} ${doc.tags.join(' ')}`.toLowerCase();
      if (!haystack.includes(subjectNeedle)) return false;
    }
    return true;
  });
}

export function detectExamPrepMode(prompt: string): ExamPrepMode {
  const lower = prompt.toLowerCase();
  if (/\b(study\s*plan|timetable|time\s*table|schedule\s+for\s+exam|exam\s+date|days?\s+left|plan\s+by\s+date)\b/i.test(lower)) {
    return 'study_plan';
  }
  if (/\b(mcq|multiple\s+choice|quiz|objective\s+question|test\s+me)\b/i.test(lower)) {
    return 'mcq_quiz';
  }
  if (/\b(revision\s+notes?|short\s+notes?|quick\s+revision|bullet\s+notes?|summary\s+notes?|cheat\s*sheet)\b/i.test(lower)) {
    return 'revision_notes';
  }
  if (/\b(long\s+(?:exam\s+)?answer|detailed\s+answer|essay\s+answer|10\s*marks?|15\s*marks?|20\s*marks?)\b/i.test(lower)) {
    return 'long_answer';
  }
  if (/\b(short\s+(?:exam\s+)?answer|2\s*marks?|3\s*marks?|5\s*marks?|brief\s+answer|in\s+short)\b/i.test(lower)) {
    return 'short_answer';
  }
  return 'explain_hinglish';
}

export function filterChunksForExamContext(
  chunks: LibraryChunk[],
  documents: LibraryDocument[],
  filter: ExamFilterCriteria
): LibraryChunk[] {
  const hasFilter = Boolean(
    filter.examCourse || filter.examYear || filter.examMaterialType || filter.examSubject
  );
  if (!hasFilter) return chunks;
  const matchingDocs = filterLibraryDocumentsByExamMeta(documents, filter);
  if (matchingDocs.length === 0) return [];
  const docIdSet = new Set(matchingDocs.map((d) => d.id));
  return chunks.filter((c) => docIdSet.has(c.documentId));
}

export function formatLibraryDocCitationLabel(
  doc: Pick<LibraryDocument, 'title' | 'fileName' | 'examCourse' | 'examYear' | 'examSubject' | 'examMaterialType'>
): string {
  const name = doc.fileName || doc.title;
  const meta = formatExamMetaBadge(doc);
  return meta ? `${name} (${meta})` : name;
}

export function buildExamPrepModeInstruction(mode: ExamPrepMode): string {
  switch (mode) {
    case 'short_answer':
      return 'MODE (Short Exam Answer): Write a crisp, exam-ready answer in 4-6 lines (suitable for 2-5 marks) with key terms highlighted.';
    case 'long_answer':
      return 'MODE (Long Exam Answer): Write a structured, high-scoring answer (10-15 marks) with Introduction, numbered headings/points, important terms/examples, and a brief Conclusion.';
    case 'mcq_quiz':
      return 'MODE (MCQ Quiz): Give 5 clear 4-option MCQs (A-D) based on the material first, then provide the Answer Key with 1-line explanations at the bottom. Never reuse duplicate questions.';
    case 'revision_notes':
      return 'MODE (Revision Notes): Produce crisp bullet-point revision notes with key definitions, important lists/formulas, and likely exam points.';
    case 'study_plan':
      return 'MODE (Study Plan by Exam Date): Build a practical day-wise study & revision timetable working backward from the exam date provided by the user. If the user has NOT given an exam date or subject, ask for it instead of guessing a date.';
    case 'explain_hinglish':
    default:
      return 'MODE (Simple Hinglish Explanation): Explain clearly in easy, student-friendly Hinglish with simple real-life examples (BA / Veterinary AHDP context where relevant).';
  }
}

export function buildExamPrepSystemDirective(params: {
  mode: ExamPrepMode;
  matchedDocsCount: number;
  liveSearchAvailable: boolean;
  filter?: ExamFilterCriteria;
  totalLibraryDocsCount: number;
}): string {
  const { mode, matchedDocsCount, liveSearchAvailable, filter, totalLibraryDocsCount } = params;
  const filterBadge = filter ? formatExamMetaBadge(filter) : '';
  const lines = [
    'EXAM PREP AGENT GUIDELINES (BA & Veterinary AHDP Focus):',
    '- You help the user prepare for BA (Bachelor of Arts) and Veterinary AHDP (Animal Husbandry Diploma) exams using their uploaded syllabus, notes, and old question papers.',
    `- ${buildExamPrepModeInstruction(mode)}`,
    matchedDocsCount > 0
      ? `- UPLOADED MATERIAL FIRST (STRICT): Matching excerpts from the user's Library (${matchedDocsCount} chunk(s)${filterBadge ? ` for ${filterBadge}` : ''}) are included below. Base your answer on them FIRST and explicitly name which uploaded file(s) each answer came from (file name / document title and section). If part of the answer is missing from the uploaded files, clearly label that part as general knowledge and say it may need checking.`
      : totalLibraryDocsCount > 0
        ? `- UPLOADED MATERIAL NOT FOUND: The user's Library${filterBadge ? ` (filtered by ${filterBadge})` : ''} did NOT have matching content for this question. Explicitly state at the top: "Yeh mere uploaded material mein nahi mila — neeche diya jawab general knowledge par based hai aur official syllabus/notes se check karna zaroori ho sakta hai."`
        : `- NO UPLOADED MATERIAL YET: No study files are uploaded in the Library yet. Explicitly state that this answer is based on general knowledge and may need checking, and remind the user they can upload syllabus, notes, or old question papers in the Library tab (tagged by course, year, subject, and type).`,
    '- NO GUESSING RULE (STRICT): NEVER invent, guess, or assume exam dates, university timetables, official syllabus changes, cutoffs, or exam results. If asked for dates/syllabus/results not present in uploaded files or verified live search, refuse to guess.',
    liveSearchAvailable
      ? '- Live web search is available for verifying official dates/notices—cite only real returned source URLs.'
      : '- LIVE SEARCH UNAVAILABLE: Live web search is NOT available right now. Say this plainly whenever the user asks about latest exam dates, official syllabus updates, or results, and advise checking the official university/board website or uploaded PDF.',
  ];
  return lines.join('\n');
}
