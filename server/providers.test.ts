import test from 'node:test';
import assert from 'node:assert/strict';
import { createDailyQuotaTracker } from '../src/shared/quotaGuardUtils.ts';
import type { GeminiClientLike } from './geminiClient.ts';
import { createGeminiProvider } from './providers/geminiProvider.ts';
import { createGroqProvider } from './providers/groqProvider.ts';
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
