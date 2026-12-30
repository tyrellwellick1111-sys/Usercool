import test from 'node:test';
import assert from 'node:assert/strict';
import type { MemoryItem } from './types.ts';
import {
  extractEnhancedMemoryCandidates,
  normalizeNaturalTyposPreservingLiterals,
  planMemoryCaptures,
} from './memoryCaptureUtils.ts';

function makeMem(overrides: Partial<MemoryItem>): MemoryItem {
  return {
    id: overrides.id ?? 'mem-1',
    title: overrides.title ?? 'User Name',
    content: overrides.content ?? "User's name is Amit. Greet them naturally by this name.",
    tier: overrides.tier ?? 'core',
    category: overrides.category ?? 'preference',
    importance: overrides.importance ?? 5,
    pinned: overrides.pinned ?? true,
    tags: overrides.tags ?? ['personal', 'name'],
    accessCount: 1,
    sourceAgent: 'orchestrator',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

test('normalizeNaturalTyposPreservingLiterals fixes prose typos without touching code, paths, URLs, or passwords', () => {
  const input =
    'set a remnder for bckup and open setings, keep `remnder` and /src/bckup/setings.ts and https://example.com/memry and GEMINI_API_KEY and password is remnder_bckup';
  const out = normalizeNaturalTyposPreservingLiterals(input);

  assert.equal(out.includes('set a reminder for backup and open settings'), true);
  assert.equal(out.includes('`remnder`'), true);
  assert.equal(out.includes('/src/bckup/setings.ts'), true);
  assert.equal(out.includes('https://example.com/memry'), true);
  assert.equal(out.includes('GEMINI_API_KEY'), true);
  assert.equal(out.includes('password is remnder_bckup'), true);

  const fenced = 'please sumry this\n```js\nconst remnder = "memry";\n```';
  const fencedOut = normalizeNaturalTyposPreservingLiterals(fenced);
  assert.equal(fencedOut.startsWith('please summary this'), true);
  assert.equal(fencedOut.includes('const remnder = "memry";'), true);
});

test('planMemoryCaptures saves confident Hindi/Hinglish/English facts, updates corrections, and skips duplicates', () => {
  const existing = [
    makeMem({
      id: 'mem-name',
      title: 'User Name',
      content: "User's name is Amit. Greet them naturally by this name.",
    }),
  ];

  // Duplicate
  const dupPlan = planMemoryCaptures('mera naam Amit hai', existing);
  assert.equal(dupPlan.length, 1);
  assert.equal(dupPlan[0].action, 'skip');
  assert.equal(dupPlan[0].reason, 'duplicate');

  // Correction updates existing memory instead of duplicating
  const corrPlan = planMemoryCaptures('actually my name is Rahul', existing);
  assert.equal(corrPlan.length, 1);
  assert.equal(corrPlan[0].action, 'update');
  assert.equal(corrPlan[0].existingId, 'mem-name');

  // Natural Hinglish location capture
  const locPlan = planMemoryCaptures('main Pune mein rehta hoon', existing);
  assert.equal(locPlan.length, 1);
  assert.equal(locPlan[0].action, 'save');
  assert.equal(locPlan[0].candidate.title, 'User Location');
  assert.equal(locPlan[0].candidate.content.includes('Pune'), true);
});

test('planMemoryCaptures asks before saving unsure or soft-sensitive facts and blocks hard secrets', () => {
  const unsurePlan = planMemoryCaptures('shayad mujhe chai pasand hai', []);
  assert.equal(unsurePlan.length >= 1, true);
  assert.equal(unsurePlan[0].action, 'confirm');
  assert.equal(unsurePlan[0].reason, 'unsure');

  const sensitivePlan = planMemoryCaptures(
    'yaad rakhna meri allergy dust se hai',
    []
  );
  assert.equal(sensitivePlan.length, 1);
  assert.equal(sensitivePlan[0].action, 'confirm');
  assert.equal(sensitivePlan[0].reason, 'sensitive');

  const secretPlan = planMemoryCaptures('remember my password is MySecretValue99!', []);
  assert.deepEqual(secretPlan, []);

  const explicit = extractEnhancedMemoryCandidates('yaad rakhna ki mujhe concise answers chahiye');
  assert.equal(explicit.length, 1);
  assert.equal(explicit[0].content.includes('concise answers'), true);
});
