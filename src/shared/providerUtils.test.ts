import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGroqSafeChatPayload,
  buildManualHandoffMessage,
  buildOpenRouterSafeChatPayload,
  classifyProviderError,
  DEFAULT_OPENROUTER_FREE_MODEL,
  extractFallbackModelFromToolDetail,
  filterStrictFreeOpenRouterModels,
  formatProviderBadgeLabel,
  isGroqFallbackEligibleError,
  isStrictFreeOpenRouterModel,
  MANUAL_HANDOFF_LABEL,
  normalizeOpenRouterFreeModelId,
  parseProviderCommand,
  redactSecretPatterns,
  resolveRequestedChatProvider,
  sanitizePromptForExternalHandoff,
} from './providerUtils.ts';

test('parseProviderCommand routes show providers, quota fallback, compare, Claude handoff, Grok, and Groq', () => {
  assert.deepEqual(parseProviderCommand('show available providers'), {
    kind: 'show_providers',
  });
  assert.deepEqual(parseProviderCommand('Which providers are connected?'), {
    kind: 'show_providers',
  });

  const fallback = parseProviderCommand(
    'Gemini quota is exhausted, use another provider: summarize my notes'
  );
  assert.deepEqual(fallback, {
    kind: 'quota_fallback',
    prompt: 'summarize my notes',
  });

  const compare = parseProviderCommand(
    'ask Gemini and Claude and compare: explain event loop'
  );
  assert.deepEqual(compare, {
    kind: 'compare',
    targets: ['gemini', 'claude'],
    prompt: 'explain event loop',
  });

  const claudeCoding = parseProviderCommand(
    'send this coding task to Claude: fix the TypeScript type error'
  );
  assert.equal(claudeCoding.kind, 'manual_handoff');
  if (claudeCoding.kind === 'manual_handoff') {
    assert.equal(claudeCoding.target, 'claude');
    assert.equal(claudeCoding.taskHint, 'coding');
    assert.equal(claudeCoding.prompt, 'fix the TypeScript type error');
  }

  const claudeAsk = parseProviderCommand('ask Claude this: write unit tests');
  assert.equal(claudeAsk.kind, 'manual_handoff');
  if (claudeAsk.kind === 'manual_handoff') {
    assert.equal(claudeAsk.target, 'claude');
    assert.equal(claudeAsk.prompt, 'write unit tests');
  }

  const grok = parseProviderCommand('use Grok for this research: latest WebGPU specs');
  assert.equal(grok.kind, 'ask_provider');
  if (grok.kind === 'ask_provider') {
    assert.equal(grok.target, 'grok');
    assert.equal(grok.taskHint, 'research');
    assert.equal(grok.prompt, 'latest WebGPU specs');
  }

  const groq = parseProviderCommand('ask Groq: explain promises briefly');
  assert.equal(groq.kind, 'ask_provider');
  if (groq.kind === 'ask_provider') {
    assert.equal(groq.target, 'groq');
    assert.equal(groq.prompt, 'explain promises briefly');
  }

  // Ordinary chat prompts stay untouched
  assert.deepEqual(parseProviderCommand('What is the capital of India?'), {
    kind: 'none',
  });
});

test('sanitizePromptForExternalHandoff excludes secrets and sensitive lines by default', () => {
  const secretKey = 'AIzaSyFakeSecretValue1234567890123456';
  const result = sanitizePromptForExternalHandoff({
    prompt: `Help debug this config.\nMy key is ${secretKey}`,
    context: 'Project uses React and Express.',
  });

  assert.equal(result.manualLabel, MANUAL_HANDOFF_LABEL);
  assert.equal(result.hasSensitive, true);
  assert.ok(result.excludedCount >= 1);
  assert.equal(result.text.includes(secretKey), false);
  assert.equal(result.text.includes('Project uses React and Express.'), true);

  const built = buildManualHandoffMessage({
    prompt: `Fix this TypeScript bug\nkey=${secretKey}`,
    taskHint: 'coding',
  });
  assert.match(built.text, /coding task/i);
  assert.equal(built.text.includes(secretKey), false);
});

test('classifyProviderError classifies quota, rate limit, auth, timeout, and network without leaking keys', () => {
  const fakeGroqKey = 'gsk_1234567890abcdefghijklmnop';
  const auth = classifyProviderError(
    new Error(`Invalid API key ${fakeGroqKey}`),
    401
  );
  assert.equal(auth.kind, 'auth');
  assert.equal(auth.retryable, false);
  assert.equal(auth.message.includes(fakeGroqKey), false);

  const quota = classifyProviderError(
    new Error('RESOURCE_EXHAUSTED: daily quota exceeded'),
    429
  );
  assert.equal(quota.kind, 'quota');
  assert.equal(quota.retryable, false);

  const rateLimit = classifyProviderError(new Error('Too many requests'), 429);
  assert.equal(rateLimit.kind, 'rate_limit');
  assert.equal(rateLimit.retryable, true);

  const timeoutErr = new Error('aborted');
  timeoutErr.name = 'AbortError';
  assert.equal(classifyProviderError(timeoutErr).kind, 'timeout');

  assert.equal(
    classifyProviderError(new TypeError('Failed to fetch')).kind,
    'network'
  );

  assert.equal(
    redactSecretPatterns(`Authorization: Bearer abcdefghijklmnopqrstuvwx`).includes(
      'abcdefghijklmnopqrstuvwx'
    ),
    false
  );

  const outage = classifyProviderError(
    new Error('503 Service Unavailable: model is currently overloaded due to high demand'),
    503
  );
  assert.equal(outage.kind, 'outage');
  assert.equal(outage.retryable, true);
});

test('isGroqFallbackEligibleError allows quota/rate_limit/timeout/outage/network and rejects auth errors', () => {
  assert.equal(
    isGroqFallbackEligibleError(new Error('RESOURCE_EXHAUSTED quota'), 429).eligible,
    true
  );
  assert.equal(
    isGroqFallbackEligibleError(new Error('Too many requests'), 429).eligible,
    true
  );
  assert.equal(
    isGroqFallbackEligibleError(new Error('Request timed out'), 504).eligible,
    true
  );
  assert.equal(
    isGroqFallbackEligibleError(new Error('High demand'), 503).eligible,
    true
  );
  assert.equal(
    isGroqFallbackEligibleError(new TypeError('Failed to fetch')).eligible,
    true
  );
  assert.equal(
    isGroqFallbackEligibleError(new Error('Invalid API key'), 401).eligible,
    false
  );
  assert.equal(
    isGroqFallbackEligibleError(new Error('Bad request syntax'), 400).eligible,
    false
  );
});

test('buildGroqSafeChatPayload keeps only current chat text and formatProviderBadgeLabel formats badges', () => {
  const payload = buildGroqSafeChatPayload({
    prompt: 'Explain photosynthesis briefly',
    agentName: 'Jarvis',
    privateMode: true,
    allowTextOnlyInPrivateMode: true,
  });

  assert.equal(payload.prompt, 'Explain photosynthesis briefly');
  assert.equal(payload.hasAttachment, false);
  assert.equal(payload.privateMode, true);
  assert.equal(payload.allowTextOnlyInPrivateMode, true);
  assert.match(payload.systemInstruction, /NO access to saved memories/i);
  assert.match(payload.systemInstruction, /attachments and live web search on Gemini\/Tavily/i);

  assert.equal(formatProviderBadgeLabel('groq', 'openai/gpt-oss-20b'), 'Groq');
  assert.equal(formatProviderBadgeLabel('openrouter', 'google/gemma-4-31b-it:free'), 'OpenRouter');
  assert.equal(formatProviderBadgeLabel('gemini', 'gemini-3.5-flash-lite'), 'Gemini');
  assert.equal(formatProviderBadgeLabel('local', 'local-command'), 'Local');
  assert.equal(formatProviderBadgeLabel(undefined, 'openai/gpt-oss-20b'), 'Groq');
  assert.equal(formatProviderBadgeLabel(undefined, 'nvidia/nemotron-3.5-lightning:free'), 'OpenRouter');
});

test('OpenRouter enforces strict :free suffix, rejects paid/dynamic models, parses command, and redacts keys', () => {
  assert.equal(isStrictFreeOpenRouterModel('google/gemma-4-31b-it:free', { prompt: '0', completion: '0' }), true);
  assert.equal(isStrictFreeOpenRouterModel('~recursive/flint-latest:free', { prompt: 0, completion: 0 }), true);
  assert.equal(isStrictFreeOpenRouterModel('openai/gpt-4o', { prompt: '0.000005', completion: '0.000015' }), false);
  assert.equal(isStrictFreeOpenRouterModel('openrouter/free', { prompt: '0', completion: '0' }), false);
  assert.equal(isStrictFreeOpenRouterModel('some/paid:free', { prompt: '0.000001', completion: '0' }), false);
  assert.equal(isStrictFreeOpenRouterModel('some/dynamic:free', { prompt: '-1', completion: '0' }), false);

  assert.equal(
    normalizeOpenRouterFreeModelId('openai/gpt-4o'),
    DEFAULT_OPENROUTER_FREE_MODEL
  );
  assert.equal(
    normalizeOpenRouterFreeModelId('nvidia/nemotron-3.5-lightning:free'),
    'nvidia/nemotron-3.5-lightning:free'
  );

  const filtered = filterStrictFreeOpenRouterModels([
    {
      id: 'google/gemma-4-31b-it:free',
      name: 'Gemma 4 31B (free)',
      context_length: 262144,
      pricing: { prompt: '0', completion: '0' },
    },
    {
      id: 'anthropic/claude-3.5-sonnet',
      name: 'Claude 3.5 Sonnet',
      context_length: 200000,
      pricing: { prompt: '0.000003', completion: '0.000015' },
    },
    {
      id: 'openrouter/free',
      name: 'Free Router',
      context_length: 200000,
      pricing: { prompt: '0', completion: '0' },
    },
  ]);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.id, 'google/gemma-4-31b-it:free');

  const parsedOr = parseProviderCommand('ask OpenRouter: explain osmosis briefly');
  assert.equal(parsedOr.kind, 'ask_provider');
  if (parsedOr.kind === 'ask_provider') {
    assert.equal(parsedOr.target, 'openrouter');
    assert.equal(parsedOr.prompt, 'explain osmosis briefly');
  }

  assert.equal(
    redactSecretPatterns('Failed with sk-or-v1-1234567890abcdefghijklmnop').includes('sk-or-v1-1234567890'),
    false
  );

  const safeOrPayload = buildOpenRouterSafeChatPayload({
    prompt: 'Explain binary search',
    model: 'google/gemma-4-31b-it:free',
    agentName: 'Jarvis',
  });
  assert.equal(safeOrPayload.privateMode, false);
  assert.equal(safeOrPayload.hasAttachment, false);
  assert.match(safeOrPayload.systemInstruction, /NO access to saved memories/i);
});

test('resolveRequestedChatProvider routes ask Groq and ask OpenRouter commands and extracts fallback model headers', () => {
  const groqAsk = resolveRequestedChatProvider({
    prompt: 'ask Groq: explain ATP synthesis briefly',
  });
  assert.equal(groqAsk.requestedProvider, 'groq');
  assert.equal(groqAsk.providerPrompt, 'explain ATP synthesis briefly');
  assert.equal(groqAsk.explicitCommandTarget, 'groq');

  const orAsk = resolveRequestedChatProvider({
    prompt: 'ask OpenRouter: list 3 study tips',
  });
  assert.equal(orAsk.requestedProvider, 'openrouter');
  assert.equal(orAsk.providerPrompt, 'list 3 study tips');

  const normal = resolveRequestedChatProvider({ prompt: 'Hello Jarvis' });
  assert.equal(normal.requestedProvider, 'gemini');
  assert.equal(normal.providerPrompt, 'Hello Jarvis');

  assert.equal(
    extractFallbackModelFromToolDetail(
      'provider_fallback_groq',
      'Provider: Groq · Model: openai/gpt-oss-20b · No saved memories, files, or history sent'
    ),
    'openai/gpt-oss-20b'
  );
  assert.equal(
    extractFallbackModelFromToolDetail(
      'provider_fallback_openrouter',
      'Provider: OpenRouter · Model: google/gemma-4-31b-it:free · No saved memories'
    ),
    'google/gemma-4-31b-it:free'
  );
  assert.equal(extractFallbackModelFromToolDetail('save_memory', 'Model: ignored'), undefined);
});

