import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildManualHandoffMessage,
  classifyProviderError,
  MANUAL_HANDOFF_LABEL,
  parseProviderCommand,
  redactSecretPatterns,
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
});
