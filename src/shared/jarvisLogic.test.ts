import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_AGENTS } from './agents.ts';
import {
  assembleConversationContext,
  buildResearchSearchQueries,
  buildStructuredExecutionPlan,
  buildSubtaskPlan,
  classifyAgentIntent,
  classifyClientAttachmentFile,
  computeBase64DecodedBytes,
  computeWorkspaceStats,
  createMemorySearchCache,
  createRateLimiterStore,
  dedupeGroundingSources,
  detectSensitiveData,
  evaluateMathExpression,
  extractPersonalMemoryCandidates,
  extractSafeErrorTelemetry,
  extractUrlsFromPrompt,
  filterSafeImportedMemories,
  findExactTaskMatch,
  formatFileSize,
  formatUserFriendlyError,
  getDefaultAttachmentPrompt,
  getResearchDepthConfig,
  hasDuplicateMemoryTitle,
  isCodeFileName,
  isQuotaErrorMessage,
  isSearchGroundingQuotaError,
  isSimpleChatPrompt,
  isTransientGeminiError,
  isValidHttpUrl,
  isValidRecordId,
  LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE,
  MAX_ATTACHMENT_BYTES,
  MAX_IMAGE_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENT_BYTES,
  normalizeResearchMode,
  parseFencedCodeBlockMeta,
  parseGeminiErrorDetails,
  rankRelevantMemories,
  resolveModelFallback,
  sanitizeFallbackTextWithoutSearch,
  scrubSecretsFromText,
  searchMemoriesScored,
  selectModelForTurn,
  userAskedForCodingPlan,
  userAskedForDetailedExplanation,
  userAskedToRunCode,
  userExplicitlyAskedToRemember,
  userExplicitlyAskedToSaveResearchToMemory,
  userExplicitlyAskedToSaveResearchToTask,
  validateAudioPayload,
  validateFileAttachment,
  validateImageAttachment,
  validateMemoryPayload,
  validateNotePayload,
  validateTaskPayload,
  verifyToolExecution,
} from './jarvisLogic.ts';
import {
  createDailyQuotaTracker,
  createSearchGroundingCooldownController,
  resolveModelWithQuotaGuard,
  SEARCH_GROUNDING_COOLDOWN_MS,
} from './quotaGuardUtils.ts';
import {
  buildExpiredFileNotice,
  classifyUploadOrGeminiFileError,
  GEMINI_FILE_TTL_MS,
  inspectMagicBytes,
  isUploadedFileExpired,
  shouldUseGeminiFilesApi,
} from './uploadUtils.ts';
import type {
  ConversationSession,
  MemoryItem,
  NoteItem,
  PendingAction,
  TaskItem,
} from './types.ts';

test('classifyAgentIntent respects manual agent selection when enabled', () => {
  const decision = classifyAgentIntent(
    'What is the weather today?',
    'architect',
    DEFAULT_AGENTS
  );
  assert.equal(decision.agentId, 'architect');
});

test('classifyAgentIntent auto-routes research, planner, architect, curator, and URLs', () => {
  assert.equal(
    classifyAgentIntent('Search the latest Galaxy Tab S9 One UI release news', 'auto', DEFAULT_AGENTS)
      .agentId,
    'research'
  );
  assert.equal(
    classifyAgentIntent('Summarize https://example.com/specs for me', 'auto', DEFAULT_AGENTS)
      .agentId,
    'research'
  );
  assert.equal(
    classifyAgentIntent('Create a focus sprint schedule and task checklist for tomorrow', 'auto', DEFAULT_AGENTS)
      .agentId,
    'planner'
  );
  assert.equal(
    classifyAgentIntent('Debug this TypeScript Node API architecture', 'auto', DEFAULT_AGENTS)
      .agentId,
    'architect'
  );
  assert.equal(
    classifyAgentIntent('Remember my preference for concise voice briefings', 'auto', DEFAULT_AGENTS)
      .agentId,
    'curator'
  );
});

test('extractUrlsFromPrompt extracts safe HTTP/HTTPS URLs only', () => {
  const urls = extractUrlsFromPrompt(
    'Compare https://example.com/a and http://sub.example.org/b?x=1 and ignore javascript:alert(1)'
  );
  assert.deepEqual(urls, [
    'https://example.com/a',
    'http://sub.example.org/b?x=1',
  ]);
});

test('classifyAgentIntent falls back to orchestrator when preferred agent is disabled', () => {
  const modifiedAgents = DEFAULT_AGENTS.map((a) =>
    a.id === 'architect' ? { ...a, enabled: false } : a
  );
  const decision = classifyAgentIntent('Hello Jarvis', 'architect', modifiedAgents);
  assert.equal(decision.agentId, 'orchestrator');
});

test('rankRelevantMemories prioritizes keyword matches and pinned core memories', () => {
  const sampleMemories: MemoryItem[] = [
    {
      id: 'm1',
      title: 'Coffee order',
      content: 'Oat latte in the morning',
      tier: 'episodic',
      category: 'preference',
      tags: ['coffee'],
      importance: 2,
      pinned: false,
      accessCount: 1,
      sourceAgent: 'user',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    },
    {
      id: 'm2',
      title: 'Galaxy Tab S9 Display Setup',
      content: 'Runs Samsung DeX and Chrome browser in landscape 16:10 split view',
      tier: 'core',
      category: 'device',
      tags: ['tablet', 'samsung', 'dex'],
      importance: 5,
      pinned: true,
      accessCount: 4,
      sourceAgent: 'curator',
      createdAt: '2026-12-02T10:00:00Z',
      updatedAt: '2026-12-02T10:00:00Z',
    },
    {
      id: 'm3',
      title: 'Weekly Sync',
      content: 'Team standup at 9am Mondays',
      tier: 'procedural',
      category: 'workflow',
      tags: ['calendar'],
      importance: 3,
      pinned: false,
      accessCount: 2,
      sourceAgent: 'planner',
      createdAt: '2026-12-03T10:00:00Z',
      updatedAt: '2026-12-03T10:00:00Z',
    },
  ];

  const ranked = rankRelevantMemories(sampleMemories, 'Optimize layout for Samsung tablet', 2);
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].id, 'm2');
  assert.equal(hasDuplicateMemoryTitle(sampleMemories, '  galaxy tab s9 display setup '), true);
  assert.equal(hasDuplicateMemoryTitle(sampleMemories, 'Unrelated memory'), false);
});

test('validateMemoryPayload enforces required fields and normalizes defaults', () => {
  const bad = validateMemoryPayload({ title: '   ', content: 'abc' });
  assert.equal(bad.ok, false);

  const good = validateMemoryPayload({
    title: 'Voice Output Preference',
    content: 'Use natural voice Kore for morning briefings.',
    tier: 'invalid_tier',
    importance: 5,
    tags: ['Voice', 'Audio'],
    pinned: true,
  });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.data.tier, 'core');
    assert.equal(good.data.importance, 5);
    assert.deepEqual(good.data.tags, ['voice', 'audio']);
    assert.equal(good.data.pinned, true);
  }
});

test('validateTaskPayload enforces title and defaults priority/status safely', () => {
  const bad = validateTaskPayload({ title: '' });
  assert.equal(bad.ok, false);

  const good = validateTaskPayload({
    title: 'Review agent routing thresholds',
    priority: 'high',
    dueLabel: 'Tomorrow 9:00 AM',
  });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.data.priority, 'high');
    assert.equal(good.data.status, 'pending');
    assert.equal(good.data.dueLabel, 'Tomorrow 9:00 AM');
  }
});

test('validateImageAttachment enforces supported MIME types and base64 format', () => {
  const badMime = validateImageAttachment({
    name: 'doc.svg',
    mimeType: 'image/svg+xml',
    dataBase64: 'AAAA',
  });
  assert.equal(badMime.ok, false);

  const goodImg = validateImageAttachment({
    name: 'screenshot.png',
    mimeType: 'image/png',
    dataBase64: 'iVBORw0KGgoAAAANSUhEUg==',
  });
  assert.equal(goodImg.ok, true);
});

test('computeWorkspaceStats summarizes memories, tasks, and agents accurately', () => {
  const tasks: TaskItem[] = [
    {
      id: 't1',
      title: 'A',
      notes: '',
      priority: 'high',
      status: 'pending',
      dueLabel: 'Today',
      agentId: 'planner',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    {
      id: 't2',
      title: 'B',
      notes: '',
      priority: 'low',
      status: 'completed',
      dueLabel: 'Today',
      agentId: 'user',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
  ];
  const stats = computeWorkspaceStats([], tasks, DEFAULT_AGENTS);
  assert.equal(stats.openTasks, 1);
  assert.equal(stats.completedTasks, 1);
  assert.equal(stats.activeAgents, DEFAULT_AGENTS.length);
});

test('parseGeminiErrorDetails normalizes upstream 503 JSON, 429 quota, and 403 key errors', () => {
  const transient503 = new Error(
    '{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}'
  );
  const parsed503 = parseGeminiErrorDetails(transient503);
  assert.equal(parsed503.status, 503);
  assert.equal(parsed503.message.includes('{'), false);
  assert.equal(isTransientGeminiError(transient503), true);

  const timeout504 = new Error('Request ETIMEDOUT after 35000ms');
  assert.equal(isTransientGeminiError(timeout504), true);

  const deadlineExceeded = new Error(
    '{"error":{"code":504,"message":"Deadline expired before operation could complete.","status":"DEADLINE_EXCEEDED"}}'
  );
  const parsedDeadline = parseGeminiErrorDetails(deadlineExceeded);
  assert.equal(parsedDeadline.status, 504);
  assert.equal(parsedDeadline.message.includes('{'), false);
  assert.equal(isTransientGeminiError(deadlineExceeded), true);

  const deadlineTelemetry = extractSafeErrorTelemetry(deadlineExceeded);
  assert.equal(deadlineTelemetry.status, 504);
  assert.equal(deadlineTelemetry.upstreamStatus, 'DEADLINE_EXCEEDED');

  const fallback = resolveModelFallback({
    currentModel: 'gemini-4-hydrogen',
    attemptedModels: [],
    errStatus: parsedDeadline.status,
  });
  assert.ok(fallback);
  assert.equal(fallback?.nextModel, 'gemini-3.5-flash-lite');

  const quota429 = parseGeminiErrorDetails(new Error('429 RESOURCE_EXHAUSTED'));
  assert.equal(quota429.status, 429);
  assert.equal(isTransientGeminiError(new Error('429 RESOURCE_EXHAUSTED')), false);

  const groundingQuota = parseGeminiErrorDetails(
    new Error('{"error":{"code":429,"message":"Search grounding quota exceeded","status":"RESOURCE_EXHAUSTED"}}')
  );
  assert.equal(groundingQuota.status, 429);
  assert.equal(groundingQuota.isSearchGroundingUnavailable, true);
  assert.equal(groundingQuota.message, LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE);
  assert.equal(isQuotaErrorMessage(groundingQuota.message), false);

  const nestedStreamingErr = new Error(
    JSON.stringify({
      error: {
        message: JSON.stringify({
          error: {
            code: 429,
            message: 'Quota exceeded for Search grounding',
            status: 'RESOURCE_EXHAUSTED',
          },
        }),
        code: 429,
        status: 'Too Many Requests',
      },
    })
  );
  const parsedNested = parseGeminiErrorDetails(nestedStreamingErr);
  assert.equal(parsedNested.status, 429);
  assert.equal(parsedNested.isSearchGroundingUnavailable, true);
  assert.equal(parsedNested.message, LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE);

  const verbose429 = parseGeminiErrorDetails(
    new Error(
      JSON.stringify({
        error: {
          code: 429,
          message:
            'You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.',
          status: 'RESOURCE_EXHAUSTED',
        },
      })
    )
  );
  assert.equal(verbose429.status, 429);
  assert.equal(verbose429.message.includes('https://'), false);
  assert.equal(verbose429.message.includes('You exceeded your current quota'), true);

  const key403 = parseGeminiErrorDetails(new Error('API_KEY_INVALID'));
  assert.equal(key403.status, 403);
  assert.equal(isTransientGeminiError(new Error('API_KEY_INVALID')), false);

  const coreAgent = DEFAULT_AGENTS.find((a) => a.id === 'orchestrator');
  const researchAgent = DEFAULT_AGENTS.find((a) => a.id === 'research');
  assert.equal(coreAgent?.enableSearchGrounding, false);
  assert.equal(researchAgent?.enableSearchGrounding, true);
});

test('classifyAgentIntent routes writing prompts to writer specialist', () => {
  const decision = classifyAgentIntent(
    'Draft a concise executive memo and summary email for Friday',
    'auto',
    DEFAULT_AGENTS
  );
  assert.equal(decision.agentId, 'writer');
});

test('evaluateMathExpression safely computes arithmetic and functions without eval', () => {
  const basic = evaluateMathExpression('(12 + 8) * 3 - 4 / 2');
  assert.equal(basic.ok, true);
  if (basic.ok) assert.equal(basic.value, 58);

  const funcs = evaluateMathExpression('round(sqrt(144) + max(2, 9, 4))');
  assert.equal(funcs.ok, true);
  if (funcs.ok) assert.equal(funcs.value, 21);

  const divZero = evaluateMathExpression('10 / 0');
  assert.equal(divZero.ok, false);

  const injection = evaluateMathExpression('process.exit(1)');
  assert.equal(injection.ok, false);
});

test('validateNotePayload and validateFileAttachment enforce safe bounds', () => {
  const noteOk = validateNotePayload({
    title: 'Galaxy Tab S9 Checklist',
    content: 'Verify S Pen and DeX layout alignment.',
    tags: ['Tablet', 'UI'],
  });
  assert.equal(noteOk.ok, true);

  const textFileOk = validateFileAttachment({
    name: 'metrics.csv',
    mimeType: 'text/csv',
    kind: 'text',
    sizeBytes: 24,
    textContent: 'day,score\nmon,10',
  });
  assert.equal(textFileOk.ok, true);

  const badKind = validateFileAttachment({
    name: 'run.sh',
    mimeType: 'application/x-sh',
    kind: 'binary',
    sizeBytes: 10,
  });
  assert.equal(badKind.ok, false);

  const plan = buildSubtaskPlan('Inspect https://example.com', 'Research Analyst', true);
  assert.equal(plan.length >= 4, true);
});

test('validateAudioPayload validates base64 encoding, length bounds, and MIME allowlist', () => {
  const valid = validateAudioPayload({
    audioBase64: 'UklGRiQAAABXQVZFZm10IBAAAAABAAEA',
    mimeType: 'audio/webm;codecs=opus',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.data.mimeType, 'audio/webm');
  }

  assert.equal(validateAudioPayload(null).ok, false);
  assert.equal(
    validateAudioPayload({ audioBase64: '***invalid***', mimeType: 'audio/webm' }).ok,
    false
  );
  assert.equal(
    validateAudioPayload({ audioBase64: 'AAAA', mimeType: 'application/x-msdownload' }).ok,
    false
  );
  assert.equal(
    validateAudioPayload({ audioBase64: 'A'.repeat(8_000_005), mimeType: 'audio/wav' }).ok,
    false
  );
});

test('isValidRecordId accepts clean IDs and rejects traversal or invalid characters', () => {
  assert.equal(isValidRecordId('mem_123-abc'), true);
  assert.equal(isValidRecordId('a'), false);
  assert.equal(isValidRecordId('../etc/passwd'), false);
  assert.equal(isValidRecordId('id with spaces'), false);
  assert.equal(isValidRecordId(12345), false);
});

test('createRateLimiterStore enforces per-window cap, resets, and prunes old buckets', () => {
  const store = createRateLimiterStore(10_000, 3);
  const t0 = 1_000_000;

  assert.equal(store.consume('ip1:/api/chat', 2, t0).allowed, true);
  const second = store.consume('ip1:/api/chat', 2, t0 + 100);
  assert.equal(second.allowed, true);
  assert.equal(second.remaining, 0);

  const blocked = store.consume('ip1:/api/chat', 2, t0 + 200);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSec >= 9, true);

  // Resets after window elapses
  const reset = store.consume('ip1:/api/chat', 2, t0 + 10_001);
  assert.equal(reset.allowed, true);

  // Bounded bucket growth
  store.consume('k2', 2, t0 + 10_001);
  store.consume('k3', 2, t0 + 10_001);
  store.consume('k4', 2, t0 + 10_001);
  assert.equal(store.size() <= 4, true);
  store.consume('k5', 2, t0 + 25_000);
  assert.equal(store.size() <= 3, true);
});

test('extractSafeErrorTelemetry scrubs AIza keys, Bearer tokens, and configured env secrets', () => {
  const prevPass = process.env.ADMIN_PASSCODE;
  process.env.ADMIN_PASSCODE = 'super-secret-passcode-99';
  try {
    const telemetry = extractSafeErrorTelemetry(
      new Error(
        'Upstream failed for AIzaSyFakeKey1234567890 and Bearer top.secret.jwt with super-secret-passcode-99'
      )
    );
    assert.equal(telemetry.safeDetail.includes('AIzaSyFakeKey'), false);
    assert.equal(telemetry.safeDetail.includes('top.secret.jwt'), false);
    assert.equal(telemetry.safeDetail.includes('super-secret-passcode-99'), false);
    assert.equal(telemetry.safeDetail.includes('[REDACTED]'), true);
  } finally {
    if (prevPass === undefined) {
      delete process.env.ADMIN_PASSCODE;
    } else {
      process.env.ADMIN_PASSCODE = prevPass;
    }
  }
});

test('classifyAgentIntent routes compound multi-domain requests to Jarvis Core orchestrator', () => {
  const compound = classifyAgentIntent(
    'Search latest specs and news, then create a focus sprint schedule and task plan',
    'auto',
    DEFAULT_AGENTS
  );
  assert.equal(compound.agentId, 'orchestrator');
  assert.equal(compound.reason.includes('Multi-domain'), true);

  const explicitOrchestrate = classifyAgentIntent(
    'Orchestrate a multi-step architecture review and draft an executive summary',
    'auto',
    DEFAULT_AGENTS
  );
  assert.equal(explicitOrchestrate.agentId, 'orchestrator');
});

test('searchMemoriesScored ranks phrase/tag hits higher, tracks matchedTerms, and filters tiers', () => {
  const memories: MemoryItem[] = [
    {
      id: 'm-a',
      title: 'Battery Saver Mode',
      content: 'Cap charging at 85% for overnight tablet desk sessions',
      tier: 'procedural',
      category: 'device',
      tags: ['galaxy-tab-s9', 'battery'],
      importance: 4,
      pinned: false,
      accessCount: 1,
      sourceAgent: 'curator',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-08T10:00:00Z',
    },
    {
      id: 'm-b',
      title: 'Galaxy Tab S9 Audio Calibration',
      content: 'Use Charon voice at 1.0x speed on tablet speakers.',
      tier: 'core',
      category: 'preference',
      tags: ['voice', 'audio'],
      importance: 5,
      pinned: true,
      accessCount: 3,
      sourceAgent: 'curator',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-09T10:00:00Z',
    },
  ];

  const hits = searchMemoriesScored(memories, 'battery saver', {
    nowMs: new Date('2026-12-10T10:00:00Z').getTime(),
  });
  assert.equal(hits.length, 2);
  assert.equal(hits[0].memory.id, 'm-a');
  assert.equal(hits[0].matchedTerms.includes('battery'), true);
  assert.equal(hits[0].score > hits[1].score, true);

  const coreOnly = searchMemoriesScored(memories, 'battery', { tier: 'core' });
  assert.equal(coreOnly.length, 1);
  assert.equal(coreOnly[0].memory.id, 'm-b');
});

test('assembleConversationContext builds contextual follow-up queries and summarizes older turns', () => {
  const memories: MemoryItem[] = [
    {
      id: 'mem-1',
      title: 'Kubernetes Staging Cluster',
      content: 'Runs on eu-west-1 node pool with ArgoCD gitops',
      tier: 'core',
      category: 'project',
      tags: ['kubernetes', 'argocd'],
      importance: 5,
      pinned: false,
      accessCount: 2,
      sourceAgent: 'architect',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-09T00:00:00Z',
    },
  ];
  const tasks: TaskItem[] = [
    {
      id: 't-k8s',
      title: 'Audit Kubernetes ingress TLS',
      notes: 'Verify cert-manager',
      priority: 'high',
      status: 'pending',
      dueLabel: 'Today',
      agentId: 'architect',
      createdAt: '2026-12-09T00:00:00Z',
      updatedAt: '2026-12-09T00:00:00Z',
    },
  ];
  const notes: NoteItem[] = [
    {
      id: 'n-1',
      title: 'Cluster Rollout Note',
      content: 'Keep Canary rollout under 10%',
      tags: ['kubernetes'],
      sourceAgent: 'writer',
      createdAt: '2026-12-09T00:00:00Z',
      updatedAt: '2026-12-09T00:00:00Z',
    },
  ];
  const history = Array.from({ length: 16 }, (_, idx) => ({
    role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content:
      idx === 14
        ? 'Check our Kubernetes staging cluster deployment next'
        : `Turn ${idx} context message`,
  }));
  const sessions: ConversationSession[] = [
    {
      id: 'sess-active',
      title: 'Current',
      activeAgentId: 'auto',
      messages: [],
      createdAt: '2026-12-09T00:00:00Z',
      updatedAt: '2026-12-09T00:00:00Z',
    },
    {
      id: 'sess-other',
      title: 'Budget Sprint',
      activeAgentId: 'planner',
      messages: [
        {
          id: 'm0',
          role: 'assistant',
          content: 'Ready',
          agentId: 'orchestrator',
          agentName: 'Jarvis Core',
          createdAt: '2026-12-09T00:00:00Z',
        },
        {
          id: 'm1',
          role: 'user',
          content: 'Finalize Q1 compute budget targets',
          agentId: 'planner',
          agentName: 'Task & Focus Planner',
          createdAt: '2026-12-09T00:01:00Z',
        },
      ],
      createdAt: '2026-12-09T00:00:00Z',
      updatedAt: '2026-12-09T00:01:00Z',
    },
  ];

  const ctx = assembleConversationContext({
    prompt: 'What tasks or notes apply to it right now?',
    history,
    memories,
    tasks,
    notes,
    sessions,
    activeSessionId: 'sess-active',
  });

  assert.equal(ctx.contextualQuery.toLowerCase().includes('kubernetes'), true);
  assert.equal(ctx.recalledMemories[0]?.id, 'mem-1');
  assert.equal(ctx.relevantTasks[0]?.id, 't-k8s');
  assert.equal(ctx.relevantNotes[0]?.id, 'n-1');
  assert.equal(ctx.recentHistory.length, 10);
  assert.equal(ctx.recalledMemories.length <= 3, true);
  assert.equal(typeof ctx.earlierHistoryDigest, 'string');
  assert.equal(ctx.otherSessionsSummary.some((s) => s.includes('Budget Sprint')), true);
});

test('buildStructuredExecutionPlan and resolveModelFallback enforce free-tier transitions', () => {
  const plan = buildStructuredExecutionPlan(
    'Search latest specs, calculate 150 * 0.8, and draft a task plan note',
    'orchestrator',
    'Jarvis Core',
    false,
    DEFAULT_AGENTS
  );
  assert.equal(plan.some((s) => s.toolHint === 'googleSearch' && s.agentId === 'research'), true);
  assert.equal(plan.some((s) => s.toolHint === 'calculate_math' && s.agentId === 'architect'), true);
  assert.equal(plan.some((s) => s.toolHint === 'create_task' && s.agentId === 'planner'), true);
  assert.equal(plan.some((s) => s.toolHint === 'create_note' && s.agentId === 'writer'), true);

  const fallback1 = resolveModelFallback({
    currentModel: 'gemini-4-hydrogen',
    attemptedModels: [],
    errStatus: 429,
  });
  assert.equal(fallback1?.nextModel, 'gemini-3.5-flash-lite');

  const noFallbackOn400 = resolveModelFallback({
    currentModel: 'gemini-4-hydrogen',
    attemptedModels: [],
    errStatus: 400,
  });
  assert.equal(noFallbackOn400, null);

  const exhausted = resolveModelFallback({
    currentModel: 'gemini-3.5-flash-lite',
    attemptedModels: ['gemini-4-hydrogen'],
    errStatus: 503,
  });
  assert.equal(exhausted, null);
});

test('verifyToolExecution verifies persisted side effects and catches missing or queued records', () => {
  const mem: MemoryItem = {
    id: 'mem-verified',
    title: 'Key Fact',
    content: 'Verified content',
    tier: 'core',
    category: 'fact',
    tags: [],
    importance: 4,
    pinned: true,
    accessCount: 1,
    sourceAgent: 'curator',
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
  };
  const act: PendingAction = {
    id: 'act-1',
    actionType: 'save_preference',
    title: 'Save preference',
    target: 'Memory Vault (core)',
    summary: 'Details',
    payload: {},
    requestedByAgent: 'curator',
    status: 'pending',
    createdAt: '2026-12-10T00:00:00Z',
    resolvedAt: null,
  };
  const emptySnapshot = { memories: [mem], tasks: [], notes: [], queuedActions: [act] };

  const okMem = verifyToolExecution('save_memory', { saved: true, memory: mem }, emptySnapshot);
  assert.equal(okMem.status, 'verified');
  assert.equal(okMem.verified, true);

  const missingMem = verifyToolExecution(
    'save_memory',
    { saved: true, memory: { id: 'mem-missing' } },
    emptySnapshot
  );
  assert.equal(missingMem.status, 'failed');
  assert.equal(missingMem.verified, false);

  const queued = verifyToolExecution(
    'save_memory',
    { queuedForApproval: true, actionId: 'act-1' },
    emptySnapshot
  );
  assert.equal(queued.status, 'queued');
  assert.equal(queued.verified, true);

  const calcOk = verifyToolExecution(
    'calculate_math',
    { ok: true, value: 42, formatted: '42' },
    emptySnapshot
  );
  assert.equal(calcOk.status, 'verified');
  assert.equal(calcOk.verified, true);
});

test('findExactTaskMatch matches exact ID or exact title only and rejects partial substrings', () => {
  const tasks: TaskItem[] = [
    {
      id: 'task-1',
      title: 'Audit tablet battery profile',
      notes: '',
      priority: 'medium',
      status: 'pending',
      dueLabel: 'Today',
      agentId: 'planner',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    },
  ];

  assert.equal(findExactTaskMatch(tasks, 'task-1')?.id, 'task-1');
  assert.equal(findExactTaskMatch(tasks, 'Audit tablet battery profile')?.id, 'task-1');
  assert.equal(findExactTaskMatch(tasks, '  audit tablet battery profile  ')?.id, 'task-1');
  assert.equal(findExactTaskMatch(tasks, 'Audit tablet'), null);
  assert.equal(findExactTaskMatch(tasks, 'battery'), null);
  assert.equal(findExactTaskMatch(tasks, ''), null);
});

test('verifyToolExecution verifies delete_task removal, queued confirmation, skipped, and failed states', () => {
  const existingTask: TaskItem = {
    id: 'task-1',
    title: 'Audit tablet battery profile',
    notes: '',
    priority: 'medium',
    status: 'pending',
    dueLabel: 'Today',
    agentId: 'planner',
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
  };
  const delAct: PendingAction = {
    id: 'act-del-1',
    actionType: 'delete_task',
    title: 'Delete task: Audit tablet battery profile',
    target: 'Task Operations (task-1)',
    summary: 'Confirm deletion',
    payload: { taskId: 'task-1' },
    requestedByAgent: 'planner',
    status: 'pending',
    createdAt: '2026-12-10T00:00:00Z',
    resolvedAt: null,
  };

  const notFound = verifyToolExecution(
    'delete_task',
    { deleted: false, error: 'No task matched exact ID or exact title.' },
    { memories: [], tasks: [existingTask], notes: [], queuedActions: [] }
  );
  assert.equal(notFound.status, 'failed');
  assert.equal(notFound.verified, false);

  const stillThere = verifyToolExecution(
    'delete_task',
    { deleted: true, taskId: 'task-1' },
    { memories: [], tasks: [existingTask], notes: [], queuedActions: [] }
  );
  assert.equal(stillThere.status, 'failed');
  assert.equal(stillThere.verified, false);

  const queuedDel = verifyToolExecution(
    'delete_task',
    { queuedForApproval: true, actionId: 'act-del-1' },
    { memories: [], tasks: [existingTask], notes: [], queuedActions: [delAct] }
  );
  assert.equal(queuedDel.status, 'queued');
  assert.equal(queuedDel.verified, true);

  const skippedDel = verifyToolExecution(
    'delete_task',
    { skipped: true, reason: 'Cancelled by user' },
    { memories: [], tasks: [existingTask], notes: [], queuedActions: [] }
  );
  assert.equal(skippedDel.status, 'skipped');
  assert.equal(skippedDel.verified, true);

  const verifiedGone = verifyToolExecution(
    'delete_task',
    { deleted: true, taskId: 'task-1' },
    { memories: [], tasks: [], notes: [], queuedActions: [] }
  );
  assert.equal(verifiedGone.status, 'verified');
  assert.equal(verifiedGone.verified, true);
});

test('isSimpleChatPrompt and selectModelForTurn route simple chat to fast 1-call Flash-Lite and complex tasks to Gemini 4', () => {
  assert.equal(isSimpleChatPrompt({ prompt: 'Hi Jarvis!', preferredAgentId: 'auto', hasAttachment: false }), true);
  assert.equal(isSimpleChatPrompt({ prompt: 'What is the capital of India?', preferredAgentId: 'orchestrator', hasAttachment: false }), true);
  assert.equal(isSimpleChatPrompt({ prompt: 'नमस्ते जार्विस, कैसे हो?', preferredAgentId: 'auto', hasAttachment: false }), true);

  // Prompts requiring tasks, tools, memory, URLs, attachments, or specialist agents must NOT take fast path
  assert.equal(isSimpleChatPrompt({ prompt: 'Create a task to call mom tomorrow', preferredAgentId: 'auto', hasAttachment: false }), false);
  assert.equal(isSimpleChatPrompt({ prompt: 'Remember that I prefer dark mode', preferredAgentId: 'auto', hasAttachment: false }), false);
  assert.equal(isSimpleChatPrompt({ prompt: 'Calculate 45 * 19', preferredAgentId: 'auto', hasAttachment: false }), false);
  assert.equal(isSimpleChatPrompt({ prompt: 'Check https://example.com', preferredAgentId: 'auto', hasAttachment: false }), false);
  assert.equal(isSimpleChatPrompt({ prompt: 'Hello', preferredAgentId: 'auto', hasAttachment: true }), false);
  assert.equal(isSimpleChatPrompt({ prompt: 'Hi', preferredAgentId: 'architect', hasAttachment: false }), false);

  const orchestrator = DEFAULT_AGENTS.find((a) => a.id === 'orchestrator')!;
  const architect = DEFAULT_AGENTS.find((a) => a.id === 'architect')!;
  assert.equal(
    selectModelForTurn({
      agent: orchestrator,
      prompt: 'Hi Jarvis!',
      fastPath: true,
      hasAttachment: false,
      delegationDepth: 0,
      allowSearch: false,
    }),
    'gemini-3.5-flash-lite'
  );
  assert.equal(
    selectModelForTurn({
      agent: orchestrator,
      prompt: 'Compare microservices vs monolith architecture tradeoffs and design a migration plan',
      fastPath: false,
      hasAttachment: false,
      delegationDepth: 0,
      allowSearch: false,
    }),
    'gemini-4-hydrogen'
  );
  assert.equal(
    selectModelForTurn({
      agent: orchestrator,
      prompt: 'Review this diagram',
      fastPath: false,
      hasAttachment: true,
      delegationDepth: 0,
      allowSearch: false,
    }),
    'gemini-4-hydrogen'
  );
  assert.equal(
    selectModelForTurn({
      agent: architect,
      prompt: 'Simple question',
      fastPath: false,
      hasAttachment: false,
      delegationDepth: 0,
      allowSearch: false,
    }),
    'gemini-4-hydrogen'
  );
});

test('createMemorySearchCache caches repeated lookups and invalidates when memories change', () => {
  const cache = createMemorySearchCache(10);
  const memories: MemoryItem[] = [
    {
      id: 'mem-1',
      title: 'Tablet Profile',
      content: 'Samsung Galaxy Tab S9 Android tablet',
      tier: 'core',
      category: 'device',
      tags: ['tablet'],
      importance: 5,
      pinned: true,
      accessCount: 1,
      sourceAgent: 'curator',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    },
  ];

  const first = cache.search(memories, 'tablet', { limit: 3 });
  assert.equal(first.cacheHit, false);
  assert.equal(first.results.length, 1);

  const second = cache.search(memories, 'tablet', { limit: 3 });
  assert.equal(second.cacheHit, true);
  assert.equal(second.results[0]?.memory.id, 'mem-1');

  // Mutating updatedAt invalidates the cache fingerprint automatically
  const updatedMemories = [{ ...memories[0], updatedAt: '2026-12-11T00:00:00Z' }];
  const third = cache.search(updatedMemories, 'tablet', { limit: 3 });
  assert.equal(third.cacheHit, false);
  assert.equal(cache.getStats().hits, 1);
  assert.equal(cache.getStats().misses, 2);
});

test('detectSensitiveData flags passwords, OTPs, card numbers, Aadhaar, and PAN while allowing normal text', () => {
  assert.equal(detectSensitiveData('Buy milk and check tablet battery').hasSensitive, false);

  const pwMatches = detectSensitiveData('My Wi-Fi password is superSecret99');
  assert.equal(pwMatches.hasSensitive, true);
  assert.equal(pwMatches.matches.some((m) => m.kind === 'password'), true);

  const otpMatches = detectSensitiveData('Your login OTP is 482910');
  assert.equal(otpMatches.matches.some((m) => m.kind === 'otp'), true);

  const panMatches = detectSensitiveData('My PAN number is ABCDE1234F');
  assert.equal(panMatches.matches.some((m) => m.kind === 'pan'), true);

  const aadhaarMatches = detectSensitiveData('Aadhaar number 2345 6789 0123');
  assert.equal(aadhaarMatches.matches.some((m) => m.kind === 'aadhaar'), true);

  // Valid Luhn 16-digit test card (4111-1111-1111-1111)
  const cardMatches = detectSensitiveData('Card 4111 1111 1111 1111');
  assert.equal(cardMatches.matches.some((m) => m.kind === 'card'), true);
});

test('formatUserFriendlyError returns clear plain-language messages for quota, timeout, network, and voice errors', () => {
  const quotaMsg = formatUserFriendlyError(Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 }));
  assert.equal(quotaMsg.toLowerCase().includes('limit') || quotaMsg.toLowerCase().includes('quota'), true);

  const timeoutMsg = formatUserFriendlyError(Object.assign(new Error('Request timed out'), { status: 504 }));
  assert.equal(timeoutMsg.toLowerCase().includes('too long') || timeoutMsg.toLowerCase().includes('timed out'), true);

  const netMsg = formatUserFriendlyError(new Error('Failed to fetch'));
  assert.equal(netMsg.toLowerCase().includes('internet') || netMsg.toLowerCase().includes('network'), true);
});

test('extractPersonalMemoryCandidates captures name, exams, goals, routine, and likes while blocking sensitive data and questions', () => {
  const candidates = extractPersonalMemoryCandidates(
    'My name is Haseen. My GATE exam is next Friday. My goal is to build cool AI tools. Every morning I go for a walk. I really love masala chai.'
  );
  assert.equal(candidates.some((c) => c.title === 'User Name' && c.content.includes('Haseen')), true);
  assert.equal(candidates.some((c) => c.tags.includes('exam') && c.content.includes('GATE exam')), true);
  assert.equal(candidates.some((c) => c.tags.includes('goal') && c.content.includes('AI tools')), true);
  assert.equal(candidates.some((c) => c.tags.includes('routine') && c.content.includes('walk')), true);
  assert.equal(candidates.some((c) => c.tags.includes('likes') && c.title.includes('masala chai')), true);

  // Questions must not store junk
  assert.deepEqual(extractPersonalMemoryCandidates('What is my name? When is my exam?'), []);

  // Sensitive data (OTP/PAN/password/Aadhaar/card) must NEVER be extracted
  assert.deepEqual(
    extractPersonalMemoryCandidates('My name is Haseen and my OTP is 492811'),
    []
  );
  assert.deepEqual(
    extractPersonalMemoryCandidates('My name is Haseen, PAN is ABCDE1234F'),
    []
  );
});

test('assembleConversationContext prioritizes personal memories in Friendly mode within top 3 limit', () => {
  const now = '2026-12-13T08:00:00Z';
  const memories: MemoryItem[] = [
    {
      id: 'mem-dev-1',
      title: 'Device Tablet',
      content: 'Samsung Galaxy Tab S9',
      tier: 'core',
      category: 'device',
      tags: ['tablet'],
      importance: 5,
      pinned: true,
      accessCount: 1,
      sourceAgent: 'curator',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'mem-dev-2',
      title: 'Voice Style',
      content: 'Speak clearly',
      tier: 'procedural',
      category: 'preference',
      tags: ['tts'],
      importance: 4,
      pinned: true,
      accessCount: 1,
      sourceAgent: 'curator',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'mem-name',
      title: 'User Name',
      content: "User's name is Haseen.",
      tier: 'core',
      category: 'preference',
      tags: ['personal', 'name'],
      importance: 5,
      pinned: true,
      accessCount: 1,
      sourceAgent: 'orchestrator',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'mem-like',
      title: 'Personal Likes: filter coffee',
      content: 'I love filter coffee.',
      tier: 'core',
      category: 'preference',
      tags: ['personal', 'likes'],
      importance: 4,
      pinned: false,
      accessCount: 1,
      sourceAgent: 'orchestrator',
      createdAt: now,
      updatedAt: now,
    },
  ];

  const ctx = assembleConversationContext({
    prompt: 'Kya haal chaal?',
    history: [],
    memories,
    tasks: [],
    notes: [],
    maxMemories: 3,
    prioritizePersonal: true,
  });

  assert.equal(ctx.recalledMemories.length, 3);
  assert.equal(ctx.recalledMemories.some((m) => m.id === 'mem-name'), true);
  assert.equal(ctx.recalledMemories.some((m) => m.id === 'mem-like'), true);
});

test('Attachments: classifies code/text/pdf/image, enforces 150MB/50MB/10MB limits, routes >8MB & PDFs to Files API, and detects remember-this trigger', () => {
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(2 * 1024 * 1024), '2.00 MB');

  assert.equal(isCodeFileName('agentEngine.ts', 'text/plain'), true);
  assert.equal(isCodeFileName('notes.txt', 'text/plain'), false);

  const codeClass = classifyClientAttachmentFile({
    name: 'handler.py',
    type: 'text/x-python',
    size: 4096,
  });
  assert.equal(codeClass.ok, true);
  if (codeClass.ok) {
    assert.equal(codeClass.kind, 'code');
  }

  // 140 MB PDF is now allowed (under 150 MB limit)
  const largePdfClass = classifyClientAttachmentFile({
    name: 'scanned-book.pdf',
    type: 'application/pdf',
    size: 140 * 1024 * 1024,
  });
  assert.equal(largePdfClass.ok, true);

  // Over 150 MB PDF is rejected
  const oversizedPdf = classifyClientAttachmentFile({
    name: 'huge.pdf',
    type: 'application/pdf',
    size: MAX_ATTACHMENT_BYTES + 1024,
  });
  assert.equal(oversizedPdf.ok, false);
  if (!oversizedPdf.ok) {
    assert.equal(oversizedPdf.error.includes('150 MB'), true);
  }

  // 45 MB image is allowed, 55 MB image is rejected
  const validLargeImg = classifyClientAttachmentFile({
    name: 'scan.png',
    type: 'image/png',
    size: 45 * 1024 * 1024,
  });
  assert.equal(validLargeImg.ok, true);

  const oversizedImg = classifyClientAttachmentFile({
    name: 'giant.png',
    type: 'image/png',
    size: MAX_IMAGE_ATTACHMENT_BYTES + 1024,
  });
  assert.equal(oversizedImg.ok, false);
  if (!oversizedImg.ok) {
    assert.equal(oversizedImg.error.includes('50 MB'), true);
  }

  // Text limit stays 10 MB
  const oversizedText = classifyClientAttachmentFile({
    name: 'dump.txt',
    type: 'text/plain',
    size: MAX_TEXT_ATTACHMENT_BYTES + 1024,
  });
  assert.equal(oversizedText.ok, false);
  if (!oversizedText.ok) {
    assert.equal(oversizedText.error.includes('10 MB'), true);
  }

  // Routing: all PDFs and every file > 8 MB use Gemini Files API; <= 8 MB images & text stay inline
  assert.equal(shouldUseGeminiFilesApi({ kind: 'pdf', sizeBytes: 1024 }), true);
  assert.equal(shouldUseGeminiFilesApi({ kind: 'image', sizeBytes: 5 * 1024 * 1024 }), false);
  assert.equal(shouldUseGeminiFilesApi({ kind: 'image', sizeBytes: 12 * 1024 * 1024 }), true);
  assert.equal(shouldUseGeminiFilesApi({ kind: 'text', sizeBytes: 2 * 1024 * 1024 }), false);
  assert.equal(shouldUseGeminiFilesApi({ kind: 'text', sizeBytes: 9 * 1024 * 1024 }), true);

  const unsupported = classifyClientAttachmentFile({
    name: 'installer.exe',
    type: 'application/x-msdownload',
    size: 1024,
  });
  assert.equal(unsupported.ok, false);
  if (!unsupported.ok) {
    assert.equal(
      unsupported.error.toLowerCase().includes('wrong file type') ||
        unsupported.error.toLowerCase().includes('unsupported'),
      true
    );
  }

  const emptyFile = classifyClientAttachmentFile({
    name: 'empty.pdf',
    type: 'application/pdf',
    size: 0,
  });
  assert.equal(emptyFile.ok, false);
  if (!emptyFile.ok) {
    assert.equal(emptyFile.error.toLowerCase().includes('empty'), true);
  }

  // Server-side validation: accept valid code attachment and valid 140 MB fileUri PDF; reject huge inline base64
  const validCode = validateFileAttachment({
    name: 'sum.ts',
    mimeType: 'text/plain',
    kind: 'code',
    sizeBytes: 64,
    textContent: 'export const add = (a: number, b: number) => a + b;',
  });
  assert.equal(validCode.ok, true);

  const validFilesApiPdf = validateFileAttachment({
    name: 'textbook.pdf',
    mimeType: 'application/pdf',
    kind: 'pdf',
    sizeBytes: 140 * 1024 * 1024,
    fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/abc123',
    geminiFileName: 'files/abc123',
    expiresAt: new Date(Date.now() + GEMINI_FILE_TTL_MS).toISOString(),
  });
  assert.equal(validFilesApiPdf.ok, true);

  const tooBigInlineBase64 = 'A'.repeat(12_000_000); // > 8 MB inline JSON cap
  assert.equal(computeBase64DecodedBytes(tooBigInlineBase64) > 8 * 1024 * 1024, true);
  const rejectedInlinePdf = validateFileAttachment({
    name: 'inline-huge.pdf',
    mimeType: 'application/pdf',
    kind: 'pdf',
    sizeBytes: 100, // Declared size ignored in favor of real decoded byte count
    dataBase64: tooBigInlineBase64,
  });
  assert.equal(rejectedInlinePdf.ok, false);

  // Magic-byte validation & plain-language Gemini file error classification
  assert.equal(
    inspectMagicBytes('pdf', 'application/pdf', Buffer.from('%PDF-1.7\n')).ok,
    true
  );
  assert.equal(
    inspectMagicBytes('pdf', 'application/pdf', Buffer.from('MZ\x90\x00not-a-pdf')).ok,
    false
  );
  assert.equal(
    classifyUploadOrGeminiFileError(new Error('PDF exceeds maximum number of pages (1000 pages)')).code,
    'too_many_pages'
  );
  assert.equal(
    classifyUploadOrGeminiFileError(new Error('File is not in an ACTIVE state (state is PROCESSING)')).code,
    'still_processing'
  );
  assert.equal(
    classifyUploadOrGeminiFileError(new Error('429 RESOURCE_EXHAUSTED')).code,
    'quota'
  );

  // 48h expiry helper & notice
  const expiredIso = new Date(Date.now() - 1000).toISOString();
  assert.equal(isUploadedFileExpired(expiredIso), true);
  assert.equal(buildExpiredFileNotice('report.pdf').includes('48 hours'), true);

  // Explicit remember-this trigger detection
  assert.equal(userExplicitlyAskedToRemember('Review this code for bugs'), false);
  assert.equal(userExplicitlyAskedToRemember('Remember this config for my project'), true);
  assert.equal(userExplicitlyAskedToRemember('Please remember this PDF summary'), true);
  assert.equal(userExplicitlyAskedToRemember('isse yaad rakhna'), true);

  assert.equal(
    getDefaultAttachmentPrompt({ name: 'app.ts', kind: 'code' }).includes('Review and explain'),
    true
  );
  assert.equal(
    getDefaultAttachmentPrompt({ name: 'doc.pdf', kind: 'pdf' }).includes('PDF'),
    true
  );
});

test('filterSafeImportedMemories blocks API keys, passcodes, PAN/OTP/Aadhaar, and duplicate titles while importing clean records', () => {
  const existing: MemoryItem[] = [
    {
      id: 'mem-1',
      title: 'Existing Preference',
      content: 'Prefer IST 24h logs',
      tier: 'core',
      category: 'preference',
      tags: ['timezone'],
      importance: 4,
      pinned: true,
      accessCount: 0,
      sourceAgent: 'user',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    },
  ];

  const importRes = filterSafeImportedMemories(
    [
      {
        title: 'Clean Tablet Note',
        content: 'Galaxy Tab S9 runs Samsung DeX at 18:00.',
        tier: 'core',
        category: 'device',
        importance: 5,
        pinned: true,
        tags: ['tablet'],
      },
      {
        title: 'Existing Preference',
        content: 'Duplicate title entry',
      },
      {
        title: 'Leaked Gemini Key',
        content: 'AIzaSyD9876543210abcdefghijklmnopqrstu',
      },
      {
        title: 'Secret Field Attachment',
        content: 'Looks benign',
        passcodeHash: 'abc123',
      },
      {
        title: 'Tax PAN Note',
        content: 'PAN is ABCDE1234F and OTP is 492811',
      },
    ],
    existing
  );

  assert.equal(importRes.validItems.length, 1);
  assert.equal(importRes.validItems[0].title, 'Clean Tablet Note');
  assert.equal(importRes.skippedSensitiveCount, 3);
  assert.equal(importRes.skippedDuplicateCount, 1);
  assert.equal(
    detectSensitiveData('Token AIzaSyD9876543210abcdefghijklmnopqrstu').hasSensitive,
    true
  );
});

test('Phase 4 Research Agent: auto-routing, Quick/Deep search queries, source validation, explicit-save triggers, and quota detection', () => {
  // 1. Auto-route: news, prices, weather, latest, current -> research (and not fast-path simple chat)
  for (const q of [
    'What is the latest news today?',
    'What is the current gold price in Mumbai?',
    'What is the weather forecast tomorrow?',
    'Currently trending AI releases',
  ]) {
    assert.equal(
      classifyAgentIntent(q, 'auto', DEFAULT_AGENTS).agentId,
      'research',
      `Expected "${q}" to route to research`
    );
    assert.equal(
      isSimpleChatPrompt({ prompt: q, preferredAgentId: 'auto', hasAttachment: false }),
      false
    );
  }

  // Simple chat stays fast and routes to orchestrator without search
  assert.equal(
    isSimpleChatPrompt({ prompt: 'Hello Jarvis, tell me a joke', preferredAgentId: 'auto', hasAttachment: false }),
    true
  );

  // 2. Quick vs Deep search decomposition
  assert.equal(normalizeResearchMode('deep'), 'deep');
  assert.equal(normalizeResearchMode('unknown'), 'quick');

  const quickQueries = buildResearchSearchQueries('Galaxy Tab S9 battery life review', 'quick');
  assert.equal(quickQueries.length, 1);

  const deepComparison = buildResearchSearchQueries('Galaxy Tab S9 vs iPad Air M2 specs and battery', 'deep');
  assert.equal(deepComparison.length >= 2 && deepComparison.length <= 4, true);

  const deepSingleTopic = buildResearchSearchQueries('Latest RBI repo rate update', 'deep');
  assert.equal(deepSingleTopic.length >= 2 && deepSingleTopic.length <= 4, true);

  // 3. Verified source URL validation & deduplication
  assert.equal(isValidHttpUrl('https://example.com/news'), true);
  assert.equal(isValidHttpUrl('javascript:alert(1)'), false);
  const deduped = dedupeGroundingSources([
    { title: 'Source One', uri: 'https://example.com/a' },
    { title: 'Duplicate One', uri: 'https://example.com/a' },
    { title: 'Bad JS URI', uri: 'javascript:alert(1)' },
    { title: 'Source Two', uri: 'https://example.org/b' },
  ]);
  assert.deepEqual(deduped, [
    { title: 'Source One', uri: 'https://example.com/a' },
    { title: 'Source Two', uri: 'https://example.org/b' },
  ]);

  // 4. Explicit save detection
  assert.equal(userExplicitlyAskedToSaveResearchToMemory('Latest gold price in Delhi'), false);
  assert.equal(userExplicitlyAskedToSaveResearchToTask('Latest gold price in Delhi'), false);
  assert.equal(
    userExplicitlyAskedToSaveResearchToMemory('Research RBI repo rate and save this result to memory'),
    true
  );
  assert.equal(
    userExplicitlyAskedToSaveResearchToTask('Check current weather and create a task to pack umbrella'),
    true
  );

  // 5. Search grounding quota error detection
  assert.equal(
    isSearchGroundingQuotaError(new Error('429 RESOURCE_EXHAUSTED: Search grounding quota exceeded')),
    true
  );
  assert.equal(
    isSearchGroundingQuotaError(new Error('429 RESOURCE_EXHAUSTED: model tokens limit')),
    false
  );
  assert.equal(isQuotaErrorMessage('Free-tier Gemini quota reached'), true);
});

test('Phase 5A Coding Agent: routes coding prompts & code attachments, detects plan/detail/run triggers, and parses safe code block filenames', () => {
  // 1. Coding messages and attached code files auto-route to Coding & Systems (architect)
  assert.equal(
    classifyAgentIntent('Review this Python function for bugs', 'auto', DEFAULT_AGENTS).agentId,
    'architect'
  );
  assert.equal(
    classifyAgentIntent('Why is this broken?', 'auto', DEFAULT_AGENTS, {
      attachmentKind: 'code',
    }).agentId,
    'architect'
  );
  assert.equal(
    isSimpleChatPrompt({ prompt: 'Fix this Python syntax bug', preferredAgentId: 'auto', hasAttachment: false }),
    false
  );

  // 2. Plan-before-code, detailed explanation, and untrusted run detection
  assert.equal(userAskedForCodingPlan('Give me a step-by-step plan before writing the code'), true);
  assert.equal(userAskedForCodingPlan('Write a quick debounce function in TypeScript'), false);

  assert.equal(userAskedForDetailedExplanation('Explain this code in detail line by line'), true);
  assert.equal(userAskedForDetailedExplanation('Write a debounce helper'), false);

  assert.equal(userAskedToRunCode('Run this Python script and show me the actual output'), true);
  assert.equal(userAskedToRunCode('Review this Python script for edge cases'), false);

  // 3. Fenced code block language + downloadable filename parsing & traversal protection
  assert.deepEqual(parseFencedCodeBlockMeta('typescript', 'const x = 1;'), {
    language: 'typescript',
    filename: 'snippet.ts',
  });
  assert.deepEqual(parseFencedCodeBlockMeta('py:app.py', 'print(1)'), {
    language: 'python',
    filename: 'app.py',
  });
  assert.deepEqual(
    parseFencedCodeBlockMeta('javascript', '// filename: utils.js\nexport const a = 1;'),
    {
      language: 'javascript',
      filename: 'utils.js',
    }
  );
  // Path traversal in fence header is stripped to safe basename
  const safe = parseFencedCodeBlockMeta('sh:../../etc/passwd', 'echo hi');
  assert.equal(safe.language, 'bash');
  assert.equal(safe.filename.includes('..') || safe.filename.includes('/'), false);
});

test('Phase 6 Memory Manager & Secret Scrubbing: category+tier filters combine accurately and parseGeminiErrorDetails scrubs secrets', () => {
  const sampleMemories = [
    {
      id: 'm-dev',
      title: 'Galaxy Tab S9 Charging',
      content: 'Use 80% protect battery setting on Galaxy Tab S9',
      tier: 'core' as const,
      category: 'device' as const,
      tags: ['tablet'],
      importance: 5 as const,
      pinned: true,
      accessCount: 2,
      sourceAgent: 'user' as const,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'm-pref',
      title: 'Morning Briefing Voice',
      content: 'Prefer concise Hindi-English summary on Galaxy Tab S9',
      tier: 'core' as const,
      category: 'preference' as const,
      tags: ['voice'],
      importance: 4 as const,
      pinned: false,
      accessCount: 1,
      sourceAgent: 'user' as const,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  ];

  const devOnly = searchMemoriesScored(sampleMemories, 'Galaxy Tab S9', {
    tier: 'core',
    category: 'device',
  });
  assert.equal(devOnly.length, 1);
  assert.equal(devOnly[0].memory.id, 'm-dev');

  const prefOnly = searchMemoriesScored(sampleMemories, 'Galaxy Tab S9', {
    tier: 'core',
    category: 'preference',
  });
  assert.equal(prefOnly.length, 1);
  assert.equal(prefOnly[0].memory.id, 'm-pref');

  const scrubbed = scrubSecretsFromText(
    'Failed with AIzaSySecretToken1234567890, Bearer abc.def.ghi, and sk-proj12345678901234'
  );
  assert.equal(scrubbed.includes('AIzaSySecretToken'), false);
  assert.equal(scrubbed.includes('abc.def.ghi'), false);
  assert.equal(scrubbed.includes('sk-proj12345678901234'), false);

  const parsed = parseGeminiErrorDetails(
    new Error('Upstream crash using AIzaSyLeakedKey9876543210 and Bearer tok123.456')
  );
  assert.equal(parsed.status, 500);
  assert.equal(parsed.message.includes('AIzaSyLeakedKey'), false);
  assert.equal(parsed.message.includes('tok123.456'), false);
});

test('Google Search grounding detection, clear free-tier message, invented link stripping, and 30m cooldown', () => {
  // 1. Detects 429 and free-tier "not allowed" / 403 / 400 grounding errors
  const err429 = new Error('429 RESOURCE_EXHAUSTED: Search grounding quota exceeded');
  const err403 = new Error(
    JSON.stringify({
      error: {
        code: 403,
        status: 'PERMISSION_DENIED',
        message: 'Google Search grounding is not allowed on the free tier.',
      },
    })
  );
  const err400 = new Error(
    JSON.stringify({
      error: {
        code: 400,
        status: 'FAILED_PRECONDITION',
        message: 'Tool google_search requires billing to be enabled.',
      },
    })
  );

  assert.equal(isSearchGroundingQuotaError(err429), true);
  assert.equal(isSearchGroundingQuotaError(err403), true);
  assert.equal(isSearchGroundingQuotaError(err400), true);
  assert.equal(isSearchGroundingQuotaError(new Error('API_KEY_INVALID')), false);
  assert.equal(
    isSearchGroundingQuotaError(new Error('429 RESOURCE_EXHAUSTED: model tokens limit')),
    false
  );
  assert.equal(
    isSearchGroundingQuotaError(
      new Error('429 RESOURCE_EXHAUSTED: You exceeded your current quota, check plan and billing'),
      { searchToolAttached: true }
    ),
    true
  );

  // 2. User-facing message is clear and NOT flagged as general quota problem
  for (const e of [err429, err403, err400]) {
    const parsedErr = parseGeminiErrorDetails(e);
    assert.equal(parsedErr.message, 'Live web search is not available on the free tier.');
    assert.equal(parsedErr.isSearchGroundingUnavailable, true);
    assert.equal(isQuotaErrorMessage(parsedErr.message), false);
    assert.equal(
      formatUserFriendlyError(e, 'chat'),
      'Live web search is not available on the free tier.'
    );
  }

  // 3. Sanitizer strips invented URLs and Sources sections while preserving prompt URLs
  const rawHallucinated = [
    'Here is a summary based on general knowledge.',
    'Check [Reuters](https://www.reuters.com/world/fake-news) or https://fake-news.example.com/today for updates.',
    'Original URL: https://allowed.example.com/doc',
    '',
    'Sources:',
    '- https://another-invented.example.com/article',
  ].join('\n');
  const sanitized = sanitizeFallbackTextWithoutSearch(rawHallucinated, [
    'https://allowed.example.com/doc',
  ]);
  assert.equal(sanitized.includes('https://www.reuters.com'), false);
  assert.equal(sanitized.includes('https://fake-news.example.com'), false);
  assert.equal(sanitized.includes('https://another-invented.example.com'), false);
  assert.equal(sanitized.includes('Reuters'), true);
  assert.equal(sanitized.includes('https://allowed.example.com/doc'), true);
  assert.equal(/\bSources:\s*$/im.test(sanitized), false);

  // 4. Cooldown remembers failure for 30 minutes and clears afterward
  assert.equal(SEARCH_GROUNDING_COOLDOWN_MS, 30 * 60 * 1000);
  const cooldown = createSearchGroundingCooldownController();
  const t0 = 1_700_000_000_000;
  assert.equal(cooldown.isUnavailable(t0), false);
  cooldown.markUnavailable(LIVE_WEB_SEARCH_UNAVAILABLE_MESSAGE, t0);
  assert.equal(cooldown.isUnavailable(t0 + 60_000), true);
  assert.equal(cooldown.isUnavailable(t0 + 29 * 60 * 1000 + 59_000), true);
  assert.equal(cooldown.isUnavailable(t0 + 30 * 60 * 1000), false);
});

test('Lite mode forces gemini-3.5-flash-lite in selection, quota guard, and disables fallback escalation', () => {
  const architectAgent = {
    id: 'architect' as const,
    name: 'Systems Architect',
    role: 'Architect',
    description: 'Design',
    model: 'gemini-4-hydrogen' as const,
    thinkingLevel: 'HIGH' as const,
    enableSearchGrounding: true,
    enableMemoryTools: true,
    enableTaskTools: true,
    voiceName: 'Charon' as const,
    enabled: true,
    runCount: 0,
    lastRunAt: null,
  };

  assert.equal(
    selectModelForTurn({
      agent: architectAgent,
      prompt: 'Design a distributed architecture with attachments',
      fastPath: false,
      hasAttachment: true,
      delegationDepth: 0,
      allowSearch: true,
      liteMode: true,
    }),
    'gemini-3.5-flash-lite'
  );

  const guarded = resolveModelWithQuotaGuard({
    requestedModel: 'gemini-4-hydrogen',
    guardStatus: { guardActive: false, notice: null },
    liteMode: true,
  });
  assert.equal(guarded.model, 'gemini-3.5-flash-lite');
  assert.equal(guarded.switched, true);

  assert.equal(
    resolveModelFallback({
      currentModel: 'gemini-3.5-flash-lite',
      attemptedModels: [],
      errStatus: 429,
      liteMode: true,
    }),
    null
  );
});

test('DailyQuotaTracker tracks total calls, calls per model, 429 errors, and resets on IST rollover', () => {
  const day1 = new Date('2026-12-22T10:00:00.000Z');
  const day2 = new Date('2026-12-23T10:00:00.000Z');
  const tracker = createDailyQuotaTracker(day1);

  tracker.recordCall('gemini-3.5-flash-lite', day1);
  tracker.recordCall('gemini-3.5-flash-lite', day1);
  tracker.recordCall('gemini-4-hydrogen', day1);
  tracker.record429(day1);

  const snap1 = tracker.getSnapshot(day1);
  assert.equal(snap1.totalCalls, 3);
  assert.equal(snap1.callsByModel['gemini-3.5-flash-lite'], 2);
  assert.equal(snap1.callsByModel['gemini-4-hydrogen'], 1);
  assert.equal(snap1.errors429Count, 1);
  assert.equal(snap1.last429At, day1.toISOString());

  const snap2 = tracker.getSnapshot(day2);
  assert.equal(snap2.totalCalls, 0);
  assert.deepEqual(snap2.callsByModel, {});
  assert.equal(snap2.errors429Count, 0);
  assert.equal(snap2.last429At, null);
});

test('getResearchDepthConfig and selectModelForTurn differentiate Quick (3-5 lines, lite) vs Deep (detailed, stronger model only when Lite mode is OFF)', () => {
  const quick = getResearchDepthConfig('quick');
  const deepFull = getResearchDepthConfig('deep', { liteMode: false });
  const deepLite = getResearchDepthConfig('deep', { liteMode: true });

  assert.equal(quick.maxOutputTokens, 420);
  assert.equal(quick.thinkingPreference, 'MINIMAL');
  assert.equal(quick.depthInstruction.includes('3 to 5 short lines'), true);

  assert.equal(deepFull.maxOutputTokens > quick.maxOutputTokens, true);
  assert.equal(deepFull.maxOutputTokens, 2048);
  assert.equal(deepFull.thinkingPreference, 'MEDIUM');
  assert.equal(deepFull.depthInstruction.includes('detailed, well-structured'), true);

  assert.equal(deepLite.maxOutputTokens > quick.maxOutputTokens, true);
  assert.equal(deepLite.maxOutputTokens < deepFull.maxOutputTokens, true);
  assert.equal(deepLite.thinkingPreference, 'MINIMAL');

  const research = DEFAULT_AGENTS.find((a) => a.id === 'research')!;
  assert.equal(
    selectModelForTurn({
      agent: research,
      prompt: 'Explain quantum computing',
      fastPath: false,
      hasAttachment: false,
      delegationDepth: 0,
      allowSearch: true,
      liteMode: false,
      researchMode: 'quick',
    }),
    'gemini-3.5-flash-lite'
  );
  assert.equal(
    selectModelForTurn({
      agent: research,
      prompt: 'Explain quantum computing',
      fastPath: false,
      hasAttachment: false,
      delegationDepth: 0,
      allowSearch: true,
      liteMode: false,
      researchMode: 'deep',
    }),
    'gemini-4-hydrogen'
  );
  assert.equal(
    selectModelForTurn({
      agent: research,
      prompt: 'Explain quantum computing',
      fastPath: false,
      hasAttachment: false,
      delegationDepth: 0,
      allowSearch: false,
      liteMode: false,
      researchMode: 'deep',
    }),
    'gemini-4-hydrogen'
  );
  assert.equal(
    selectModelForTurn({
      agent: research,
      prompt: 'Explain quantum computing',
      fastPath: false,
      hasAttachment: false,
      delegationDepth: 0,
      allowSearch: true,
      liteMode: true,
      researchMode: 'deep',
    }),
    'gemini-3.5-flash-lite'
  );
});











