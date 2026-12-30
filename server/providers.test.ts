import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_AGENTS } from '../src/shared/agents.ts';
import { DEFAULT_OPENROUTER_FREE_MODEL } from '../src/shared/providerUtils.ts';
import { createDailyQuotaTracker } from '../src/shared/quotaGuardUtils.ts';
import {
  runGroqFallbackTurn,
  runOpenRouterFallbackTurn,
} from './agentEngine.ts';
import type { GeminiClientLike } from './geminiClient.ts';
import { createGeminiProvider } from './providers/geminiProvider.ts';
import { createGroqProvider, DEFAULT_GROQ_MODEL } from './providers/groqProvider.ts';
import { createOpenRouterProvider } from './providers/openrouterProvider.ts';
import { createProviderRegistry } from './providers/registry.ts';
import {
  createClaudeProvider,
  createGrokProvider,
} from './providers/stubProviders.ts';

function makeMockGeminiClient(
  handler: (params: Record<string, unknown>) => Promise<{ text: string }>
): GeminiClientLike {
  return {
    models: {
      generateContent: handler as unknown as GeminiClientLike['models']['generateContent'],
      generateContentStream: async () => {
        throw new Error('not used');
      },
    },
  };
}

test('Gemini provider reports status, succeeds normally, and records 429 quota failures with fallback suggestions', async () => {
  const geminiTracker = createDailyQuotaTracker();
  let shouldFail429 = false;
  const gemini = createGeminiProvider({
    client: makeMockGeminiClient(async () => {
      if (shouldFail429) {
        const err = new Error('429 RESOURCE_EXHAUSTED: daily quota exceeded');
        throw err;
      }
      return { text: 'Hello from mocked Gemini' };
    }),
    isConfiguredFn: () => true,
    getModelFn: () => 'gemini-3.5-flash-lite',
    quotaTracker: geminiTracker,
  });

  const groq = createGroqProvider({
    getApiKey: () => 'gsk_mocked_test_key_1234567890',
    fetchFn: (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Hello from mocked Groq' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch,
  });

  const registry = createProviderRegistry([
    gemini,
    groq,
    createClaudeProvider({ getApiKey: () => '', isEnabled: () => false }),
    createGrokProvider({ getApiKey: () => '', isEnabled: () => false }),
  ]);

  const okRes = await registry.askProvider('gemini', { prompt: 'hi' });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.text, 'Hello from mocked Gemini');
  }
  assert.equal(geminiTracker.getSnapshot().totalCalls, 1);

  shouldFail429 = true;
  const failRes = await registry.askProvider('gemini', { prompt: 'hi again' });
  assert.equal(failRes.ok, false);
  if (!failRes.ok) {
    assert.equal(failRes.errorKind, 'quota');
    assert.deepEqual(failRes.suggestedFreeProviders, ['groq']);
  }
  assert.equal(geminiTracker.getSnapshot().errors429Count, 1);
  assert.equal(registry.getStatus('gemini')?.availability, 'quota_exhausted');
});

test('Groq mocked adapter handles connected success, rate limit, invalid key, network error, and never leaks API key', async () => {
  const secretKey = 'gsk_supersecret_mock_key_9876543210';

  const makeGroq = (fetchImpl: typeof fetch) =>
    createGroqProvider({
      getApiKey: () => secretKey,
      fetchFn: fetchImpl,
      quotaTracker: createDailyQuotaTracker(),
    });

  // 1. Success
  const groqOk = makeGroq(
    (async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: 'Groq answer' } }] }),
        { status: 200 }
      )) as typeof fetch
  );
  const ok = await groqOk.generateText({ prompt: 'test' });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.text, 'Groq answer');
  assert.equal(JSON.stringify(groqOk.getStatus()).includes(secretKey), false);

  // 2. Invalid key (401)
  const groqAuthFail = makeGroq(
    (async () =>
      new Response(
        JSON.stringify({ error: { message: `Invalid API key ${secretKey}` } }),
        { status: 401 }
      )) as typeof fetch
  );
  const authRes = await groqAuthFail.generateText({ prompt: 'test' });
  assert.equal(authRes.ok, false);
  if (!authRes.ok) {
    assert.equal(authRes.errorKind, 'auth');
    assert.equal(authRes.error.includes(secretKey), false);
  }
  assert.equal(JSON.stringify(groqAuthFail.getStatus()).includes(secretKey), false);

  // 3. Rate limit (429)
  const groq429 = makeGroq(
    (async () =>
      new Response(
        JSON.stringify({ error: { message: 'Rate limit exceeded' } }),
        { status: 429 }
      )) as typeof fetch
  );
  const rateRes = await groq429.generateText({ prompt: 'test' });
  assert.equal(rateRes.ok, false);
  if (!rateRes.ok) assert.equal(rateRes.errorKind, 'rate_limit');
  assert.equal(groq429.getStatus().quota?.errors429Count, 1);

  // 4. Network error
  const groqNetFail = makeGroq(
    (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch
  );
  const netRes = await groqNetFail.generateText({ prompt: 'test' });
  assert.equal(netRes.ok, false);
  if (!netRes.ok) assert.equal(netRes.errorKind, 'network');
});

test('Private Mode and unapproved attachments hard-block non-Gemini providers', async () => {
  let groqCalled = false;
  const groq = createGroqProvider({
    getApiKey: () => 'gsk_mock_key_1234567890abcdef',
    fetchFn: (async () => {
      groqCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch,
  });

  const registry = createProviderRegistry([
    groq,
    createClaudeProvider({ getApiKey: () => 'sk-ant-mock123456789012345', isEnabled: () => true }),
    createGrokProvider({ getApiKey: () => 'xai-mock123456789012345', isEnabled: () => true }),
  ]);

  const privGroq = await registry.askProvider('groq', {
    prompt: 'secret',
    privateMode: true,
  });
  assert.equal(privGroq.ok, false);
  if (!privGroq.ok) assert.equal(privGroq.errorKind, 'private_mode_blocked');
  assert.equal(groqCalled, false);

  const fileGroq = await registry.askProvider('groq', {
    prompt: 'read this file',
    hasAttachment: true,
    attachmentApproved: false,
  });
  assert.equal(fileGroq.ok, false);
  if (!fileGroq.ok) assert.equal(fileGroq.errorKind, 'private_mode_blocked');
  assert.equal(groqCalled, false);
});

test('Claude stays manual-only and Grok stays unavailable; paid APIs never run without enable flag and explicit approval', async () => {
  const claudeDefault = createClaudeProvider({
    getApiKey: () => '',
    isEnabled: () => false,
  });
  assert.equal(claudeDefault.getStatus().connected, false);
  assert.equal(claudeDefault.getStatus().availability, 'manual_only');
  assert.equal(claudeDefault.getStatus().supportsManualHandoff, true);
  const claudeDisabled = await claudeDefault.generateText({ prompt: 'hi' });
  assert.equal(claudeDisabled.ok, false);
  if (!claudeDisabled.ok) assert.equal(claudeDisabled.errorKind, 'disabled');

  const claudeEnabledNoApproval = createClaudeProvider({
    getApiKey: () => 'sk-ant-mock-key-123456789012345',
    isEnabled: () => true,
  });
  assert.equal(claudeEnabledNoApproval.getStatus().connected, false);
  const claudeNeedApproval = await claudeEnabledNoApproval.generateText({
    prompt: 'hi',
    paidUseApproved: false,
  });
  assert.equal(claudeNeedApproval.ok, false);
  if (!claudeNeedApproval.ok) {
    assert.equal(claudeNeedApproval.errorKind, 'paid_approval_required');
  }

  const grokDefault = createGrokProvider({
    getApiKey: () => '',
    isEnabled: () => false,
  });
  assert.equal(grokDefault.getStatus().connected, false);
  assert.equal(grokDefault.getStatus().availability, 'not_configured');
  const grokRes = await grokDefault.generateText({ prompt: 'research' });
  assert.equal(grokRes.ok, false);
  if (!grokRes.ok) {
    assert.equal(grokRes.errorKind, 'not_connected');
    assert.match(grokRes.error, /account/i);
    assert.match(grokRes.error, /XAI_API_KEY/);
  }
});

test('Unconfigured Groq reports not_connected cleanly and registry never exposes secret fields', async () => {
  const groq = createGroqProvider({ getApiKey: () => '' });
  const registry = createProviderRegistry([groq]);

  const res = await registry.askProvider('groq', { prompt: 'hello' });
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.errorKind, 'not_connected');

  const statusesJson = JSON.stringify(registry.listStatuses());
  assert.equal(/"apiKey"|"secret"|gsk_[0-9a-z]|sk-ant-|AIza[0-9a-z]|xai-[0-9a-z]/i.test(statusesJson), false);
});

test('runGroqFallbackTurn sends only current chat text, hard-blocks attachments, and enforces Private Mode button-only access', async () => {
  const recordedBodies: Array<{ model?: string; messages?: Array<{ role: string; content: string }> }> = [];
  const groq = createGroqProvider({
    getApiKey: () => 'gsk_mock_key_1234567890abcdef',
    fetchFn: (async (_url: string | URL | Request, init?: RequestInit) => {
      recordedBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(
        JSON.stringify({
          model: DEFAULT_GROQ_MODEL,
          choices: [{ message: { content: 'Answer from Groq text-only fallback.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  });
  const registry = createProviderRegistry([groq]);
  const agent = DEFAULT_AGENTS[0];

  // 1. Attachments always stay on Gemini and never reach Groq
  const attachBlocked = await runGroqFallbackTurn({
    registry,
    prompt: 'Summarize this PDF',
    agent,
    hasAttachment: true,
    privateMode: false,
    allowTextOnlyInPrivateMode: true,
  });
  assert.equal(attachBlocked.ok, false);
  if (!attachBlocked.ok) {
    assert.equal(attachBlocked.errorKind, 'private_mode_blocked');
  }
  assert.equal(recordedBodies.length, 0);

  // 2. Private Mode blocks automatic Groq fallback (when button consent flag is false)
  const privAutoBlocked = await runGroqFallbackTurn({
    registry,
    prompt: 'What is Newton second law?',
    agent,
    privateMode: true,
    hasAttachment: false,
    allowTextOnlyInPrivateMode: false,
    isAutoFallback: true,
  });
  assert.equal(privAutoBlocked.ok, false);
  if (!privAutoBlocked.ok) {
    assert.equal(privAutoBlocked.errorKind, 'private_mode_blocked');
  }
  assert.equal(recordedBodies.length, 0);

  // 3. Explicit manual Groq click works in standard mode and sends strictly current chat text
  const standardOk = await runGroqFallbackTurn({
    registry,
    prompt: 'Explain osmosis in 2 lines',
    agent,
    privateMode: false,
    hasAttachment: false,
    allowTextOnlyInPrivateMode: false,
  });
  assert.equal(standardOk.ok, true);
  if (standardOk.ok) {
    assert.equal(standardOk.turnResult.provider, 'groq');
    assert.equal(standardOk.turnResult.modelUsed, DEFAULT_GROQ_MODEL);
    assert.deepEqual(standardOk.turnResult.recalledMemoryIds, []);
    assert.deepEqual(standardOk.turnResult.sources, []);
    assert.equal(standardOk.turnResult.toolsUsed[0]?.name, 'provider_fallback_groq');
  }
  assert.equal(recordedBodies.length, 1);
  assert.equal(recordedBodies[0]?.model, DEFAULT_GROQ_MODEL);
  const sentMessages = recordedBodies[0]?.messages ?? [];
  assert.equal(sentMessages.length, 2);
  assert.equal(sentMessages[0]?.role, 'system');
  assert.equal(sentMessages[1]?.role, 'user');
  assert.equal(sentMessages[1]?.content, 'Explain osmosis in 2 lines');

  // 4. Explicit button click in Private Mode succeeds with strictly current chat text
  const privManualOk = await runGroqFallbackTurn({
    registry,
    prompt: 'Define entropy briefly',
    agent,
    privateMode: true,
    hasAttachment: false,
    allowTextOnlyInPrivateMode: true,
  });
  assert.equal(privManualOk.ok, true);
  assert.equal(recordedBodies.length, 2);
  assert.equal(recordedBodies[1]?.messages?.[1]?.content, 'Define entropy briefly');
});

test('OpenRouter provider loads only :free models, never calls paid models, blocks files and Private Mode, and shows exact answered model', async () => {
  const secretOrKey = 'sk-or-v1-mock1234567890abcdef123456';
  const recordedChatBodies: Array<{ model?: string; messages?: Array<{ role: string; content: string }> }> = [];
  let chatCalls = 0;

  const openrouter = createOpenRouterProvider({
    getApiKey: () => secretOrKey,
    fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
      const targetUrl = String(url);
      if (targetUrl.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'google/gemma-4-31b-it:free',
                name: 'Google: Gemma 4 31B (free)',
                context_length: 262144,
                pricing: { prompt: '0', completion: '0' },
              },
              {
                id: 'nvidia/nemotron-3.5-lightning:free',
                name: 'NVIDIA: Nemotron 3.5 Lightning (free)',
                context_length: 1000000,
                pricing: { prompt: '0', completion: '0' },
              },
              {
                id: 'openai/gpt-4o',
                name: 'OpenAI: GPT-4o',
                context_length: 128000,
                pricing: { prompt: '0.0000025', completion: '0.00001' },
              },
              {
                id: 'fake/paid-with-free-suffix:free',
                name: 'Paid Pretender',
                context_length: 32000,
                pricing: { prompt: '0.0001', completion: '0.0001' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      chatCalls += 1;
      recordedChatBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(
        JSON.stringify({
          model: 'nvidia/nemotron-3.5-lightning:free',
          choices: [
            {
              message: { content: 'Answer from OpenRouter free model.' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  });

  // 1. Live models catalog excludes paid models and keeps only :free zero-price models
  const catalog = await openrouter.fetchFreeModels({ forceRefresh: true });
  assert.equal(catalog.ok, true);
  assert.equal(catalog.models.length, 2);
  assert.equal(catalog.models.every((m) => m.id.endsWith(':free')), true);
  assert.equal(openrouter.isKnownPaidModel('openai/gpt-4o'), true);
  assert.equal(openrouter.isKnownPaidModel('fake/paid-with-free-suffix:free'), true);

  // Status never leaks OPENROUTER_API_KEY
  assert.equal(JSON.stringify(openrouter.getStatus()).includes(secretOrKey), false);

  const registry = createProviderRegistry([openrouter]);
  const agent = DEFAULT_AGENTS[0];

  // 2. Paid model or non-:free slug is NEVER called
  const paidAttempt = await runOpenRouterFallbackTurn({
    registry,
    prompt: 'Hello',
    model: 'openai/gpt-4o',
    agent,
    privateMode: false,
    hasAttachment: false,
  });
  assert.equal(paidAttempt.ok, false);
  if (!paidAttempt.ok) {
    assert.equal(paidAttempt.errorKind, 'paid_approval_required');
    assert.equal(paidAttempt.statusCode, 403);
  }
  const sneakyPaidAttempt = await openrouter.generateText({
    prompt: 'Hello',
    model: 'fake/paid-with-free-suffix:free',
  });
  assert.equal(sneakyPaidAttempt.ok, false);
  if (!sneakyPaidAttempt.ok) {
    assert.equal(sneakyPaidAttempt.errorKind, 'paid_approval_required');
  }
  assert.equal(chatCalls, 0);

  // 3. Private Mode sends NOTHING to OpenRouter (even with allowTextOnlyInPrivateMode)
  const privateBlocked = await runOpenRouterFallbackTurn({
    registry,
    prompt: 'Private note',
    model: DEFAULT_OPENROUTER_FREE_MODEL,
    agent,
    privateMode: true,
    hasAttachment: false,
  });
  assert.equal(privateBlocked.ok, false);
  if (!privateBlocked.ok) {
    assert.equal(privateBlocked.errorKind, 'private_mode_blocked');
  }
  const privateDirectBlocked = await registry.askProvider('openrouter', {
    prompt: 'Private note',
    model: DEFAULT_OPENROUTER_FREE_MODEL,
    privateMode: true,
    allowTextOnlyInPrivateMode: true,
  });
  assert.equal(privateDirectBlocked.ok, false);
  if (!privateDirectBlocked.ok) {
    assert.equal(privateDirectBlocked.errorKind, 'private_mode_blocked');
  }
  assert.equal(chatCalls, 0);

  // 4. Attachments/files are NEVER sent to OpenRouter
  const fileBlocked = await runOpenRouterFallbackTurn({
    registry,
    prompt: 'Analyze attached file',
    model: DEFAULT_OPENROUTER_FREE_MODEL,
    agent,
    privateMode: false,
    hasAttachment: true,
  });
  assert.equal(fileBlocked.ok, false);
  if (!fileBlocked.ok) {
    assert.equal(fileBlocked.errorKind, 'private_mode_blocked');
  }
  assert.equal(chatCalls, 0);

  // 5. Valid :free model runs with strictly current chat text and reports answered model
  const okRes = await runOpenRouterFallbackTurn({
    registry,
    prompt: 'Explain capillary action in 2 lines',
    model: 'nvidia/nemotron-3.5-lightning:free',
    agent,
    privateMode: false,
    hasAttachment: false,
  });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.turnResult.provider, 'openrouter');
    assert.equal(okRes.turnResult.modelUsed, 'nvidia/nemotron-3.5-lightning:free');
    assert.deepEqual(okRes.turnResult.recalledMemoryIds, []);
    assert.deepEqual(okRes.turnResult.sources, []);
    assert.equal(
      okRes.turnResult.toolsUsed[0]?.name,
      'provider_fallback_openrouter'
    );
  }
  assert.equal(chatCalls, 1);
  assert.equal(recordedChatBodies[0]?.model, 'nvidia/nemotron-3.5-lightning:free');
  assert.equal(recordedChatBodies[0]?.messages?.length, 2);
  assert.equal(recordedChatBodies[0]?.messages?.[1]?.content, 'Explain capillary action in 2 lines');
});

test('OpenRouter provider loads only :free models, never calls paid models, blocks files and Private Mode, and shows exact answered model', async () => {
  const secretOrKey = 'sk-or-v1-mock1234567890abcdef123456';
  const recordedChatBodies: Array<{ model?: string; messages?: Array<{ role: string; content: string }> }> = [];
  let chatCalls = 0;

  const openrouter = createOpenRouterProvider({
    getApiKey: () => secretOrKey,
    fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
      const targetUrl = String(url);
      if (targetUrl.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'google/gemma-4-31b-it:free',
                name: 'Google: Gemma 4 31B (free)',
                context_length: 262144,
                pricing: { prompt: '0', completion: '0' },
              },
              {
                id: 'nvidia/nemotron-3.5-lightning:free',
                name: 'NVIDIA: Nemotron 3.5 Lightning (free)',
                context_length: 1000000,
                pricing: { prompt: '0', completion: '0' },
              },
              {
                id: 'openai/gpt-4o',
                name: 'OpenAI: GPT-4o',
                context_length: 128000,
                pricing: { prompt: '0.0000025', completion: '0.00001' },
              },
              {
                id: 'fake/paid-with-free-suffix:free',
                name: 'Paid Pretender',
                context_length: 32000,
                pricing: { prompt: '0.0001', completion: '0.0001' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      chatCalls += 1;
      recordedChatBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(
        JSON.stringify({
          model: 'nvidia/nemotron-3.5-lightning:free',
          choices: [
            {
              message: { content: 'Answer from OpenRouter free model.' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch,
  });

  // 1. Live models catalog excludes paid models and keeps only :free zero-price models
  const catalog = await openrouter.fetchFreeModels({ forceRefresh: true });
  assert.equal(catalog.ok, true);
  assert.equal(catalog.models.length, 2);
  assert.equal(catalog.models.every((m) => m.id.endsWith(':free')), true);
  assert.equal(openrouter.isKnownPaidModel('openai/gpt-4o'), true);
  assert.equal(openrouter.isKnownPaidModel('fake/paid-with-free-suffix:free'), true);

  // Status never leaks OPENROUTER_API_KEY
  assert.equal(JSON.stringify(openrouter.getStatus()).includes(secretOrKey), false);

  const registry = createProviderRegistry([openrouter]);
  const agent = DEFAULT_AGENTS[0];

  // 2. Paid model or non-:free slug is NEVER called
  const paidAttempt = await runOpenRouterFallbackTurn({
    registry,
    prompt: 'Hello',
    model: 'openai/gpt-4o',
    agent,
    privateMode: false,
    hasAttachment: false,
  });
  assert.equal(paidAttempt.ok, false);
  if (!paidAttempt.ok) {
    assert.equal(paidAttempt.errorKind, 'paid_approval_required');
    assert.equal(paidAttempt.statusCode, 403);
  }
  const sneakyPaidAttempt = await openrouter.generateText({
    prompt: 'Hello',
    model: 'fake/paid-with-free-suffix:free',
  });
  assert.equal(sneakyPaidAttempt.ok, false);
  if (!sneakyPaidAttempt.ok) {
    assert.equal(sneakyPaidAttempt.errorKind, 'paid_approval_required');
  }
  assert.equal(chatCalls, 0);

  // 3. Private Mode sends NOTHING to OpenRouter (even with allowTextOnlyInPrivateMode)
  const privateBlocked = await runOpenRouterFallbackTurn({
    registry,
    prompt: 'Private note',
    model: DEFAULT_OPENROUTER_FREE_MODEL,
    agent,
    privateMode: true,
    hasAttachment: false,
  });
  assert.equal(privateBlocked.ok, false);
  if (!privateBlocked.ok) {
    assert.equal(privateBlocked.errorKind, 'private_mode_blocked');
  }
  const privateDirectBlocked = await registry.askProvider('openrouter', {
    prompt: 'Private note',
    model: DEFAULT_OPENROUTER_FREE_MODEL,
    privateMode: true,
    allowTextOnlyInPrivateMode: true,
  });
  assert.equal(privateDirectBlocked.ok, false);
  if (!privateDirectBlocked.ok) {
    assert.equal(privateDirectBlocked.errorKind, 'private_mode_blocked');
  }
  assert.equal(chatCalls, 0);

  // 4. Attachments/files are NEVER sent to OpenRouter
  const fileBlocked = await runOpenRouterFallbackTurn({
    registry,
    prompt: 'Analyze attached file',
    model: DEFAULT_OPENROUTER_FREE_MODEL,
    agent,
    privateMode: false,
    hasAttachment: true,
  });
  assert.equal(fileBlocked.ok, false);
  if (!fileBlocked.ok) {
    assert.equal(fileBlocked.errorKind, 'private_mode_blocked');
  }
  assert.equal(chatCalls, 0);

  // 5. Valid :free model runs with strictly current chat text and reports answered model
  const okRes = await runOpenRouterFallbackTurn({
    registry,
    prompt: 'Explain capillary action in 2 lines',
    model: 'nvidia/nemotron-3.5-lightning:free',
    agent,
    privateMode: false,
    hasAttachment: false,
  });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.turnResult.provider, 'openrouter');
    assert.equal(okRes.turnResult.modelUsed, 'nvidia/nemotron-3.5-lightning:free');
    assert.deepEqual(okRes.turnResult.recalledMemoryIds, []);
    assert.deepEqual(okRes.turnResult.sources, []);
    assert.equal(
      okRes.turnResult.toolsUsed[0]?.name,
      'provider_fallback_openrouter'
    );
  }
  assert.equal(chatCalls, 1);
  assert.equal(recordedChatBodies[0]?.model, 'nvidia/nemotron-3.5-lightning:free');
  assert.equal(recordedChatBodies[0]?.messages?.length, 2);
  assert.equal(recordedChatBodies[0]?.messages?.[1]?.content, 'Explain capillary action in 2 lines');
});
