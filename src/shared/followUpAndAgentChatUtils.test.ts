import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FOLLOW_UPS_END_TAG,
  FOLLOW_UPS_START_TAG,
  buildFollowUpInstruction,
  createStreamingFollowUpFilter,
  extractFollowUpsFromReply,
  filterSessionsForAgent,
  filterSessionsForContext,
  getDefaultChatModeForAgent,
  getDefaultSessionTitleForAgent,
  shouldGenerateFollowUps,
} from './followUpAndAgentChatUtils.ts';
import type { ConversationSession } from './types.ts';

function makeSession(
  id: string,
  title: string,
  activeAgentId: ConversationSession['activeAgentId'],
  chatMode: ConversationSession['chatMode'] = 'general'
): ConversationSession {
  return {
    id,
    title,
    activeAgentId,
    chatMode,
    messages: [],
    createdAt: '2026-12-30T00:00:00.000Z',
    updatedAt: '2026-12-30T00:00:00.000Z',
  };
}

test('shouldGenerateFollowUps skips disabled, greetings, acks, and simple commands', () => {
  assert.equal(
    shouldGenerateFollowUps({ prompt: 'Tell me about Adolf Hitler', enabled: true }),
    true
  );
  assert.equal(
    shouldGenerateFollowUps({ prompt: 'Tell me about Adolf Hitler', enabled: false }),
    false
  );
  assert.equal(
    shouldGenerateFollowUps({
      prompt: 'Tell me about Adolf Hitler',
      enabled: true,
      isLocalCommand: true,
    }),
    false
  );
  assert.equal(shouldGenerateFollowUps({ prompt: 'Hi', enabled: true }), false);
  assert.equal(shouldGenerateFollowUps({ prompt: 'Namaste Jarvis!', enabled: true }), false);
  assert.equal(shouldGenerateFollowUps({ prompt: 'ok thanks', enabled: true }), false);
  assert.equal(shouldGenerateFollowUps({ prompt: 'Open settings', enabled: true }), false);
  assert.equal(
    shouldGenerateFollowUps({ prompt: 'Remind me to drink water at 5pm', enabled: true }),
    false
  );
  assert.equal(shouldGenerateFollowUps({ prompt: '2 + 2', enabled: true }), false);
});

test('extractFollowUpsFromReply strips block cleanly and caps at 3 unique suggestions', () => {
  const raw = [
    'Adolf Hitler was the leader of Nazi Germany from 1933 to 1945.',
    '',
    FOLLOW_UPS_START_TAG,
    '- His family background',
    '- His rise to power',
    '- Impact of World War II',
    '- Duplicate extra item',
    FOLLOW_UPS_END_TAG,
  ].join('\n');

  const parsed = extractFollowUpsFromReply(raw);
  assert.equal(
    parsed.cleanText,
    'Adolf Hitler was the leader of Nazi Germany from 1933 to 1945.'
  );
  assert.deepEqual(parsed.followUps, [
    'His family background',
    'His rise to power',
    'Impact of World War II',
  ]);

  // Truncated block without closing tag is still stripped cleanly
  const truncated = `Answer text.\n${FOLLOW_UPS_START_TAG}\n- Family details\n- Rise to power`;
  const parsedTruncated = extractFollowUpsFromReply(truncated);
  assert.equal(parsedTruncated.cleanText, 'Answer text.');
  assert.deepEqual(parsedTruncated.followUps, ['Family details', 'Rise to power']);

  assert.ok(buildFollowUpInstruction().includes(FOLLOW_UPS_START_TAG));
});

test('createStreamingFollowUpFilter prevents raw tag chunks from leaking during streaming', () => {
  const emitted: string[] = [];
  const filter = createStreamingFollowUpFilter((d) => emitted.push(d));

  filter.push('Hitler ruled Germany.');
  filter.push('\n<<FOL');
  filter.push('LOW_UPS>>\n- His family\n- Rise to power');
  filter.push('\n<</FOLLOW_UPS>>');
  filter.flush();

  const full = emitted.join('');
  assert.equal(full.trim(), 'Hitler ruled Germany.');
  assert.equal(filter.hasSeenBlock(), true);
  assert.equal(full.includes('<<'), false);
});

test('createStreamingFollowUpFilter flushes non-tag angle brackets properly', () => {
  const emitted: string[] = [];
  const filter = createStreamingFollowUpFilter((d) => emitted.push(d));
  filter.push('Use 1 <<');
  filter.flush();
  assert.equal(emitted.join(''), 'Use 1 <<');
  assert.equal(filter.hasSeenBlock(), false);
});

test('per-agent chat list and context isolation keep agents separated by default', () => {
  const sessions = [
    makeSession('s_auto', 'General Chat', 'auto', 'general'),
    makeSession('s_orch', 'Core Chat', 'orchestrator', 'general'),
    makeSession('s_res_1', 'Hitler Research', 'research', 'research'),
    makeSession('s_res_2', 'Space Research', 'research', 'research'),
    makeSession('s_code', 'Bug Fix', 'coding', 'coding'),
    makeSession('s_write', 'Essay Draft', 'writer', 'general'),
  ];

  // Separate chat lists
  assert.deepEqual(
    filterSessionsForAgent(sessions, 'research').map((s) => s.id),
    ['s_res_1', 's_res_2']
  );
  assert.deepEqual(
    filterSessionsForAgent(sessions, 'coding').map((s) => s.id),
    ['s_code']
  );
  assert.deepEqual(
    filterSessionsForAgent(sessions, 'writer').map((s) => s.id),
    ['s_write']
  );
  assert.deepEqual(
    filterSessionsForAgent(sessions, 'auto').map((s) => s.id),
    ['s_auto', 's_orch']
  );

  // Context isolation OFF by default (no cross-agent chat history passed)
  assert.deepEqual(
    filterSessionsForContext(sessions, 'coding', false).map((s) => s.id),
    ['s_code']
  );
  assert.deepEqual(
    filterSessionsForContext(sessions, 'research', false).map((s) => s.id),
    ['s_res_1', 's_res_2']
  );

  // When user explicitly opts in, all sessions are shared
  assert.equal(filterSessionsForContext(sessions, 'coding', true).length, sessions.length);

  // Mode and title helpers
  assert.equal(getDefaultChatModeForAgent('research'), 'research');
  assert.equal(getDefaultChatModeForAgent('coding'), 'coding');
  assert.equal(getDefaultChatModeForAgent('writer'), 'general');
  assert.equal(getDefaultSessionTitleForAgent('research'), 'Research Chat');
  assert.equal(getDefaultSessionTitleForAgent('writer'), 'Writing Chat');
});
