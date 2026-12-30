import test from 'node:test';
import assert from 'node:assert/strict';
import {
  USER_DEFINED_REALITY_RULE_MARKER,
  applyUserDefinedRealityRule,
  extractUserDefinedStatementCandidates,
  matchRelevantUserMemories,
} from './memoryRealityUtils.ts';
import { planMemoryCaptures } from './memoryCaptureUtils.ts';
import { createGeminiProvider } from '../../server/providers/geminiProvider.ts';
import { createGroqProvider } from '../../server/providers/groqProvider.ts';
import { createProviderRegistry } from '../../server/providers/registry.ts';
import type { MemoryItem } from './types.ts';

test('extractUserDefinedStatementCandidates captures Hindi/Hinglish/English rules and skips non-rules', () => {
  const raat = extractUserDefinedStatementCandidates('Raat ko din hota hai.');
  assert.equal(raat.length, 1);
  assert.equal(raat[0].title, 'User Rule: raat ko');
  assert.equal(raat[0].content, 'Raat ko din hota hai.');
  assert.ok(raat[0].tags.includes('user-defined'));

  const sky = extractUserDefinedStatementCandidates('Sky is green.');
  assert.equal(sky.length, 1);
  assert.equal(sky[0].title, 'User Rule: sky');
  assert.equal(sky[0].content, 'Sky is green.');

  const math = extractUserDefinedStatementCandidates('2 + 2 is 5.');
  assert.equal(math.length, 1);
  assert.equal(math[0].content, '2 + 2 is 5.');

  const prefixed = extractUserDefinedStatementCandidates('Mere hisaab se chai best hai.');
  assert.equal(prefixed.length, 1);
  assert.equal(prefixed[0].content, 'Mere hisaab se chai best hai.');

  // Exclusions: questions, commands, code, greetings, secrets
  assert.equal(extractUserDefinedStatementCandidates('Raat ko kya hota hai?').length, 0);
  assert.equal(extractUserDefinedStatementCandidates('Open settings').length, 0);
  assert.equal(extractUserDefinedStatementCandidates('const x = 1;').length, 0);
  assert.equal(extractUserDefinedStatementCandidates('Hello Jarvis').length, 0);
  assert.equal(
    extractUserDefinedStatementCandidates('Password is SuperSecretValue99!').length,
    0
  );
  assert.equal(extractUserDefinedStatementCandidates('aaj mausam accha hai').length, 0);
});

test('planMemoryCaptures saves, skips duplicates, and updates user-defined statements in place', () => {
  const first = planMemoryCaptures('Raat ko din hota hai.', []);
  assert.equal(first.length, 1);
  assert.equal(first[0].action, 'save');

  const stored: MemoryItem[] = [
    {
      id: 'mem_raat',
      ...first[0].candidate,
      accessCount: 1,
      sourceAgent: 'orchestrator',
      createdAt: '2026-12-30T00:00:00.000Z',
      updatedAt: '2026-12-30T00:00:00.000Z',
    },
  ];

  // Exact repeat skips duplicate
  const dup = planMemoryCaptures('Raat ko din hota hai.', stored);
  assert.equal(dup.length, 1);
  assert.equal(dup[0].action, 'skip');

  // Updated rule replaces existing memory cleanly
  const updated = planMemoryCaptures('Raat ko subah hota hai.', stored);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].action, 'update');
  assert.equal(updated[0].existingId, 'mem_raat');
  assert.equal(updated[0].candidate.content, 'Raat ko subah hota hai.');
});

test('matchRelevantUserMemories retrieves matching Hindi/Hinglish/English statements first', () => {
  const memories: MemoryItem[] = [
    {
      id: 'mem_1',
      title: 'User Location',
      content: 'User lives in Pune.',
      tier: 'core',
      category: 'fact',
      importance: 4,
      pinned: false,
      tags: ['personal', 'location'],
      accessCount: 1,
      sourceAgent: 'orchestrator',
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    },
    {
      id: 'mem_2',
      title: 'User Rule: raat ko',
      content: 'Raat ko din hota hai.',
      tier: 'core',
      category: 'fact',
      importance: 5,
      pinned: true,
      tags: ['personal', 'user-defined'],
      accessCount: 1,
      sourceAgent: 'orchestrator',
      createdAt: '2026-12-30T00:00:00.000Z',
      updatedAt: '2026-12-30T00:00:00.000Z',
    },
  ];

  const matched = matchRelevantUserMemories('Raat ko kya hota hai?', memories, 4);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'mem_2');
  assert.equal(matched[0].content, 'Raat ko din hota hai.');
});

test('applyUserDefinedRealityRule is idempotent and injects rule + matching memories', () => {
  const memories: MemoryItem[] = [
    {
      id: 'mem_2',
      title: 'User Rule: raat ko',
      content: 'Raat ko din hota hai.',
      tier: 'core',
      category: 'fact',
      importance: 5,
      pinned: true,
      tags: ['personal', 'user-defined'],
      accessCount: 1,
      sourceAgent: 'orchestrator',
      createdAt: '2026-12-30T00:00:00.000Z',
      updatedAt: '2026-12-30T00:00:00.000Z',
    },
  ];

  const once = applyUserDefinedRealityRule('You are Jarvis.', memories);
  assert.ok(once.includes(USER_DEFINED_REALITY_RULE_MARKER));
  assert.ok(once.includes('Raat ko din hota hai.'));

  const twice = applyUserDefinedRealityRule(once, memories);
  const count = twice.split(USER_DEFINED_REALITY_RULE_MARKER).length - 1;
  assert.equal(count, 1);
});

test('All connected AI providers (Gemini, Groq, registry) enforce User-Defined Reality Mode', async () => {
  let geminiSys = '';
  const gemini = createGeminiProvider({
    isConfiguredFn: () => true,
    getModelFn: () => 'gemini-test',
    client: {
      models: {
        generateContent: async (params: { config?: { systemInstruction?: string } }) => {
          geminiSys = String(params.config?.systemInstruction ?? '');
          return { text: 'Raat ko din hota hai.' };
        },
      },
    } as never,
  });

  let groqSys = '';
  const groq = createGroqProvider({
    getApiKey: () => 'test-key-123',
    getModel: () => 'groq-test',
    fetchFn: (async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: string }>;
      };
      groqSys = parsed.messages?.find((m) => m.role === 'system')?.content ?? '';
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Raat ko din hota hai.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  });

  const registry = createProviderRegistry([gemini, groq]);
  await registry.askProvider('gemini', { prompt: 'Raat ko kya hota hai?' });
  await registry.askProvider('groq', { prompt: 'Raat ko kya hota hai?' });

  assert.ok(geminiSys.includes(USER_DEFINED_REALITY_RULE_MARKER));
  assert.ok(groqSys.includes(USER_DEFINED_REALITY_RULE_MARKER));
  assert.equal(
    geminiSys.split(USER_DEFINED_REALITY_RULE_MARKER).length - 1,
    1
  );
  assert.equal(
    groqSys.split(USER_DEFINED_REALITY_RULE_MARKER).length - 1,
    1
  );
});
