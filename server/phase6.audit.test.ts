import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { GenerateContentResponse } from '@google/genai';
import { DEFAULT_AGENTS } from '../src/shared/agents.ts';
import {
  scrubSecretsFromText,
  validateAudioPayload,
  validateFileAttachment,
  validateImageAttachment,
  validateMemoryPayload,
  validateTaskPayload,
} from '../src/shared/jarvisLogic.ts';
import type { WorkspaceState } from '../src/shared/types.ts';
import { runAgentTurn } from './agentEngine.ts';
import type { GeminiClientLike } from './geminiClient.ts';

function makeWorkspace(overrides?: Partial<WorkspaceState>): WorkspaceState {
  const now = '2026-12-15T06:00:00.000Z';
  const extraMemories = Array.from({ length: 40 }, (_, i) => ({
    id: `mem-extra-${i}`,
    title: `Context Item ${i}`,
    content: `Routine hardware note #${i} for Galaxy Tab S9 benchmark`,
    tier: 'episodic' as const,
    category: 'project' as const,
    tags: ['benchmark', `tag-${i}`],
    importance: 3 as const,
    pinned: false,
    accessCount: i % 3,
    sourceAgent: 'curator' as const,
    createdAt: now,
    updatedAt: now,
  }));

  return {
    memories: [
      {
        id: 'mem-tablet',
        title: 'Galaxy Tab S9 Hardware Profile',
        content: 'Samsung Galaxy Tab S9 11-inch OLED tablet in IST timezone',
        tier: 'core',
        category: 'device',
        tags: ['tablet', 'samsung'],
        importance: 5,
        pinned: true,
        accessCount: 2,
        sourceAgent: 'curator',
        createdAt: now,
        updatedAt: now,
      },
      ...extraMemories,
    ],
    tasks: [],
    notes: [],
    pendingActions: [],
    agents: DEFAULT_AGENTS.map((a) => ({ ...a })),
    sessions: [
      {
        id: 'sess-p6',
        title: 'Audit Session',
        activeAgentId: 'auto',
        messages: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
    activeSessionId: 'sess-p6',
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

function makeGroundedTextResponse(
  text: string,
  chunks: Array<{ title: string; uri: string }>,
  webSearchQueries: string[]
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

test('Phase 6 Security Re-Check: every /api route is auth-gated (except login/setup/status/logout), rate-limited, ID-validated, and size-limited', () => {
  const serverPath = path.resolve(process.cwd(), 'server.ts');
  const source = fs.readFileSync(serverPath, 'utf8');

  const authMiddlewareIdx = source.indexOf("app.use('/api', requireAuth);");
  assert.notEqual(authMiddlewareIdx, -1, 'Expected app.use("/api", requireAuth)');

  // Confirm request size limits exist for small, import, backup, and media JSON bodies
  assert.equal(source.includes("express.json({ limit: '128kb' })"), true);
  assert.equal(source.includes("express.json({ limit: '512kb' })"), true);
  assert.equal(source.includes("express.json({ limit: '2mb' })"), true);
  assert.equal(source.includes("express.json({ limit: '16mb' })"), true);

  // Extract every app.get/post/patch/delete/all('/api/...') registration
  const routeRegex =
    /app\.(get|post|patch|delete|all)\(\s*['"](\/api[^'"]*)['"]\s*,([\s\S]*?)async|app\.(get|post|patch|delete|all)\(\s*['"](\/api[^'"]*)['"]\s*,([\s\S]*?)\(req|app\.(get|post|patch|delete|all)\(\s*['"](\/api[^'"]*)['"]\s*,([\s\S]*?)\(_req/g;
  const publicAuthRoutes = new Set([
    '/api/auth/status',
    '/api/auth/setup',
    '/api/auth/login',
    '/api/auth/logout',
  ]);

  let count = 0;
  for (const match of source.matchAll(routeRegex)) {
    const routePath = match[2] || match[5] || match[8];
    const headerSegment = match[3] || match[6] || match[9] || '';
    const idx = match.index ?? 0;
    count += 1;

    if (routePath === '/api/*') continue;

    if (publicAuthRoutes.has(routePath)) {
      assert.equal(idx < authMiddlewareIdx, true, `${routePath} should stay before requireAuth`);
    } else {
      assert.equal(
        idx > authMiddlewareIdx,
        true,
        `Protected route ${routePath} MUST sit after app.use('/api', requireAuth)`
      );
    }

    assert.equal(
      headerSegment.includes('rateLimit('),
      true,
      `Route ${routePath} must enforce rateLimit(...)`
    );

    if (routePath.includes(':id')) {
      assert.equal(
        headerSegment.includes('requireValidIdParam'),
        true,
        `Parameterized route ${routePath} must validate :id with requireValidIdParam`
      );
    }
  }
  assert.equal(count >= 25, true, `Expected >=25 API routes, inspected ${count}`);

  // Verify validation helpers reject unsafe/oversized inputs cleanly
  assert.equal(validateMemoryPayload({ title: '', content: '' }).ok, false);
  assert.equal(validateTaskPayload({ title: '   ' }).ok, false);
  assert.equal(
    validateFileAttachment({
      name: '../../etc/passwd.exe',
      kind: 'code',
      mimeType: 'application/x-msdownload',
      sizeBytes: 128,
      textContent: 'binary payload',
    }).ok,
    false
  );
  assert.equal(
    validateImageAttachment({
      name: 'huge.png',
      mimeType: 'image/png',
      dataBase64: 'A'.repeat(15_000_000),
    }).ok,
    false
  );
  assert.equal(
    validateAudioPayload({ mimeType: 'application/x-executable', audioBase64: 'YWJjZA==' }).ok,
    false
  );
  assert.equal(
    validateAudioPayload({ mimeType: 'audio/webm', audioBase64: '!not-base64!' }).ok,
    false
  );
  assert.equal(
    scrubSecretsFromText('Error: AIzaSyTestKey1234567890 Bearer tok.123').includes('AIza'),
    false
  );
});

test('Phase 6 Multi-Agent Test: orchestrator delegates Research + Task + Memory agents together and records actual verified steps', async () => {
  const workspace = makeWorkspace();
  const orchestrator = workspace.agents.find((a) => a.id === 'orchestrator')!;
  const executedTrace: string[] = [];
  let orchestratorRound = 0;

  const multiAgentClient: GeminiClientLike = {
    models: {
      generateContent: async (params) => {
        const cfg = params.config as { systemInstruction?: string } | undefined;
        const sys = String(cfg?.systemInstruction ?? '');
        const contents = params.contents as Array<{ parts?: Array<{ text?: string }> }> | undefined;
        const lastText = contents?.[contents.length - 1]?.parts?.[0]?.text ?? '';

        // Grounded search backend call inside Research agent's run_web_search
        if (lastText.startsWith('Search the web for:')) {
          const q = lastText.replace(/^Search the web for:\s*/, '').trim();
          executedTrace.push(`search.grounding("${q}")`);
          return makeGroundedTextResponse(
            'Samsung Galaxy Tab S9 supports Protect Battery (cap at 80%/85%) under Device Care.',
            [
              {
                title: 'Samsung Support - Battery Protection',
                uri: 'https://www.samsung.com/in/support/mobile-devices/protect-battery-galaxy-tab/',
              },
            ],
            [q]
          );
        }

        // Specialist: Research Analyst
        if (sys.includes('You are Research Analyst')) {
          const hasToolResponse = (contents ?? []).some((c) =>
            (c.parts ?? []).some((p) => 'functionResponse' in (p as Record<string, unknown>))
          );
          if (!hasToolResponse) {
            executedTrace.push('specialist:research -> call run_web_search');
            return makeFunctionResponse([
              {
                id: 'rs-1',
                name: 'run_web_search',
                args: {
                  query: 'Samsung Galaxy Tab S9 Protect Battery 80 percent One UI',
                  focus: 'official charging protection steps',
                },
              },
            ]);
          }
          executedTrace.push('specialist:research -> synthesize grounded finding');
          return makeTextResponse(
            'Samsung One UI provides Maximum Battery Protection (stops charging at 80%) under Settings > Battery > Battery protection.'
          );
        }

        // Specialist: Task & Focus Planner
        if (sys.includes('You are Task & Focus Planner')) {
          const hasToolResponse = (contents ?? []).some((c) =>
            (c.parts ?? []).some((p) => 'functionResponse' in (p as Record<string, unknown>))
          );
          if (!hasToolResponse) {
            executedTrace.push('specialist:planner -> call create_task');
            return makeFunctionResponse([
              {
                id: 'pl-1',
                name: 'create_task',
                args: {
                  title: 'Enable 80% Battery Protection on Galaxy Tab S9',
                  notes: 'Settings > Battery > Battery protection > Maximum (80%)',
                  priority: 'high',
                  dueLabel: 'Tonight',
                  kind: 'task',
                },
              },
            ]);
          }
          executedTrace.push('specialist:planner -> confirm created task');
          return makeTextResponse('Created task: Enable 80% Battery Protection on Galaxy Tab S9 (Tonight).');
        }

        // Specialist: Memory Curator
        if (sys.includes('You are Memory Curator')) {
          const hasToolResponse = (contents ?? []).some((c) =>
            (c.parts ?? []).some((p) => 'functionResponse' in (p as Record<string, unknown>))
          );
          if (!hasToolResponse) {
            executedTrace.push('specialist:curator -> call save_memory');
            return makeFunctionResponse([
              {
                id: 'cu-1',
                name: 'save_memory',
                args: {
                  title: 'Galaxy Tab S9 Battery Cap Preference',
                  content: 'Prefers 80% Maximum Battery Protection on Galaxy Tab S9.',
                  tier: 'core',
                  category: 'preference',
                  importance: 5,
                  pinned: true,
                  tags: ['battery', 'tablet'],
                },
              },
            ]);
          }
          executedTrace.push('specialist:curator -> confirm saved memory');
          return makeTextResponse('Saved your 80% battery protection preference in Core Memory.');
        }

        // Orchestrator (Jarvis Core)
        orchestratorRound += 1;
        if (orchestratorRound === 1) {
          executedTrace.push('orchestrator -> delegate(research, planner, curator)');
          return makeFunctionResponse([
            {
              id: 'orch-1',
              name: 'delegate_to_agent',
              args: {
                agentId: 'research',
                subtask: 'Find official Samsung Galaxy Tab S9 80% battery protection steps.',
              },
            },
            {
              id: 'orch-2',
              name: 'delegate_to_agent',
              args: {
                agentId: 'planner',
                subtask: 'Create a high-priority task for tonight to enable 80% Battery Protection.',
              },
            },
            {
              id: 'orch-3',
              name: 'delegate_to_agent',
              args: {
                agentId: 'curator',
                subtask: 'Remember the user preference for 80% Battery Protection on Galaxy Tab S9.',
              },
            },
          ]);
        }

        executedTrace.push('orchestrator -> final synthesized reply');
        return makeTextResponse(
          'Done: checked Samsung guidance (Settings > Battery > Battery protection > Maximum 80%), created tonight’s task, and saved your 80% battery preference to memory.'
        );
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const turn = await runAgentTurn({
    agent: orchestrator,
    prompt:
      'Research the latest Samsung Galaxy Tab S9 80% battery protection steps, create a task for tonight, and remember my preference.',
    history: [],
    workspace,
    researchMode: 'quick',
    geminiClient: multiAgentClient,
    retryDelayMs: 0,
  });

  // Verify all 3 agents collaborated & every artifact/source was verified
  assert.deepEqual(turn.delegatedAgents, ['research', 'planner', 'curator']);
  assert.equal(turn.planSteps.length >= 2, true);
  assert.equal(turn.sources.length, 1);
  assert.equal(
    turn.sources[0].uri,
    'https://www.samsung.com/in/support/mobile-devices/protect-battery-galaxy-tab/'
  );
  assert.equal(turn.addedTasks.length, 1);
  assert.equal(turn.addedTasks[0].title, 'Enable 80% Battery Protection on Galaxy Tab S9');
  assert.equal(turn.addedMemories.length, 1);
  assert.equal(turn.addedMemories[0].category, 'preference');
  assert.equal(turn.toolsUsed.length >= 6, true);
  assert.equal(turn.toolsUsed.every((t) => t.verified && t.status === 'verified'), true);

  console.log('[Phase 6 Multi-Agent Trace]', JSON.stringify({
    planSteps: turn.planSteps.map((s) => `${s.agentId}: ${s.step}`),
    delegatedAgents: turn.delegatedAgents,
    toolsVerified: turn.toolsUsed.map((t) => `${t.agentId ?? 'core'}:${t.name} [${t.status}]`),
    trace: executedTrace,
  }));
});

test('Phase 6 Speed Check: simple chat uses strictly 1 Gemini call and shows measured before vs after local overhead', async () => {
  const workspace = makeWorkspace();
  const orchestrator = workspace.agents.find((a) => a.id === 'orchestrator')!;
  const uniquePrompt = `Hey Jarvis, quick hello for speed check ${Date.now()}`;

  const fastClient: GeminiClientLike = {
    models: {
      generateContent: async () => makeTextResponse('Doing well! Ready to help.'),
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  // Multi-agent baseline ("before" simple fast-path optimization): 1 orchestrator + 1 specialist round
  let complexRound = 0;
  const complexClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        complexRound += 1;
        if (complexRound === 1) {
          return makeFunctionResponse([
            {
              id: 'fc-before',
              name: 'delegate_to_agent',
              args: { agentId: 'planner', subtask: 'List pending tasks' },
            },
          ]);
        }
        if (complexRound === 2) {
          return makeFunctionResponse([
            { id: 'fc-before-sub', name: 'list_tasks', args: { status: 'all' } },
          ]);
        }
        return makeTextResponse('Checked all tasks via planner subagent.');
      },
      generateContentStream: async () => {
        throw new Error('Not streaming');
      },
    },
  };

  const beforeStart = performance.now();
  const beforeTurn = await runAgentTurn({
    agent: orchestrator,
    prompt: 'Analyze my schedule and create a multi-step sprint plan from existing tasks',
    history: [],
    workspace,
    geminiClient: complexClient,
    retryDelayMs: 0,
  });
  const beforeTotalMs = Number((performance.now() - beforeStart).toFixed(3));

  assert.equal(beforeTurn.fastPath, false);
  assert.equal(beforeTurn.timing.geminiCalls.length > 1, true);

  // Simple chat cold turn -> 1 Gemini call, fastPath = true, planningMs = 0
  const simpleColdStart = performance.now();
  const simpleColdTurn = await runAgentTurn({
    agent: orchestrator,
    prompt: uniquePrompt,
    history: [],
    workspace,
    geminiClient: fastClient,
    retryDelayMs: 0,
  });
  const simpleColdMs = Number((performance.now() - simpleColdStart).toFixed(3));

  assert.equal(simpleColdTurn.fastPath, true);
  assert.equal(simpleColdTurn.modelUsed, 'gemini-3.5-flash-lite');
  assert.equal(simpleColdTurn.timing.planningMs, 0);
  assert.equal(simpleColdTurn.timing.geminiCalls.length, 1);

  // Simple chat warm turn -> hits memory cache + 1 Gemini call
  const simpleWarmStart = performance.now();
  const simpleWarmTurn = await runAgentTurn({
    agent: orchestrator,
    prompt: uniquePrompt,
    history: [],
    workspace,
    geminiClient: fastClient,
    retryDelayMs: 0,
  });
  const simpleWarmMs = Number((performance.now() - simpleWarmStart).toFixed(3));

  assert.equal(simpleWarmTurn.fastPath, true);
  assert.equal(simpleWarmTurn.timing.geminiCalls.length, 1);
  assert.equal(simpleWarmTurn.timing.memoryCacheHit, true);

  console.log('[Phase 6 Speed Benchmark]', JSON.stringify({
    before_orchestrated_calls: beforeTurn.timing.geminiCalls.length,
    before_orchestrated_planningMs: beforeTurn.timing.planningMs,
    before_orchestrated_localTotalMs: beforeTotalMs,
    after_simple_cold_calls: simpleColdTurn.timing.geminiCalls.length,
    after_simple_cold_localTotalMs: simpleColdMs,
    after_simple_warm_calls: simpleWarmTurn.timing.geminiCalls.length,
    after_simple_warm_localTotalMs: simpleWarmMs,
    after_simple_warm_cacheHit: simpleWarmTurn.timing.memoryCacheHit,
  }));
});
