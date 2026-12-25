import test from 'node:test';
import assert from 'node:assert/strict';
import type { GenerateContentResponse } from '@google/genai';
import { DEFAULT_AGENTS } from '../src/shared/agents.ts';
import {
  createDefaultDailyBriefingRoutine,
  parsePlainWordRoutine,
} from '../src/shared/automationUtils.ts';
import type { AutomationRoutine, WorkspaceState } from '../src/shared/types.ts';
import { LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE } from '../src/shared/jarvisLogic.ts';
import {
  createDailyQuotaTracker,
  createSearchGroundingCooldownController,
} from '../src/shared/quotaGuardUtils.ts';
import {
  AutomationConfirmationError,
  AutomationValidationError,
  executeAutomationRoutine,
} from './automationEngine.ts';
import type { GeminiClientLike } from './geminiClient.ts';

function makeWorkspace(): WorkspaceState {
  const now = '2026-12-15T02:00:00.000Z';
  return {
    memories: [],
    tasks: [
      {
        id: 'task-bill',
        title: 'Submit electricity meter photo',
        notes: '',
        priority: 'medium',
        status: 'pending',
        dueLabel: 'Today',
        kind: 'task',
        agentId: 'user',
        createdAt: now,
        updatedAt: now,
      },
    ],
    notes: [],
    pendingActions: [],
    agents: DEFAULT_AGENTS.map((a) => ({ ...a })),
    sessions: [
      {
        id: 'sess-1',
        title: 'Primary',
        activeAgentId: 'auto',
        messages: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
    activeSessionId: 'sess-1',
    voiceSettings: {
      ttsEnabled: false,
      ttsEngine: 'browser',
      voiceName: 'Puck',
      autoSendVoice: true,
      handsFreeMode: false,
      speechRate: 1.0,
    },
    securitySettings: {
      requireExternalApproval: true,
      requireMemoryApproval: false,
      allowWebGrounding: true,
    },
    agentRuns: [],
    routines: [createDefaultDailyBriefingRoutine(now)],
    automationRuns: [],
  };
}

function makeGroundedSearchResponse(
  text: string,
  sources: Array<{ title: string; uri: string }>
): GenerateContentResponse {
  return {
    text,
    functionCalls: [],
    candidates: [
      {
        content: {
          role: 'model',
          parts: [{ text }],
        },
        groundingMetadata: {
          groundingChunks: sources.map((s) => ({
            web: { title: s.title, uri: s.uri },
          })),
        },
      },
    ],
  } as unknown as GenerateContentResponse;
}

test('Automation Engine rejects non-whitelisted step kinds cleanly', async () => {
  const workspace = makeWorkspace();
  const unsafeRoutine: AutomationRoutine = {
    ...createDefaultDailyBriefingRoutine(),
    id: 'routine-unsafe',
    steps: [
      {
        id: 'bad-1',
        kind: 'delete_all_history' as unknown as 'summarize',
        label: 'Delete history',
      },
    ],
  };

  await assert.rejects(
    () =>
      executeAutomationRoutine({
        routine: unsafeRoutine,
        workspace,
        trigger: 'button',
        confirmedWrites: true,
      }),
    AutomationValidationError
  );
});

test('Automation Engine requires explicit confirmation before creating tasks or reminders', async () => {
  const workspace = makeWorkspace();
  const parsed = parsePlainWordRoutine({
    plainText: 'Evening check: create task Review monthly budget, summarize',
  });
  assert.ok(parsed.routine);
  const routine: AutomationRoutine = {
    id: 'routine-write',
    ...parsed.routine,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await assert.rejects(
    () =>
      executeAutomationRoutine({
        routine,
        workspace,
        trigger: 'button',
        confirmedWrites: false,
      }),
    AutomationConfirmationError
  );

  const nowIstMorning = new Date('2026-12-15T03:00:00.000Z'); // 08:30 IST
  const result = await executeAutomationRoutine({
    routine,
    workspace,
    trigger: 'button',
    confirmedWrites: true,
    now: nowIstMorning,
  });

  assert.equal(result.runLog.status, 'completed');
  assert.equal(result.createdTasks.length, 1);
  assert.equal(result.createdTasks[0].title, 'Review monthly budget');
  assert.match(result.runLog.summary, /Good morning/);
});

test('Automation Engine respects Private Mode by skipping task creation', async () => {
  const workspace = makeWorkspace();
  const parsed = parsePlainWordRoutine({
    plainText: 'Private check: create task Secret note, read tasks, summarize',
  });
  assert.ok(parsed.routine);
  const routine: AutomationRoutine = {
    id: 'routine-priv',
    ...parsed.routine,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const result = await executeAutomationRoutine({
    routine,
    workspace,
    trigger: 'button',
    confirmedWrites: false,
    privateMode: true,
  });

  assert.equal(result.createdTasks.length, 0);
  const taskStep = result.runLog.steps.find((s) => s.kind === 'create_task');
  assert.equal(taskStep?.status, 'skipped');
  assert.match(taskStep?.detail || '', /Private Mode/i);
});

const noopStream: GeminiClientLike['models']['generateContentStream'] = async () => {
  throw new Error('Streaming unused in routine web search');
};

test('Automation Engine Daily Briefing runs IST greeting, tasks, grounded web search, and speaks honestly', async () => {
  const workspace = makeWorkspace();
  const briefing = createDefaultDailyBriefingRoutine();
  const morningUtc = new Date('2026-12-15T02:45:00.000Z'); // 08:15 IST

  const mockClient: GeminiClientLike = {
    models: {
      generateContent: async () =>
        makeGroundedSearchResponse(
          '- Bengaluru weather: 24°C clear skies.\n- Top news: RBI holds steady policy stance.',
          [
            { title: 'IMD Weather', uri: 'https://mausam.imd.gov.in/' },
            { title: 'News Source', uri: 'https://example.com/news' },
          ]
        ),
      generateContentStream: noopStream,
    },
  };

  const result = await executeAutomationRoutine({
    routine: briefing,
    workspace,
    trigger: 'schedule',
    confirmedWrites: false,
    geminiClient: mockClient,
    geminiConfiguredOverride: true,
    now: morningUtc,
  });

  assert.equal(result.runLog.status, 'completed');
  assert.equal(result.sources.length, 2);
  assert.match(result.runLog.summary, /^Good morning!/);
  assert.match(result.runLog.summary, /Submit electricity meter photo/);
  assert.match(result.runLog.summary, /Bengaluru weather/);
  assert.ok(result.speakText);
  // Server honestly leaves speak step as skipped until browser reports playback completion
  const speakStep = result.runLog.steps.find((s) => s.kind === 'speak');
  assert.equal(speakStep?.status, 'skipped');
});

test('Automation Engine never fakes weather/news when web search quota or config fails', async () => {
  const workspace = makeWorkspace();
  const briefing = createDefaultDailyBriefingRoutine();
  const cooldown = createSearchGroundingCooldownController();
  let calls = 0;

  const quotaClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        calls += 1;
        throw new Error('429 RESOURCE_EXHAUSTED quota exceeded');
      },
      generateContentStream: noopStream,
    },
  };

  const t0 = 1_700_000_000_000;
  const result = await executeAutomationRoutine({
    routine: briefing,
    workspace,
    trigger: 'button',
    confirmedWrites: false,
    geminiClient: quotaClient,
    geminiConfiguredOverride: true,
    nowMs: t0,
    searchGroundingCooldown: cooldown,
  });

  assert.equal(calls, 1);
  assert.equal(result.runLog.status, 'partial');
  const searchStep = result.runLog.steps.find((s) => s.kind === 'search_web');
  assert.equal(searchStep?.status, 'failed');
  assert.equal(result.sources.length, 0);
  assert.match(result.runLog.summary, /Web search note:/i);
  assert.equal(result.runLog.summary.includes(LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE), true);

  // Follow-up run within 30 minutes skips Gemini search call completely
  const result2 = await executeAutomationRoutine({
    routine: briefing,
    workspace,
    trigger: 'button',
    confirmedWrites: false,
    geminiClient: quotaClient,
    geminiConfiguredOverride: true,
    nowMs: t0 + 5 * 60 * 1000,
    searchGroundingCooldown: cooldown,
  });
  assert.equal(calls, 1);
  assert.equal(result2.runLog.summary.includes(LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE), true);
});

test('Automation Engine honours AbortSignal (Stop button) mid-run cleanly', async () => {
  const workspace = makeWorkspace();
  const briefing = createDefaultDailyBriefingRoutine();
  const abortController = new AbortController();

  const slowClient: GeminiClientLike = {
    models: {
      generateContent: () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => abortController.abort(), 15);
          abortController.signal.addEventListener(
            'abort',
            () => reject(new Error('Aborted')),
            { once: true }
          );
        }),
      generateContentStream: noopStream,
    },
  };

  const result = await executeAutomationRoutine({
    routine: briefing,
    workspace,
    trigger: 'button',
    confirmedWrites: false,
    abortSignal: abortController.signal,
    geminiClient: slowClient,
    geminiConfiguredOverride: true,
    searchGroundingCooldown: createSearchGroundingCooldownController(),
  });

  assert.equal(result.runLog.status, 'stopped');
  assert.equal(result.runLog.steps[0].status, 'completed');
  assert.equal(result.runLog.steps[1].status, 'stopped');
  assert.equal(result.runLog.steps[2].status, 'stopped');
  assert.equal(result.runLog.steps[3].status, 'stopped');
});

test('Routine search_web uses gemini-3.5-flash-lite and records quota calls/429s when liteMode is ON', async () => {
  const ws = makeWorkspace();
  ws.securitySettings = {
    ...ws.securitySettings,
    liteMode: true,
  };
  const tracker = createDailyQuotaTracker();
  const cooldown = createSearchGroundingCooldownController();
  const seenModels: string[] = [];

  const mockClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        seenModels.push(String(params.model));
        return {
          text: 'Summary from lite model',
          candidates: [],
        } as unknown as GenerateContentResponse;
      },
      generateContentStream: noopStream,
    },
  };

  const routine = {
    id: 'routine-lite-test',
    title: 'Lite Briefing',
    description: 'Search with lite model',
    plainText: 'Search news',
    voiceTrigger: 'lite briefing',
    scheduleEnabled: false,
    scheduleTimeIst: '08:00',
    steps: [{ id: 's1', kind: 'search_web' as const, label: 'Search weather', params: { query: 'weather' } }],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await executeAutomationRoutine({
    routine,
    workspace: ws,
    trigger: 'button',
    confirmedWrites: true,
    geminiClient: mockClient,
    geminiConfiguredOverride: true,
    searchGroundingCooldown: cooldown,
    quotaTracker: tracker,
  });

  assert.deepEqual(seenModels, ['gemini-3.5-flash-lite']);
  const snap = tracker.getSnapshot();
  assert.equal(snap.totalCalls, 1);
  assert.equal(snap.callsByModel['gemini-3.5-flash-lite'], 1);
  assert.equal(snap.errors429Count, 0);
});
