import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_AGENTS } from './agents.ts';
import {
  buildRealTurnWhyTrace,
  classifyAgentIntent,
  isSimpleChatPrompt,
} from './jarvisLogic.ts';

test('classifyAgentIntent accurately picks all 6 categories without substring misfires', () => {
  // Chat (simple chat + tricky words that contain substrings like "api" in capital, "rust" in trust, "plan" in explanation)
  const chat1 = classifyAgentIntent('What is the capital of France?', 'auto', DEFAULT_AGENTS);
  assert.equal(chat1.category, 'Chat');
  assert.equal(chat1.agentId, 'orchestrator');

  const chat2 = classifyAgentIntent('Why can I trust HTTPS certificates?', 'auto', DEFAULT_AGENTS);
  assert.equal(chat2.category, 'Chat');
  assert.equal(chat2.agentId, 'orchestrator');

  const chat3 = classifyAgentIntent('Give me a clear explanation of gravity', 'auto', DEFAULT_AGENTS);
  assert.equal(chat3.category, 'Chat');
  assert.equal(chat3.agentId, 'orchestrator');

  // Research
  const research = classifyAgentIntent(
    'Search the latest weather and news in Pune',
    'auto',
    DEFAULT_AGENTS
  );
  assert.equal(research.category, 'Research');
  assert.equal(research.agentId, 'research');

  // Coding
  const coding = classifyAgentIntent(
    'Fix this TypeScript function syntax error: const x = () => {',
    'auto',
    DEFAULT_AGENTS
  );
  assert.equal(coding.category, 'Coding');
  assert.equal(coding.agentId, 'architect');

  // Task
  const task = classifyAgentIntent(
    'Create a focus sprint schedule and task checklist',
    'auto',
    DEFAULT_AGENTS
  );
  assert.equal(task.category, 'Task');
  assert.equal(task.agentId, 'planner');

  // Memory
  const memory = classifyAgentIntent(
    'Remember my preference for short audio replies',
    'auto',
    DEFAULT_AGENTS
  );
  assert.equal(memory.category, 'Memory');
  assert.equal(memory.agentId, 'curator');

  // Automation
  const automation = classifyAgentIntent(
    'Run my good morning routine and daily briefing',
    'auto',
    DEFAULT_AGENTS
  );
  assert.equal(automation.category, 'Automation');
  assert.equal(automation.agentId, 'planner');
});

test('simple chat prompts stay eligible for fast single-call path', () => {
  assert.equal(
    isSimpleChatPrompt({ prompt: 'Hello Jarvis, how are you?' }),
    true
  );
  assert.equal(
    isSimpleChatPrompt({ prompt: 'Run my daily briefing routine' }),
    false
  );
});

test('buildRealTurnWhyTrace records only honest executed steps and metrics', () => {
  const trace = buildRealTurnWhyTrace({
    routingCategory: 'Research',
    agentId: 'research',
    agentName: 'Research Analyst',
    routingReason: 'Detected live web lookup or research intent',
    matchedSignals: ['latest', 'news'],
    fastPath: false,
    modelUsed: 'gemini-4-hydrogen',
    recalledMemories: [{ title: 'User Location' }],
    memoryCacheHit: true,
    memoryLookupMs: 2,
    libraryQueried: true,
    libraryHits: [{ documentTitle: 'notes.md', sectionTitle: 'Overview' }],
    planSteps: [{ step: 'Search recent articles', agentId: 'research' }],
    toolsUsed: [
      {
        name: 'google_search',
        summary: 'Ran 1 web search',
        status: 'verified',
        agentId: 'research',
      },
    ],
    geminiCallCount: 1,
    durationMs: 420,
    fallbackUsed: true,
    fallbackReason: 'Quota exceeded on primary model, switched to gemini-3.5-flash-lite',
  });

  assert.equal(trace.routingCategory, 'Research');
  assert.equal(trace.geminiCallCount, 1);
  assert.equal(trace.recalledMemoryCount, 1);
  assert.deepEqual(
    trace.steps.map((s) => s.stage),
    ['route', 'memory', 'library', 'plan', 'model', 'fallback', 'tool']
  );
  assert.match(trace.steps[0].detail, /signals: latest, news/);
  assert.match(trace.steps[1].detail, /User Location/);
  assert.match(trace.steps[2].detail, /notes\.md/);
});
