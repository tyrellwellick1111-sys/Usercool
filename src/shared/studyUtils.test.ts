import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STUDY_QUIZ_COUNT,
  buildStudyMemoryPayload,
  formatStudyPackAsMarkdown,
  normalizeGeneratedStudyPack,
  normalizeStudyFlashcards,
  normalizeStudyQuizQuestions,
  scoreStudyQuizAttempt,
} from './studyUtils.ts';

function makeRawQuiz(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    question: `Quiz question ${idx + 1}: what is key concept #${idx + 1}?`,
    options: [
      `Correct answer ${idx + 1}`,
      `Distractor A ${idx + 1}`,
      `Distractor B ${idx + 1}`,
      `Distractor C ${idx + 1}`,
    ],
    correctIndex: idx % 4,
    explanation: `Because option ${(idx % 4) + 1} matches concept #${idx + 1}.`,
  }));
}

function makeRawFlashcards(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    front: `Term ${idx + 1}`,
    back: `Definition for term ${idx + 1}`,
  }));
}

test('studyUtils enforces strictly 10 unique 4-option quiz questions without faking missing items', () => {
  const duplicateInput = [
    ...makeRawQuiz(9),
    makeRawQuiz(1)[0], // duplicate question -> ignored
    {
      question: 'Malformed question with 2 options',
      options: ['Only A', 'Only B'],
      correctIndex: 0,
      explanation: 'Invalid',
    },
  ];
  const parsedPartial = normalizeStudyQuizQuestions(duplicateInput);
  assert.equal(parsedPartial.length, 9);

  const rejected = normalizeGeneratedStudyPack({
    raw: {
      title: 'Thermodynamics',
      summary: 'Thermodynamics studies heat, work, temperature, and energy transfer across physical systems.',
      keyPoints: ['First law conserves energy', 'Entropy rises in isolated systems'],
      quiz: duplicateInput,
      flashcards: makeRawFlashcards(6),
    },
    fallbackTitle: 'Thermodynamics',
    sourceLabel: 'Thermodynamics',
    topic: 'Thermodynamics',
    modelUsed: 'gemini-4-hydrogen',
  });
  assert.equal(rejected.ok, false);
  if (!rejected.ok) {
    assert.match(rejected.error, /Expected 10 valid quiz questions, got 9/);
  }
});

test('studyUtils normalizes full 10-question study pack, formats markdown, builds memory payload, and scores quiz attempts', () => {
  const result = normalizeGeneratedStudyPack({
    raw: {
      title: 'Photosynthesis Essentials',
      summary:
        'Photosynthesis converts light energy into chemical energy inside chloroplasts. Light-dependent reactions produce ATP and NADPH while the Calvin cycle fixes carbon dioxide into glucose.',
      keyPoints: [
        'Chlorophyll absorbs blue and red wavelengths',
        'Light reactions split water and release oxygen',
        'Calvin cycle operates in the stroma',
      ],
      quiz: makeRawQuiz(12), // trims strictly to 10
      flashcards: makeRawFlashcards(6),
    },
    fallbackTitle: 'Biology Notes',
    sourceLabel: 'biology-ch4.pdf',
    topic: 'Photosynthesis',
    modelUsed: 'gemini-4-hydrogen',
    id: 'study-test-1',
    generatedAt: '2026-12-16T09:00:00.000Z',
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.studyPack.quiz.length, STUDY_QUIZ_COUNT);
  assert.equal(result.studyPack.flashcards.length, 6);
  assert.equal(result.studyPack.sourceLabel, 'biology-ch4.pdf');

  const md = formatStudyPackAsMarkdown(result.studyPack);
  assert.match(md, /# Study Pack: Photosynthesis Essentials/);
  assert.match(md, /## Quiz \(10 Questions\)/);
  assert.match(md, /## Flashcards \(6\)/);

  const memPayload = buildStudyMemoryPayload(result.studyPack);
  assert.equal(memPayload.title, 'Study: Photosynthesis Essentials');
  assert.equal(memPayload.category, 'fact');
  assert.deepEqual(memPayload.tags, ['study', 'flashcards']);

  const answers: Record<string, number> = {};
  result.studyPack.quiz.forEach((q, idx) => {
    answers[q.id] = idx < 7 ? q.correctIndex : (q.correctIndex + 1) % 4;
  });
  const score = scoreStudyQuizAttempt(result.studyPack.quiz, answers);
  assert.deepEqual(score, {
    answeredCount: 10,
    correctCount: 7,
    totalCount: 10,
  });

  // Deduplicates flashcards
  const dedupCards = normalizeStudyFlashcards([
    { front: 'ATP', back: 'Energy currency' },
    { front: 'atp', back: 'Duplicate front' },
  ]);
  assert.equal(dedupCards.length, 1);
});
