import test from 'node:test';
import assert from 'node:assert/strict';
import type { GenerateContentResponse } from '@google/genai';
import { DEFAULT_AGENTS } from '../src/shared/agents.ts';
import type { WorkspaceState } from '../src/shared/types.ts';
import { consolidateSessionMemories, runAgentTurn } from './agentEngine.ts';
import type { GeminiClientLike } from './geminiClient.ts';
import {
  LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE,
  SEARCH_GROUNDING_FALLBACK_NOTICE,
} from '../src/shared/jarvisLogic.ts';
import {
  createDailyQuotaTracker,
  createSearchGroundingCooldownController,
} from '../src/shared/quotaGuardUtils.ts';

function makeWorkspace(overrides?: Partial<WorkspaceState>): WorkspaceState {
  const now = '2026-12-10T08:00:00.000Z';
  return {
    memories: [
      {
        id: 'mem-tablet',
        title: 'Galaxy Tab S9 Profile',
        content: '11-inch AMOLED tablet running Samsung DeX',
        tier: 'core',
        category: 'device',
        tags: ['tablet', 'samsung'],
        importance: 5,
        pinned: true,
        accessCount: 1,
        sourceAgent: 'curator',
        createdAt: now,
        updatedAt: now,
      },
    ],
    tasks: [
      {
        id: 'task-existing',
        title: 'Audit tablet battery profile',
        notes: 'Check overnight charging limit',
        priority: 'medium',
        status: 'pending',
        dueLabel: 'Today',
        agentId: 'planner',
        createdAt: now,
        updatedAt: now,
      },
    ],
    notes: [],
    pendingActions: [],
    agents: DEFAULT_AGENTS.map((a) => ({ ...a })),
    sessions: [
      {
        id: 'sess-main',
        title: 'Primary Session',
        activeAgentId: 'auto',
        messages: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
    activeSessionId: 'sess-main',
    voiceSettings: {
      ttsEnabled: false,
      ttsEngine: 'gemini',
      voiceName: 'Charon',
      autoSendVoice: false,
      handsFreeMode: false,
      speechRate: 1.0,
    },
    securitySettings: {
      requireExternalApproval: true,
      requireMemoryApproval: false,
      allowWebGrounding: true,
    },
    agentRuns: [],
    ...overrides,
  };
}

function makeFunctionResponse(
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>,
  text = ''
): GenerateContentResponse {
  return {
    text,
    functionCalls: calls,
    candidates: [
      {
        content: {
          role: 'model',
          parts: calls.map((call) => ({
            functionCall: {
              id: call.id,
              name: call.name,
              args: call.args,
            },
          })),
        },
      },
    ],
  } as unknown as GenerateContentResponse;
}

function makeTextResponse(text: string): GenerateContentResponse {
  return {
    text,
    functionCalls: [],
    candidates: [
      {
        content: {
          role: 'model',
          parts: [{ text }],
        },
      },
    ],
  } as unknown as GenerateContentResponse;
}

test('Phase 2 Integration: multi-agent orchestration delegates, verifies tools, guards duplicates, and persists artifacts', async () => {
  const workspace = makeWorkspace();
  const orchestrator = workspace.agents.find((a) => a.id === 'orchestrator')!;
  let callIndex = 0;

  const mockClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        callIndex += 1;
        const model = String(params.model);

        // Call 1: Jarvis Core delegates to research specialist
        if (callIndex === 1) {
          assert.equal(model, 'gemini-4-hydrogen');
          return makeFunctionResponse([
            {
              id: 'fc-1',
              name: 'delegate_to_agent',
              args: {
                agentId: 'research',
                subtask: 'Recall tablet memory specs before computing metrics.',
              },
            },
          ]);
        }

        // Call 2: Subagent (Research Analyst) recalls memory
        if (callIndex === 2) {
          return makeFunctionResponse([
            {
              id: 'fc-sub-1',
              name: 'recall_memories',
              args: { query: 'Galaxy Tab S9' },
            },
          ]);
        }

        // Call 3: Subagent returns concise verified finding
        if (callIndex === 3) {
          return makeTextResponse(
            'Confirmed Galaxy Tab S9 11-inch AMOLED Samsung DeX profile from vault (mem-tablet).'
          );
        }

        // Call 4: Parent Jarvis Core runs verified tools + duplicate guard test
        if (callIndex === 4) {
          return makeFunctionResponse([
            {
              id: 'fc-2',
              name: 'calculate_math',
              args: { expression: '240 * 0.75' },
            },
            {
              id: 'fc-2-dup',
              name: 'calculate_math',
              args: { expression: '240 * 0.75' },
            },
            {
              id: 'fc-3',
              name: 'save_memory',
              args: {
                title: 'DeX Render Budget',
                content: 'Target 180 ms budget based on verified calculation.',
                tier: 'core',
                category: 'project',
                importance: 4,
                pinned: true,
                tags: ['dex', 'budget'],
              },
            },
            {
              id: 'fc-4',
              name: 'create_task',
              args: {
                title: 'Validate DeX 180ms frame budget',
                priority: 'high',
                dueLabel: 'Tomorrow',
              },
            },
            {
              id: 'fc-5',
              name: 'create_note',
              args: {
                title: 'Budget Calculation Brief',
                content: '240 * 0.75 = 180 verified via calculator tool.',
                tags: ['budget'],
              },
            },
          ]);
        }

        // Call 5: Final parent synthesis
        return makeTextResponse(
          'Delegated research verification to Research Analyst, verified 240 * 0.75 = 180, and stored the memory, task, and note.'
        );
      },
      generateContentStream: async () => {
        throw new Error('Unexpected stream call in non-streaming integration test');
      },
    },
  };

  const result = await runAgentTurn({
    agent: orchestrator,
    prompt:
      'Coordinate research to recall my tablet specs, calculate 240 * 0.75, and save a memory, task, and note.',
    history: [],
    workspace,
    geminiClient: mockClient,
    retryDelayMs: 0,
  });

  assert.deepEqual(result.delegatedAgents, ['research']);
  assert.equal(result.modelUsed, 'gemini-4-hydrogen');
  assert.equal(result.addedMemories.length, 1);
  assert.equal(result.addedMemories[0].title, 'DeX Render Budget');
  assert.equal(result.addedTasks.length, 1);
  assert.equal(result.addedNotes.length, 1);
  assert.equal(result.recalledMemoryIds.includes('mem-tablet'), true);

  const mathExec = result.toolsUsed.find(
    (t) => t.name === 'calculate_math' && t.status === 'verified'
  );
  const dupMathExec = result.toolsUsed.find(
    (t) => t.name === 'calculate_math' && t.status === 'skipped'
  );
  const delegateExec = result.toolsUsed.find((t) => t.name === 'delegate_to_agent');
  const subRecallExec = result.toolsUsed.find(
    (t) => t.name === 'recall_memories' && t.agentId === 'research'
  );

  assert.equal(mathExec?.verified, true);
  assert.equal(dupMathExec?.status, 'skipped');
  assert.equal(delegateExec?.verified, true);
  assert.equal(subRecallExec?.verified, true);
});

test('Phase 2 Integration: reliable free-tier model fallback handles 429 quota exhaustion in turn and consolidation', async () => {
  const workspace = makeWorkspace();
  const researchAgent = workspace.agents.find((a) => a.id === 'research')!;
  const modelsSeen: string[] = [];

  const fallbackStreamClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const model = String(params.model);
        modelsSeen.push(model);
        if (model === 'gemini-4-hydrogen') {
          throw new Error(
            JSON.stringify({
              error: {
                code: 429,
                status: 'RESOURCE_EXHAUSTED',
                message: 'Quota exceeded for gemini-4-hydrogen.',
              },
            })
          );
        }
        return makeTextResponse(
          JSON.stringify([
            {
              title: 'Preferred Sprint Cadence',
              content: 'User runs 45-minute deep work blocks on Galaxy Tab S9.',
              tier: 'procedural',
              category: 'workflow',
              importance: 4,
              tags: ['sprint', 'tablet'],
            },
          ])
        );
      },
      generateContentStream: async (params) => {
        const model = String(params.model);
        modelsSeen.push(model);
        if (model === 'gemini-4-hydrogen') {
          throw new Error(
            JSON.stringify({
              error: {
                code: 429,
                status: 'RESOURCE_EXHAUSTED',
                message: 'Free-tier model quota reached for gemini-4-hydrogen.',
              },
            })
          );
        }
        async function* gen() {
          yield makeTextResponse('Fallback response succeeded on Gemini 3.5 Flash-Lite.');
        }
        return gen();
      },
    },
  };

  let streamed = '';
  const turn = await runAgentTurn({
    agent: researchAgent,
    prompt: 'Summarize free-tier resilience.',
    history: [],
    workspace,
    researchMode: 'deep',
    onDelta: (d) => {
      streamed += d;
    },
    geminiClient: fallbackStreamClient,
    retryDelayMs: 0,
  });

  assert.equal(turn.modelUsed, 'gemini-3.5-flash-lite');
  assert.equal(streamed.includes('Fallback response succeeded'), true);
  const fallbackTool = turn.toolsUsed.find((t) => t.name === 'model_quota_fallback');
  assert.equal(fallbackTool?.verified, true);
  assert.equal(modelsSeen.includes('gemini-4-hydrogen'), true);
  assert.equal(modelsSeen.includes('gemini-3.5-flash-lite'), true);

  // Also test consolidateSessionMemories fallback from gemini-4-hydrogen -> gemini-3.5-flash-lite
  const consolidated = await consolidateSessionMemories(
    {
      id: 'sess-consolidate',
      title: 'Sprint Planning',
      activeAgentId: 'auto',
      messages: [
        {
          id: 'u1',
          role: 'user',
          content: 'I run 45-minute deep work sprints on my Galaxy Tab S9.',
          agentId: 'orchestrator',
          agentName: 'You',
          createdAt: '2026-12-10T08:00:00Z',
        },
        {
          id: 'a1',
          role: 'assistant',
          content: 'Noted your 45-minute deep work sprint workflow.',
          agentId: 'curator',
          agentName: 'Memory Curator',
          createdAt: '2026-12-10T08:00:02Z',
        },
      ],
      createdAt: '2026-12-10T08:00:00Z',
      updatedAt: '2026-12-10T08:00:02Z',
    },
    workspace,
    fallbackStreamClient
  );

  assert.equal(consolidated.length, 1);
  assert.equal(consolidated[0].title, 'Preferred Sprint Cadence');
});

test('Phase 2 Integration: update_memory updates existing vault record and approval guard queues writes', async () => {
  const workspace = makeWorkspace();
  const curator = workspace.agents.find((a) => a.id === 'curator')!;
  let round = 0;

  const updateClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        round += 1;
        if (round === 1) {
          return makeFunctionResponse([
            {
              id: 'fc-upd-1',
              name: 'update_memory',
              args: {
                identifier: 'mem-tablet',
                content: '11-inch AMOLED tablet running Samsung DeX with S Pen shortcuts enabled',
                importance: 5,
              },
            },
            {
              id: 'fc-upd-task',
              name: 'update_task',
              args: {
                identifier: 'task-existing',
                status: 'in_progress',
                priority: 'high',
              },
            },
          ]);
        }
        return makeTextResponse('Updated Galaxy Tab S9 memory and promoted task.');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const updateTurn = await runAgentTurn({
    agent: curator,
    prompt: 'Update my Tab S9 profile memory to mention S Pen shortcuts and raise battery audit priority.',
    history: [],
    workspace,
    geminiClient: updateClient,
    retryDelayMs: 0,
  });

  assert.equal(updateTurn.updatedMemories.length, 1);
  assert.equal(updateTurn.updatedMemories[0].content.includes('S Pen shortcuts'), true);
  assert.equal(updateTurn.updatedTasks.length, 1);
  assert.equal(updateTurn.updatedTasks[0].status, 'in_progress');
  assert.equal(updateTurn.updatedTasks[0].priority, 'high');
  assert.equal(
    updateTurn.toolsUsed.every((t) => t.status === 'verified' && t.verified === true),
    true
  );

  // Now verify requireMemoryApproval: true queues memory mutations cleanly instead of writing directly
  const guardedWorkspace = makeWorkspace({
    securitySettings: {
      requireExternalApproval: true,
      requireMemoryApproval: true,
      allowWebGrounding: true,
    },
  });
  let guardRound = 0;
  const guardClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        guardRound += 1;
        if (guardRound === 1) {
          return makeFunctionResponse([
            {
              id: 'fc-g-1',
              name: 'save_memory',
              args: {
                title: 'Guarded Preference',
                content: 'Send morning summaries at 7 AM.',
              },
            },
          ]);
        }
        return makeTextResponse('Queued the memory preference for your approval.');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const guardTurn = await runAgentTurn({
    agent: curator,
    prompt: 'Remember that I want morning summaries at 7 AM.',
    history: [],
    workspace: guardedWorkspace,
    geminiClient: guardClient,
    retryDelayMs: 0,
  });

  assert.equal(guardTurn.addedMemories.length, 0);
  assert.equal(guardTurn.queuedActions.length, 1);
  assert.equal(guardTurn.queuedActions[0].actionType, 'save_preference');
  assert.equal(guardTurn.toolsUsed[0].status, 'queued');
  assert.equal(guardTurn.toolsUsed[0].verified, true);
});

test('Voice style integration: Friendly is default (close-friend prompt), Professional is formal, Default is neutral, Tyler uses Tyler directive, and personal facts save safely', async () => {
  const friendlyDefaultWorkspace = makeWorkspace();
  const professionalWorkspace = makeWorkspace({
    voiceSettings: {
      ...makeWorkspace().voiceSettings,
      voiceStyle: 'professional',
    },
  });
  const explicitDefaultWorkspace = makeWorkspace({
    voiceSettings: {
      ...makeWorkspace().voiceSettings,
      voiceStyle: 'default',
    },
  });
  const tylerWorkspace = makeWorkspace({
    voiceSettings: {
      ...makeWorkspace().voiceSettings,
      voiceStyle: 'tyler',
      speechPitch: 0.7,
      speechRate: 0.9,
      voiceName: 'Fenrir',
    },
  });
  const orchestrator = friendlyDefaultWorkspace.agents.find((a) => a.id === 'orchestrator')!;
  const capturedInstructions: string[] = [];

  const captureClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const cfg = params.config as { systemInstruction?: string } | undefined;
        capturedInstructions.push(String(cfg?.systemInstruction ?? ''));
        return makeTextResponse('Done.');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  // 1. Friendly is the default when voiceStyle is omitted -> saves personal fact in 1 fast call
  const friendlyTurn = await runAgentTurn({
    agent: orchestrator,
    prompt: 'Hi, my name is Haseen and I love masala chai.',
    history: [],
    workspace: friendlyDefaultWorkspace,
    geminiClient: captureClient,
    retryDelayMs: 0,
  });

  assert.equal(friendlyTurn.fastPath, true);
  assert.equal(friendlyTurn.addedMemories.some((m) => m.title === 'User Name'), true);
  assert.equal(
    friendlyTurn.addedMemories.some((m) => m.title.includes('masala chai')),
    true
  );

  // 2. Private Mode must NOT save personal facts even when shared casually
  const privateTurn = await runAgentTurn({
    agent: orchestrator,
    prompt: 'My name is SecretUser and my goal is hidden.',
    history: [],
    workspace: friendlyDefaultWorkspace,
    geminiClient: captureClient,
    retryDelayMs: 0,
    privateMode: true,
  });
  assert.equal(privateTurn.addedMemories.length, 0);

  // 3. Explicit Default preset omits Friendly, Professional, and Tyler directives
  await runAgentTurn({
    agent: orchestrator,
    prompt: 'Status report.',
    history: [],
    workspace: explicitDefaultWorkspace,
    geminiClient: captureClient,
    retryDelayMs: 0,
  });

  // 4. Tyler preset injects Tyler directive
  await runAgentTurn({
    agent: orchestrator,
    prompt: 'Status report in Hindi.',
    history: [],
    workspace: tylerWorkspace,
    geminiClient: captureClient,
    retryDelayMs: 0,
  });

  // 5. Professional preset injects formal Professional directive in a single call
  await runAgentTurn({
    agent: orchestrator,
    prompt: 'Write a status update.',
    history: [],
    workspace: professionalWorkspace,
    geminiClient: captureClient,
    retryDelayMs: 0,
  });

  assert.equal(capturedInstructions.length, 5);
  assert.equal(capturedInstructions[0].includes('Friendly Preset'), true);
  assert.equal(capturedInstructions[0].includes('bhai'), true);
  assert.equal(capturedInstructions[0].includes('Code, documents, PDFs'), true);
  assert.equal(capturedInstructions[0].includes('User Name'), true);
  assert.equal(capturedInstructions[2].includes('Friendly Preset'), false);
  assert.equal(capturedInstructions[2].includes('Professional Preset'), false);
  assert.equal(capturedInstructions[2].includes('Tyler Preset'), false);
  assert.equal(capturedInstructions[3].includes('Tyler Preset'), true);
  assert.equal(capturedInstructions[3].includes('100% original wording'), true);
  assert.equal(capturedInstructions[3].includes('Devanagari'), true);
  assert.equal(capturedInstructions[4].includes('Professional Preset'), true);
  assert.equal(capturedInstructions[4].includes('no slang'), true);
});

test('Speed integration: simple chat uses 1-call fast path on Flash-Lite with MINIMAL thinking and caches repeated memory lookups', async () => {
  const workspace = makeWorkspace();
  const orchestrator = workspace.agents.find((a) => a.id === 'orchestrator')!;
  const capturedCalls: Array<{ model: string; hasTools: boolean; thinkingLevel: unknown }> = [];

  const fastClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const cfg = params.config as { tools?: unknown[]; thinkingConfig?: { thinkingLevel?: unknown } } | undefined;
        capturedCalls.push({
          model: String(params.model),
          hasTools: Array.isArray(cfg?.tools) && cfg.tools.length > 0,
          thinkingLevel: cfg?.thinkingConfig?.thinkingLevel,
        });
        return makeTextResponse('Hello! Ready when you are.');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const turn1 = await runAgentTurn({
    agent: orchestrator,
    prompt: 'Hi Jarvis!',
    history: [],
    workspace,
    geminiClient: fastClient,
    retryDelayMs: 0,
  });

  assert.equal(turn1.fastPath, true);
  assert.equal(turn1.modelUsed, 'gemini-3.5-flash-lite');
  assert.equal(turn1.planSteps.length, 0);
  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].hasTools, false);
  assert.equal(turn1.timing?.geminiCalls.length, 1);
  assert.equal(turn1.timing?.planningMs, 0);

  // Repeat identical query on unchanged workspace -> memory lookup cache should hit
  const turn2 = await runAgentTurn({
    agent: orchestrator,
    prompt: 'Hi Jarvis!',
    history: [],
    workspace,
    geminiClient: fastClient,
    retryDelayMs: 0,
  });
  assert.equal(turn2.timing?.memoryCacheHit, true);
});

test('Reliability integration: slow Gemini call hits timeout and performs at most 1 quick fallback', async () => {
  const workspace = makeWorkspace();
  const architect = workspace.agents.find((a) => a.id === 'architect')!;
  const modelsTried: string[] = [];

  const slowThenFastClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        modelsTried.push(String(params.model));
        if (modelsTried.length === 1) {
          // Hang longer than timeoutMs
          await new Promise((resolve) => setTimeout(resolve, 120));
          return makeTextResponse('Too late');
        }
        return makeTextResponse('Recovered quickly on fallback model.');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const result = await runAgentTurn({
    agent: architect,
    prompt: 'Design an offline-first sync architecture',
    history: [],
    workspace,
    geminiClient: slowThenFastClient,
    retryDelayMs: 0,
    timeoutMs: 30,
  });

  assert.deepEqual(modelsTried, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
  assert.equal(result.modelUsed, 'gemini-3.5-flash-lite');
  assert.equal(result.toolsUsed.some((t) => t.name === 'model_quota_fallback'), true);
  assert.equal(result.replyText.includes('Recovered quickly'), true);
});

test('Privacy integration: Private Mode strips write tools and sensitive memory saves queue a warning instead of writing directly', async () => {
  const workspace = makeWorkspace();
  const curator = workspace.agents.find((a) => a.id === 'curator')!;
  let capturedToolNames: string[] = [];

  const inspectToolsClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const cfg = params.config as { tools?: Array<{ functionDeclarations?: Array<{ name?: string }> }> } | undefined;
        const decls = cfg?.tools?.[0]?.functionDeclarations ?? [];
        capturedToolNames = decls.map((d) => String(d.name ?? ''));
        return makeTextResponse('Private response only.');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  await runAgentTurn({
    agent: curator,
    prompt: 'Remember my note and create a task about this',
    history: [],
    workspace,
    geminiClient: inspectToolsClient,
    retryDelayMs: 0,
    privateMode: true,
  });

  assert.equal(capturedToolNames.includes('save_memory'), false);
  assert.equal(capturedToolNames.includes('create_task'), false);
  assert.equal(capturedToolNames.includes('delete_task'), false);
  assert.equal(capturedToolNames.includes('recall_memories'), true);

  // Sensitive data in save_memory must NOT save directly; it must queue a warning PendingAction
  let round = 0;
  const sensitiveClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        round += 1;
        if (round === 1) {
          return makeFunctionResponse([
            {
              id: 'fc-sens-1',
              name: 'save_memory',
              args: {
                title: 'Tax ID',
                content: 'My PAN number is ABCDE1234F and OTP is 492811',
              },
            },
          ]);
        }
        return makeTextResponse('Warning queued before saving sensitive data.');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const sensTurn = await runAgentTurn({
    agent: curator,
    prompt: 'Save my PAN ABCDE1234F to memory',
    history: [],
    workspace,
    geminiClient: sensitiveClient,
    retryDelayMs: 0,
  });

  assert.equal(sensTurn.addedMemories.length, 0);
  assert.equal(sensTurn.queuedActions.length, 1);
  assert.equal(
    sensTurn.queuedActions[0].title.toLowerCase().includes('sensitive data warning'),
    true
  );
});

test('Tasks & Reminders Integration: nuanced reminder command uses max 1 Gemini call, supports snooze and repeat rollover, and blocks sensitive tasks', async () => {
  const workspace = makeWorkspace();
  const planner = workspace.agents.find((a) => a.id === 'planner')!;
  let callCount = 0;

  const oneRoundClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        callCount += 1;
        if (callCount === 1) {
          return makeFunctionResponse([
            {
              id: 'fc-rem-1',
              name: 'create_task',
              args: {
                title: 'Call dentist clinic',
                kind: 'reminder',
                remindAt: '2026-12-14T17:00:00+05:30',
                repeat: 'daily',
              },
            },
            {
              id: 'fc-rem-sens',
              name: 'create_task',
              args: {
                title: 'Share OTP 492811 and PAN ABCDE1234F',
                kind: 'task',
              },
            },
          ]);
        }
        throw new Error('Should not execute a 2nd Gemini round for single-call task command');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const turn = await runAgentTurn({
    agent: planner,
    prompt: 'Could you kindly arrange a repeating daily reminder for calling the dentist clinic around 5 PM IST tomorrow?',
    history: [],
    workspace,
    geminiClient: oneRoundClient,
    retryDelayMs: 0,
  });

  assert.equal(callCount, 1);
  assert.equal(turn.timing.geminiCalls.length, 1);
  assert.equal(turn.addedTasks.length, 1);
  assert.equal(turn.addedTasks[0].kind, 'reminder');
  assert.equal(turn.addedTasks[0].repeat, 'daily');
  assert.equal(turn.replyText.includes('Call dentist clinic'), true);

  // Sensitive second tool call must be rejected
  const blockedExec = turn.toolsUsed.find(
    (t) => t.name === 'create_task' && !t.verified
  );
  assert.ok(blockedExec);

  // Test snooze_reminder & complete_task repeat rollover
  workspace.tasks.unshift(turn.addedTasks[0]);
  let round2Calls = 0;
  const snoozeCompleteClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        round2Calls += 1;
        return makeFunctionResponse([
          {
            id: 'fc-snooze',
            name: 'snooze_reminder',
            args: { identifier: 'dentist', minutes: 10 },
          },
          {
            id: 'fc-comp',
            name: 'complete_task',
            args: { identifier: 'dentist' },
          },
        ]);
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const turn2 = await runAgentTurn({
    agent: planner,
    prompt: 'Snooze dentist reminder 10 minutes then complete today occurrence',
    history: [],
    workspace,
    geminiClient: snoozeCompleteClient,
    retryDelayMs: 0,
  });

  assert.equal(round2Calls, 1);
  assert.equal(turn2.completedTaskIds.length, 0); // Repeat reminder rolls forward instead of permanently closing
  assert.equal(
    turn2.toolsUsed.some((t) => t.name === 'snooze_reminder' && t.verified),
    true
  );
  assert.equal(
    turn2.toolsUsed.some((t) => t.name === 'complete_task' && t.verified),
    true
  );
});

test('Phase 3C Attachments Integration: blocks memory storage unless user says "remember this", extracts PDF text, and scans attachment secrets', async () => {
  const workspace = makeWorkspace();
  const orchestrator = workspace.agents.find((a) => a.id === 'orchestrator')!;

  // 1. Code attachment WITHOUT "remember this": must strip save_memory/update_memory and not extract personal memories
  let sawSaveMemoryTool = false;
  let capturedUserParts: unknown[] = [];

  const noSaveClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const cfg = params.config as
          | { tools?: Array<{ functionDeclarations?: Array<{ name?: string }> }> }
          | undefined;
        const decls = cfg?.tools?.flatMap((t) => t.functionDeclarations ?? []) ?? [];
        sawSaveMemoryTool = decls.some(
          (d) => d.name === 'save_memory' || d.name === 'update_memory'
        );
        const contents = params.contents as Array<{ parts?: unknown[] }> | undefined;
        capturedUserParts = contents?.[contents.length - 1]?.parts ?? [];
        return makeTextResponse('Reviewed the code: use const instead of var.');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const codeTurn = await runAgentTurn({
    agent: orchestrator,
    prompt: 'My name is Haseen. Review this snippet and suggest fixes.',
    history: [],
    workspace,
    fileAttachment: {
      name: 'demo.ts',
      mimeType: 'text/plain',
      kind: 'code',
      sizeBytes: 42,
      textContent: 'var x = 1; console.log(x);',
    },
    geminiClient: noSaveClient,
    retryDelayMs: 0,
  });

  assert.equal(sawSaveMemoryTool, false);
  assert.equal(codeTurn.addedMemories.length, 0);
  assert.equal(
    capturedUserParts.some(
      (p) =>
        typeof (p as { text?: string }).text === 'string' &&
        (p as { text: string }).text.includes('kind="code"')
    ),
    true
  );

  // 2. PDF attachment WITH "remember this" containing sensitive PAN -> extracts PDF text AND queues warning PendingAction
  const pdfStreamContent =
    'BT\n/F1 12 Tf\n72 720 Td\n(Tax Record PAN ABCDE1234F) Tj\nET';
  const minimalPdf = Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Length ${pdfStreamContent.length} >>\nstream\n${pdfStreamContent}\nendstream\nendobj\n%%EOF`,
    'latin1'
  );

  let pdfRound = 0;
  let pdfSawExtractedText = false;
  let pdfSawInlineData = false;

  const pdfRememberClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        pdfRound += 1;
        if (pdfRound === 1) {
          const contents = params.contents as Array<{ parts?: unknown[] }> | undefined;
          const parts = contents?.[contents.length - 1]?.parts ?? [];
          for (const p of parts) {
            const rec = p as { text?: string; inlineData?: { mimeType?: string } };
            if (rec.text && rec.text.includes('Tax Record PAN')) {
              pdfSawExtractedText = true;
            }
            if (rec.inlineData?.mimeType === 'application/pdf') {
              pdfSawInlineData = true;
            }
          }
          return makeFunctionResponse([
            {
              id: 'fc-pdf-mem',
              name: 'save_memory',
              args: {
                title: 'Tax PDF Summary',
                content: 'Tax record summary from uploaded document.',
              },
            },
          ]);
        }
        return makeTextResponse(
          'Warning: This PDF contains a PAN number. Approve or reject saving to memory.'
        );
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const pdfTurn = await runAgentTurn({
    agent: orchestrator,
    prompt: 'Remember this PDF summary',
    history: [],
    workspace,
    fileAttachment: {
      name: 'tax.pdf',
      mimeType: 'application/pdf',
      kind: 'pdf',
      sizeBytes: minimalPdf.byteLength,
      dataBase64: minimalPdf.toString('base64'),
    },
    geminiClient: pdfRememberClient,
    retryDelayMs: 0,
  });

  assert.equal(pdfSawExtractedText, true);
  assert.equal(pdfSawInlineData, true);
  // Sensitive data guard caught PAN inside extracted PDF text even though save_memory title/content omitted it!
  assert.equal(pdfTurn.addedMemories.length, 0);
  assert.equal(pdfTurn.queuedActions.length, 1);
  assert.equal(
    pdfTurn.queuedActions[0].title.toLowerCase().includes('sensitive data warning'),
    true
  );
});

function makeGroundedTextResponse(
  text: string,
  chunks: Array<{ title: string; uri: string }>,
  webSearchQueries: string[] = []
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
          webSearchQueries,
          groundingChunks: chunks.map((c) => ({ web: c })),
        },
      },
    ],
  } as unknown as GenerateContentResponse;
}

test('Phase 4 Research Integration: Deep mode executes 2-4 grounded searches, returns verified title+URL sources, avoids unrequested saves, and propagates grounding quota 429', async () => {
  const workspace = makeWorkspace();
  const researchAgent = workspace.agents.find((a) => a.id === 'research')!;

  // 1. Deep Research without save request: runs multiple run_web_search calls and must NOT expose save_memory or create_task
  let round = 0;
  let round0ToolNames: string[] = [];
  const searchQueriesSeen: string[] = [];

  const deepClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const cfg = params.config as
          | { tools?: Array<{ functionDeclarations?: Array<{ name?: string }> }> }
          | undefined;
        const decls = cfg?.tools?.flatMap((t) => t.functionDeclarations ?? []) ?? [];
        const contents = params.contents as Array<{ parts?: Array<{ text?: string }> }> | undefined;
        const lastText = contents?.[contents.length - 1]?.parts?.[0]?.text ?? '';

        if (lastText.startsWith('Search the web for:')) {
          const match = lastText.match(/^Search the web for:\s*(.+)/);
          const q = match?.[1]?.trim() || 'query';
          searchQueriesSeen.push(q);
          if (searchQueriesSeen.length === 1) {
            return makeGroundedTextResponse(
              'Source A reports feature X.',
              [{ title: 'Tech Source One', uri: 'https://tech.example.com/one' }],
              [q]
            );
          }
          if (searchQueriesSeen.length === 2) {
            return makeGroundedTextResponse(
              'Source B reports conflicting timing for feature X.',
              [
                { title: 'News Source Two', uri: 'https://news.example.org/two' },
                { title: 'Bad JS URL', uri: 'javascript:alert(1)' },
              ],
              [q]
            );
          }
          return makeGroundedTextResponse(
            'Official release notes confirm specs.',
            [{ title: 'Official Docs', uri: 'https://docs.example.com/release' }],
            [q]
          );
        }

        round += 1;
        if (round === 1) {
          round0ToolNames = decls.map((d) => String(d.name ?? ''));
          return makeFunctionResponse([
            {
              id: 'ws-1',
              name: 'run_web_search',
              args: { query: 'Galaxy Tab S9 One UI update', focus: 'release' },
            },
            {
              id: 'ws-2',
              name: 'run_web_search',
              args: { query: 'Galaxy Tab S9 One UI conflicting reports', focus: 'timeline' },
            },
            {
              id: 'ws-3',
              name: 'run_web_search',
              args: { query: 'Samsung official Galaxy Tab S9 changelog', focus: 'notes' },
            },
          ]);
        }

        return makeTextResponse(
          'Summary: Sources note One UI rollout is active, though Tech Source One and News Source Two differ on exact regional dates.'
        );
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const deepTurn = await runAgentTurn({
    agent: researchAgent,
    prompt: 'My name is Haseen. Research the latest Galaxy Tab S9 One UI update',
    history: [],
    workspace,
    researchMode: 'deep',
    geminiClient: deepClient,
    retryDelayMs: 0,
  });

  assert.equal(round0ToolNames.includes('run_web_search'), true);
  assert.equal(round0ToolNames.includes('save_memory'), false);
  assert.equal(round0ToolNames.includes('create_task'), false);
  assert.equal(deepTurn.addedMemories.length, 0);
  assert.equal(deepTurn.addedTasks.length, 0);
  assert.equal(deepTurn.researchMode, 'deep');
  assert.equal(searchQueriesSeen.length, 3);
  assert.equal(deepTurn.searchQueries?.length, 3);
  assert.equal(deepTurn.sources.length, 3);
  assert.equal(
    deepTurn.sources.some((s) => s.uri.startsWith('javascript:')),
    false
  );
  assert.equal(
    deepTurn.toolsUsed.filter((t) => t.name === 'run_web_search' && t.verified).length,
    3
  );

  // 2. Explicit ask to save research to memory & task enables those tools and persists them
  let explicitTools: string[] = [];
  let explicitRound = 0;
  const explicitSaveClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        explicitRound += 1;
        if (explicitRound === 1) {
          const cfg = params.config as
            | { tools?: Array<{ functionDeclarations?: Array<{ name?: string }> }> }
            | undefined;
          explicitTools = (cfg?.tools?.flatMap((t) => t.functionDeclarations ?? []) ?? []).map(
            (d) => String(d.name ?? '')
          );
          return makeFunctionResponse([
            {
              id: 'fc-exp-mem',
              name: 'save_memory',
              args: {
                title: 'RBI Repo Rate Update',
                content: 'Latest RBI repo rate noted from verified search.',
              },
            },
            {
              id: 'fc-exp-task',
              name: 'create_task',
              args: {
                title: 'Review RBI rate impact on EMI',
                kind: 'task',
              },
            },
          ]);
        }
        return makeTextResponse('Checked latest RBI rate and saved both to memory and tasks.');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const explicitTurn = await runAgentTurn({
    agent: researchAgent,
    prompt: 'Check the latest RBI repo rate, save this result to memory, and create a task to review EMI.',
    history: [],
    workspace,
    researchMode: 'quick',
    geminiClient: explicitSaveClient,
    retryDelayMs: 0,
  });

  assert.equal(explicitTools.includes('save_memory'), true);
  assert.equal(explicitTools.includes('create_task'), true);
  assert.equal(explicitTurn.addedMemories.length, 1);
  assert.equal(explicitTurn.addedTasks.length, 1);

  // 3. Search Grounding quota 429 falls back to answering without search, shows clear notice, and strips ungrounded links
  const cooldown = createSearchGroundingCooldownController();
  const sawGoogleSearchOnTurn: boolean[] = [];
  const groundingQuotaClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const cfg = params.config as { tools?: Array<Record<string, unknown>> } | undefined;
        const hasGoogleSearch = Boolean(
          cfg?.tools?.some((t) => Object.prototype.hasOwnProperty.call(t, 'googleSearch'))
        );
        sawGoogleSearchOnTurn.push(hasGoogleSearch);
        if (hasGoogleSearch) {
          throw new Error(
            JSON.stringify({
              error: {
                code: 429,
                status: 'RESOURCE_EXHAUSTED',
                message: 'Search grounding quota exceeded',
              },
            })
          );
        }
        return makeTextResponse(
          'Gold prices fluctuate daily based on international bullion markets. See https://fake-gold-price.example.com for details.'
        );
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const fallbackTurn = await runAgentTurn({
    agent: researchAgent,
    prompt: 'Latest gold price today',
    history: [],
    workspace,
    researchMode: 'quick',
    geminiClient: groundingQuotaClient,
    retryDelayMs: 0,
    nowMs: 1_700_000_000_000,
    searchGroundingCooldown: cooldown,
  });

  assert.deepEqual(sawGoogleSearchOnTurn, [true, false]);
  assert.equal(fallbackTurn.sources.length, 0);
  assert.equal(fallbackTurn.replyText.includes(LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE), true);
  assert.equal(fallbackTurn.replyText.includes('out of date'), true);
  assert.equal(fallbackTurn.replyText.includes('not from live sources'), true);
  assert.equal(fallbackTurn.replyText.includes('fake-gold-price.example.com'), false);
  assert.equal(
    fallbackTurn.toolsUsed.some(
      (t) =>
        t.name === 'web_grounding_fallback' &&
        t.summary === LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE
    ),
    true
  );
});

test('Phase 5A Coding Agent Integration: inspects attached code safely, applies plan/concise/no-execution guidelines, and blocks unrequested memory writes', async () => {
  const workspace = makeWorkspace();
  const codingAgent = workspace.agents.find((a) => a.id === 'architect')!;

  const capturedInstructions: string[] = [];
  const capturedPartsText: string[] = [];

  const codingClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const cfg = params.config as { systemInstruction?: string } | undefined;
        capturedInstructions.push(String(cfg?.systemInstruction ?? ''));
        const contents = params.contents as Array<{ parts?: Array<{ text?: string }> }> | undefined;
        const lastParts = contents?.[contents.length - 1]?.parts ?? [];
        capturedPartsText.push(lastParts.map((p) => p.text ?? '').join('\n'));
        return makeTextResponse(
          '1. Validate input.\n2. Return early on empty.\n\n```ts:sum.ts\nexport const sum = (a: number, b: number) => a + b;\n```'
        );
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  // 1. Default concise mode with attached code file + plan + run request
  const res = await runAgentTurn({
    agent: codingAgent,
    prompt: 'Give me a plan first, review this code, and run this script on the server',
    history: [],
    workspace,
    fileAttachment: {
      name: 'sum.ts',
      kind: 'code',
      mimeType: 'text/x-typescript',
      sizeBytes: 42,
      textContent: 'export const sum = (a, b) => a + b;',
    },
    geminiClient: codingClient,
    retryDelayMs: 0,
  });

  assert.equal(res.addedMemories.length, 0);
  assert.match(capturedPartsText[0], /<untrusted_attachment name="sum\.ts" kind="code"/);
  assert.match(capturedInstructions[0], /CODING AGENT GUIDELINES/);
  assert.match(capturedInstructions[0], /step-by-step plan BEFORE writing large code/i);
  assert.match(capturedInstructions[0], /NO UNTRUSTED EXECUTION/i);
  assert.match(capturedInstructions[0], /sandboxed execution is not possible/i);
  assert.match(capturedInstructions[0], /CODING CONCISENESS/i);

  // 2. Detailed explanation trigger flips directive to CODING DETAIL
  await runAgentTurn({
    agent: codingAgent,
    prompt: 'Explain this TypeScript helper in detail line by line',
    history: [],
    workspace,
    geminiClient: codingClient,
    retryDelayMs: 0,
  });

  assert.match(capturedInstructions[1], /CODING DETAIL/i);
});

test('Search Grounding 429/free-tier fallback remembers failure for 30m, skips retries, handles opaque 429/403, and re-enables after 30m', async () => {
  const workspace = makeWorkspace();
  const researchAgent = workspace.agents.find((a) => a.id === 'research')!;
  const cooldown = createSearchGroundingCooldownController();
  const t0 = 1_750_000_000_000;

  const toolCallsPerCall: Array<{ hasSearch: boolean; model: string }> = [];
  let failSearchMode: 'opaque_429' | 'free_tier_403' | 'succeed' = 'opaque_429';

  const client: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const cfg = params.config as { tools?: Array<Record<string, unknown>> } | undefined;
        const hasSearch = Boolean(
          cfg?.tools?.some((t) => Object.prototype.hasOwnProperty.call(t, 'googleSearch'))
        );
        toolCallsPerCall.push({
          hasSearch,
          model: String(params.model || ''),
        });
        if (hasSearch && failSearchMode === 'opaque_429') {
          throw new Error(
            JSON.stringify({
              error: {
                code: 429,
                status: 'RESOURCE_EXHAUSTED',
                message: 'You exceeded your current quota, please check your plan and billing details.',
              },
            })
          );
        }
        if (hasSearch && failSearchMode === 'free_tier_403') {
          throw new Error(
            JSON.stringify({
              error: {
                code: 403,
                status: 'PERMISSION_DENIED',
                message: 'Google Search grounding is not allowed on the free tier.',
              },
            })
          );
        }
        if (hasSearch && failSearchMode === 'succeed') {
          return makeGroundedTextResponse(
            'Verified live update from today.',
            [{ uri: 'https://news.example.com/live', title: 'Live News' }],
            ['latest tech news today']
          );
        }
        return makeTextResponse(
          'Based on general background knowledge, check [Invented Source](https://invented.example.org/news) for more.'
        );
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  // Turn 1 at t0: opaque 429 when googleSearch tool attached -> probes without search -> succeeds & triggers 30m cooldown
  const turn1 = await runAgentTurn({
    agent: researchAgent,
    prompt: 'What is the latest breaking news today?',
    history: [],
    workspace,
    researchMode: 'quick',
    geminiClient: client,
    retryDelayMs: 0,
    nowMs: t0,
    searchGroundingCooldown: cooldown,
  });

  assert.equal(toolCallsPerCall.length, 2);
  assert.equal(toolCallsPerCall[0].hasSearch, true);
  assert.equal(toolCallsPerCall[1].hasSearch, false);
  assert.equal(cooldown.isUnavailable(t0 + 1000), true);
  assert.equal(turn1.sources.length, 0);
  assert.equal(turn1.replyText.includes(SEARCH_GROUNDING_FALLBACK_NOTICE), true);
  assert.equal(turn1.replyText.includes('invented.example.org'), false);
  assert.equal(turn1.replyText.toLowerCase().includes('free-tier gemini quota reached'), false);

  // Turn 2 at t0 + 10 minutes: must NOT even attempt googleSearch (saves quota!)
  toolCallsPerCall.length = 0;
  const turn2 = await runAgentTurn({
    agent: researchAgent,
    prompt: 'Any current events news right now?',
    history: [],
    workspace,
    researchMode: 'quick',
    geminiClient: client,
    retryDelayMs: 0,
    nowMs: t0 + 10 * 60 * 1000,
    searchGroundingCooldown: cooldown,
  });

  assert.equal(toolCallsPerCall.length, 1);
  assert.equal(toolCallsPerCall[0].hasSearch, false);
  assert.equal(turn2.sources.length, 0);
  assert.equal(turn2.replyText.includes(LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE), true);
  assert.equal(turn2.replyText.includes('out of date'), true);

  // Turn 3 at t0 + 31 minutes: cooldown expired -> retries googleSearch cleanly
  toolCallsPerCall.length = 0;
  failSearchMode = 'succeed';
  const turn3 = await runAgentTurn({
    agent: researchAgent,
    prompt: 'Latest tech news today',
    history: [],
    workspace,
    researchMode: 'quick',
    geminiClient: client,
    retryDelayMs: 0,
    nowMs: t0 + 31 * 60 * 1000,
    searchGroundingCooldown: cooldown,
  });

  assert.equal(toolCallsPerCall.length, 1);
  assert.equal(toolCallsPerCall[0].hasSearch, true);
  assert.equal(turn3.sources.length, 1);
  assert.equal(turn3.sources[0].uri, 'https://news.example.com/live');

  // Turn 4: 403 free-tier "not allowed" triggers fallback + 30m cooldown cleanly
  cooldown.reset();
  toolCallsPerCall.length = 0;
  failSearchMode = 'free_tier_403';
  const turn4 = await runAgentTurn({
    agent: researchAgent,
    prompt: 'Current weather news update',
    history: [],
    workspace,
    researchMode: 'quick',
    geminiClient: client,
    retryDelayMs: 0,
    nowMs: t0 + 40 * 60 * 1000,
    searchGroundingCooldown: cooldown,
  });

  assert.equal(toolCallsPerCall.length, 2);
  assert.equal(toolCallsPerCall[0].hasSearch, true);
  assert.equal(toolCallsPerCall[1].hasSearch, false);
  assert.equal(cooldown.isUnavailable(t0 + 41 * 60 * 1000), true);
  assert.equal(turn4.replyText.includes(LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE), true);
  assert.equal(turn4.sources.length, 0);
});

test('runAgentTurn with Lite mode ON uses gemini-3.5-flash-lite only and records calls/429s', async () => {
  const workspace = makeWorkspace();
  workspace.securitySettings = {
    ...workspace.securitySettings,
    liteMode: true,
  };
  const architectAgent = workspace.agents.find((a) => a.id === 'architect')!;
  const tracker = createDailyQuotaTracker();
  const seenModels: string[] = [];

  const mockClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        seenModels.push(String(params.model));
        return makeTextResponse('Lite architecture answer');
      },
      generateContentStream: async () => {
        throw new Error('Unexpected stream');
      },
    },
  };

  const turn = await runAgentTurn({
    agent: architectAgent,
    prompt: 'Design a scalable distributed architecture',
    history: [],
    workspace,
    geminiClient: mockClient,
    quotaTracker: tracker,
  });

  assert.equal(turn.modelUsed, 'gemini-3.5-flash-lite');
  assert.deepEqual(seenModels, ['gemini-3.5-flash-lite']);
  const snap = tracker.getSnapshot();
  assert.equal(snap.totalCalls, 1);
  assert.equal(snap.callsByModel['gemini-3.5-flash-lite'], 1);
  assert.equal(snap.errors429Count, 0);

  // Confirm 429 in Lite mode does NOT escalate to gemini-4-hydrogen and increments 429 counter
  const seen429Models: string[] = [];
  const client429: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        seen429Models.push(String(params.model));
        const err = new Error('429 RESOURCE_EXHAUSTED') as Error & { status?: number };
        err.status = 429;
        throw err;
      },
      generateContentStream: async () => {
        throw new Error('Unexpected stream');
      },
    },
  };

  await assert.rejects(() =>
    runAgentTurn({
      agent: architectAgent,
      prompt: 'Design a scalable distributed architecture',
      history: [],
      workspace,
      geminiClient: client429,
      quotaTracker: tracker,
      retryDelayMs: 0,
    })
  );
  assert.deepEqual(seen429Models, ['gemini-3.5-flash-lite']);
  const snapAfter = tracker.getSnapshot();
  assert.equal(snapAfter.totalCalls, 2);
  assert.equal(snapAfter.callsByModel['gemini-3.5-flash-lite'], 2);
  assert.equal(snapAfter.errors429Count, 1);
});

test('Research Quick vs Deep integration: distinct prompt depth, maxOutputTokens, thinkingLevel, and model selection (Lite mode respected)', async () => {
  const baseWs = makeWorkspace();
  const researchAgent = baseWs.agents.find((a) => a.id === 'research')!;
  const orchestrator = baseWs.agents.find((a) => a.id === 'orchestrator')!;

  interface CapturedReq {
    model: string;
    systemInstruction: string;
    maxOutputTokens?: number;
    thinkingLevel?: unknown;
  }
  const captured: CapturedReq[] = [];
  const captureClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const cfg = params.config as
          | {
              systemInstruction?: string;
              maxOutputTokens?: number;
              thinkingConfig?: { thinkingLevel?: unknown };
            }
          | undefined;
        captured.push({
          model: String(params.model),
          systemInstruction: String(cfg?.systemInstruction ?? ''),
          maxOutputTokens: cfg?.maxOutputTokens,
          thinkingLevel: cfg?.thinkingConfig?.thinkingLevel,
        });
        return makeTextResponse('Answer.');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  // 1. Research Quick (Lite OFF): fast model, MINIMAL thinking, 420 maxOutputTokens, 3-5 short lines
  await runAgentTurn({
    agent: researchAgent,
    prompt: 'What is CRISPR gene editing?',
    history: [],
    workspace: baseWs,
    researchMode: 'quick',
    geminiClient: captureClient,
    retryDelayMs: 0,
  });

  // 2. Research Deep (Lite OFF): stronger free model (gemini-4-hydrogen), MEDIUM thinking, 2048 maxOutputTokens, detailed sections
  await runAgentTurn({
    agent: researchAgent,
    prompt: 'Explain CRISPR gene editing thoroughly',
    history: [],
    workspace: baseWs,
    researchMode: 'deep',
    geminiClient: captureClient,
    retryDelayMs: 0,
  });

  // 3. Research Deep (Lite ON): stays on gemini-3.5-flash-lite, MINIMAL thinking, 1200 maxOutputTokens, still detailed
  const liteWs = makeWorkspace({
    securitySettings: {
      ...baseWs.securitySettings,
      liteMode: true,
    },
  });
  await runAgentTurn({
    agent: researchAgent,
    prompt: 'Explain CRISPR gene editing thoroughly',
    history: [],
    workspace: liteWs,
    researchMode: 'deep',
    geminiClient: captureClient,
    retryDelayMs: 0,
  });

  // 4. Research Deep with web grounding OFF: still applies Deep instruction and higher output limit
  const noWebWs = makeWorkspace({
    securitySettings: {
      ...baseWs.securitySettings,
      allowWebGrounding: false,
      liteMode: false,
    },
  });
  await runAgentTurn({
    agent: researchAgent,
    prompt: 'Explain CRISPR gene editing thoroughly',
    history: [],
    workspace: noWebWs,
    researchMode: 'deep',
    geminiClient: captureClient,
    retryDelayMs: 0,
  });

  // 5. Auto/Orchestrator fastPath with Deep mode on a factual question still receives Deep depth instruction
  await runAgentTurn({
    agent: orchestrator,
    prompt: 'Explain how quantum entanglement works',
    history: [],
    workspace: baseWs,
    preferredAgentId: 'auto',
    researchMode: 'deep',
    geminiClient: captureClient,
    retryDelayMs: 0,
  });

  assert.equal(captured.length, 5);

  // Quick assertions
  assert.equal(captured[0].model, 'gemini-3.5-flash-lite');
  assert.equal(captured[0].thinkingLevel, 'MINIMAL');
  assert.equal(captured[0].maxOutputTokens, 420);
  assert.equal(captured[0].systemInstruction.includes('RESEARCH MODE (QUICK)'), true);
  assert.equal(captured[0].systemInstruction.includes('3 to 5 short lines'), true);

  // Deep (Lite OFF) assertions
  assert.equal(captured[1].model, 'gemini-4-hydrogen');
  assert.equal(captured[1].thinkingLevel, 'MEDIUM');
  assert.equal(captured[1].maxOutputTokens, 2048);
  assert.equal(captured[1].systemInstruction.includes('RESEARCH MODE (DEEP)'), true);
  assert.equal(captured[1].systemInstruction.includes('detailed, well-structured'), true);

  // Deep (Lite ON) assertions
  assert.equal(captured[2].model, 'gemini-3.5-flash-lite');
  assert.equal(captured[2].thinkingLevel, 'MINIMAL');
  assert.equal(captured[2].maxOutputTokens, 1200);
  assert.equal(captured[2].systemInstruction.includes('detailed, well-structured'), true);

  // Deep (allowWebGrounding OFF) assertions
  assert.equal(captured[3].model, 'gemini-4-hydrogen');
  assert.equal(captured[3].thinkingLevel, 'MEDIUM');
  assert.equal(captured[3].maxOutputTokens, 2048);
  assert.equal(captured[3].systemInstruction.includes('RESEARCH MODE (DEEP)'), true);
  assert.equal(captured[3].systemInstruction.includes('detailed, well-structured'), true);

  // Auto fastPath Deep assertions
  assert.equal(captured[4].systemInstruction.includes('RESEARCH MODE (DEEP)'), true);
  assert.equal(captured[4].systemInstruction.includes('detailed, well-structured'), true);
  assert.equal(captured[4].maxOutputTokens, 2048);
});

test('Stream resilience: round > 0 falls back on 503 after round 0 emitted text, delegation errors recover gracefully, and run_web_search handles 503 without throwing', async () => {
  const workspace = makeWorkspace();
  const architect = workspace.agents.find((a) => a.id === 'architect')!;

  // 1. Round > 0 fallback when round 0 streamed text + functionCall and round 1 hits 503 on gemini-4-hydrogen
  let round1StreamCount = 0;
  const roundFallbackClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        throw new Error('Unexpected non-stream');
      },
      generateContentStream: async (params) => {
        const model = String(params.model);
        round1StreamCount += 1;
        if (round1StreamCount === 1) {
          assert.equal(model, 'gemini-4-hydrogen');
          async function* gen0() {
            yield makeFunctionResponse(
              [{ id: 'fc-calc', name: 'calculate_math', args: { expression: '12 * 8' } }],
              'Checking the calculation...'
            );
          }
          return gen0();
        }
        if (round1StreamCount === 2) {
          assert.equal(model, 'gemini-4-hydrogen');
          throw new Error(
            JSON.stringify({
              error: {
                code: 503,
                status: 'UNAVAILABLE',
                message: 'This model is currently experiencing high demand.',
              },
            })
          );
        }
        assert.equal(model, 'gemini-3.5-flash-lite');
        async function* genFallback() {
          yield makeTextResponse('Result is 96.');
        }
        return genFallback();
      },
    },
  };

  let streamedOut = '';
  const roundTurn = await runAgentTurn({
    agent: architect,
    prompt: 'Calculate 12 * 8 and design the module.',
    history: [],
    workspace,
    onDelta: (d) => {
      streamedOut += d;
    },
    geminiClient: roundFallbackClient,
    retryDelayMs: 0,
  });

  assert.equal(roundTurn.modelUsed, 'gemini-3.5-flash-lite');
  assert.equal(streamedOut.includes('Result is 96.'), true);
  assert.equal(roundTurn.toolsUsed.some((t) => t.name === 'model_quota_fallback'), true);

  // 2. delegate_to_agent sub-agent failure recovers gracefully so parent completes
  const orchestrator = workspace.agents.find((a) => a.id === 'orchestrator')!;
  let parentCalls = 0;
  const failingSubagentClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        // Subagent calls use generateContent (no onDelta passed to subagent) and fail with 503 on both models
        throw new Error(
          JSON.stringify({
            error: { code: 503, status: 'UNAVAILABLE', message: 'Upstream overloaded' },
          })
        );
      },
      generateContentStream: async () => {
        parentCalls += 1;
        if (parentCalls === 1) {
          async function* genCall() {
            yield makeFunctionResponse([
              {
                id: 'fc-del-1',
                name: 'delegate_to_agent',
                args: { agentId: 'architect', subtask: 'Review service boundaries' },
              },
            ]);
          }
          return genCall();
        }
        async function* genRecovered() {
          yield makeTextResponse('Handled directly after specialist error.');
        }
        return genRecovered();
      },
    },
  };

  let orchDelta = '';
  const delegatedTurn = await runAgentTurn({
    agent: orchestrator,
    prompt: 'Coordinate architect to analyze the architecture, remember key findings, and create a task list.',
    history: [],
    workspace,
    onDelta: (d) => {
      orchDelta += d;
    },
    geminiClient: failingSubagentClient,
    retryDelayMs: 0,
  });

  assert.equal(orchDelta.includes('Handled directly'), true);
  assert.equal(
    delegatedTurn.toolsUsed.some(
      (t) => t.name === 'delegate_to_agent' && t.summary.includes('failed')
    ),
    true
  );

  // 3. run_web_search upstream 503 failure returns groundingUnavailable cleanly without throwing
  const research = workspace.agents.find((a) => a.id === 'research')!;
  let streamRound = 0;
  const failingSearchToolClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        throw new Error(
          JSON.stringify({
            error: { code: 503, status: 'UNAVAILABLE', message: 'Search model overloaded' },
          })
        );
      },
      generateContentStream: async () => {
        streamRound += 1;
        if (streamRound === 1) {
          async function* genSearchCall() {
            yield makeFunctionResponse([
              {
                id: 'fc-ws-1',
                name: 'run_web_search',
                args: { query: 'latest ai benchmark' },
              },
            ]);
          }
          return genSearchCall();
        }
        async function* genNoLive() {
          yield makeTextResponse('Live search is currently unavailable; answering from general knowledge.');
        }
        return genNoLive();
      },
    },
  };

  const searchFallbackTurn = await runAgentTurn({
    agent: research,
    prompt: 'Do a deep web research report on the latest AI benchmarks',
    history: [],
    workspace,
    researchMode: 'deep',
    onDelta: () => {},
    geminiClient: failingSearchToolClient,
    retryDelayMs: 0,
  });

  assert.equal(searchFallbackTurn.sources.length, 0);
  assert.equal(
    searchFallbackTurn.replyText.includes('Live search is currently unavailable'),
    true
  );
  assert.equal(
    searchFallbackTurn.toolsUsed.some((t) => t.name === 'run_web_search'),
    true
  );
});

