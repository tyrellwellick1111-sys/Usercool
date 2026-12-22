import { sanitizeText } from './jarvisLogic.ts';
import type {
  MemoryCategory,
  MemoryTier,
  StudyFlashcard,
  StudyPack,
  StudyQuizQuestion,
} from './types.ts';

export const STUDY_QUIZ_COUNT = 10;
export const STUDY_FLASHCARD_MIN = 4;
export const STUDY_FLASHCARD_MAX = 12;

export function normalizeStudyQuizQuestions(
  rawList: unknown
): StudyQuizQuestion[] {
  if (!Array.isArray(rawList)) return [];
  const normalized: StudyQuizQuestion[] = [];
  const seenQuestions = new Set<string>();

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const question = sanitizeText(rec.question, 320);
    if (!question) continue;
    const qKey = question.toLowerCase();
    if (seenQuestions.has(qKey)) continue;

    const rawOptions = Array.isArray(rec.options)
      ? rec.options
          .map((opt) => sanitizeText(opt, 180))
          .filter(Boolean)
          .slice(0, 4)
      : [];
    if (rawOptions.length !== 4) continue;

    const rawIdx =
      typeof rec.correctIndex === 'number'
        ? rec.correctIndex
        : Number(rec.correctIndex);
    const correctIndex: 0 | 1 | 2 | 3 =
      Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx <= 3
        ? (rawIdx as 0 | 1 | 2 | 3)
        : 0;

    const explanation =
      sanitizeText(rec.explanation, 360) ||
      `Correct answer: ${rawOptions[correctIndex]}.`;

    seenQuestions.add(qKey);
    normalized.push({
      id: `q-${normalized.length + 1}`,
      question,
      options: [rawOptions[0], rawOptions[1], rawOptions[2], rawOptions[3]],
      correctIndex,
      explanation,
    });

    if (normalized.length >= STUDY_QUIZ_COUNT) break;
  }

  return normalized;
}

export function normalizeStudyFlashcards(rawList: unknown): StudyFlashcard[] {
  if (!Array.isArray(rawList)) return [];
  const normalized: StudyFlashcard[] = [];
  const seenFronts = new Set<string>();

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const front = sanitizeText(rec.front, 240);
    const back = sanitizeText(rec.back, 480);
    if (!front || !back) continue;
    const key = front.toLowerCase();
    if (seenFronts.has(key)) continue;
    seenFronts.add(key);

    normalized.push({
      id: `fc-${normalized.length + 1}`,
      front,
      back,
    });

    if (normalized.length >= STUDY_FLASHCARD_MAX) break;
  }

  return normalized;
}

export function normalizeGeneratedStudyPack(params: {
  raw: unknown;
  fallbackTitle: string;
  sourceLabel: string;
  topic: string;
  modelUsed: string;
  id?: string;
  generatedAt?: string;
}): { ok: true; studyPack: StudyPack } | { ok: false; error: string } {
  const { raw, fallbackTitle, sourceLabel, topic, modelUsed } = params;
  if (!raw || typeof raw !== 'object') {
    return {
      ok: false,
      error: 'Study generator returned an invalid response. Please try again.',
    };
  }

  const rec = raw as Record<string, unknown>;
  const title = sanitizeText(rec.title, 120) || sanitizeText(fallbackTitle, 120) || 'Study Pack';
  const summary = sanitizeText(rec.summary, 2400);
  if (!summary || summary.length < 20) {
    return {
      ok: false,
      error: 'Generated study summary was empty. Please refine your topic or file and retry.',
    };
  }

  const keyPoints = Array.isArray(rec.keyPoints)
    ? rec.keyPoints
        .map((kp) => sanitizeText(kp, 240))
        .filter(Boolean)
        .slice(0, 7)
    : [];

  const quiz = normalizeStudyQuizQuestions(rec.quiz);
  if (quiz.length !== STUDY_QUIZ_COUNT) {
    return {
      ok: false,
      error: `Expected ${STUDY_QUIZ_COUNT} valid quiz questions, got ${quiz.length}. Please retry.`,
    };
  }

  const flashcards = normalizeStudyFlashcards(rec.flashcards);
  if (flashcards.length < STUDY_FLASHCARD_MIN) {
    return {
      ok: false,
      error: `Expected at least ${STUDY_FLASHCARD_MIN} flashcards, got ${flashcards.length}. Please retry.`,
    };
  }

  return {
    ok: true,
    studyPack: {
      id: params.id || `study-${Date.now()}`,
      title,
      sourceLabel: sanitizeText(sourceLabel, 140) || title,
      topic: sanitizeText(topic, 200),
      summary,
      keyPoints,
      quiz,
      flashcards,
      modelUsed: sanitizeText(modelUsed, 64) || 'gemini-4-hydrogen',
      generatedAt: params.generatedAt || new Date().toISOString(),
    },
  };
}

export function formatStudyPackAsMarkdown(pack: StudyPack): string {
  const lines: string[] = [];
  lines.push(`# Study Pack: ${pack.title}`);
  lines.push(`Source: ${pack.sourceLabel}`);
  lines.push('');
  lines.push('## Short Summary');
  lines.push(pack.summary);

  if (pack.keyPoints.length > 0) {
    lines.push('');
    lines.push('## Key Takeaways');
    for (const kp of pack.keyPoints) {
      lines.push(`- ${kp}`);
    }
  }

  lines.push('');
  lines.push(`## Quiz (${pack.quiz.length} Questions)`);
  const optionLetters = ['A', 'B', 'C', 'D'] as const;
  pack.quiz.forEach((q, idx) => {
    lines.push('');
    lines.push(`${idx + 1}. ${q.question}`);
    q.options.forEach((opt, optIdx) => {
      lines.push(`   ${optionLetters[optIdx]}) ${opt}`);
    });
    lines.push(
      `   Answer: ${optionLetters[q.correctIndex]}) ${q.options[q.correctIndex]} — ${q.explanation}`
    );
  });

  lines.push('');
  lines.push(`## Flashcards (${pack.flashcards.length})`);
  pack.flashcards.forEach((card, idx) => {
    lines.push('');
    lines.push(`Card ${idx + 1}`);
    lines.push(`- Front: ${card.front}`);
    lines.push(`- Back: ${card.back}`);
  });

  return lines.join('\n');
}

export function buildStudyMemoryPayload(pack: StudyPack): {
  title: string;
  content: string;
  tier: MemoryTier;
  category: MemoryCategory;
  importance: 1 | 2 | 3 | 4 | 5;
  pinned: boolean;
  tags: string[];
} {
  const keyBullets = pack.keyPoints
    .slice(0, 4)
    .map((p) => `- ${p}`)
    .join('\n');
  const combined = `${pack.summary}\n${keyBullets}`.trim().slice(0, 1400);

  return {
    title: `Study: ${pack.title}`.slice(0, 100),
    content: combined,
    tier: 'episodic',
    category: 'fact',
    importance: 4,
    pinned: false,
    tags: ['study', 'flashcards'],
  };
}

export function scoreStudyQuizAttempt(
  quiz: StudyQuizQuestion[],
  answers: Record<string, number>
): {
  answeredCount: number;
  correctCount: number;
  totalCount: number;
} {
  let answeredCount = 0;
  let correctCount = 0;
  for (const q of quiz) {
    const selected = answers[q.id];
    if (typeof selected === 'number' && selected >= 0 && selected <= 3) {
      answeredCount += 1;
      if (selected === q.correctIndex) {
        correctCount += 1;
      }
    }
  }
  return {
    answeredCount,
    correctCount,
    totalCount: quiz.length,
  };
}
