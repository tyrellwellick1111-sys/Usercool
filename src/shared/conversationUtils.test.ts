import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractCurrentTopicAnchor,
  formatElapsedListeningTime,
  isReplyCurrent,
  isTopicFollowUpPrompt,
} from './conversationUtils.ts';

test('isReplyCurrent rejects stale request ids, switched sessions, and changed privacy modes', () => {
  assert.equal(
    isReplyCurrent({
      requestId: 3,
      activeRequestId: 3,
      sessionId: 'sess-1',
      activeSessionId: 'sess-1',
      isPrivateTurn: false,
      currentPrivateMode: false,
    }),
    true
  );

  // Stale request id
  assert.equal(
    isReplyCurrent({
      requestId: 2,
      activeRequestId: 3,
      sessionId: 'sess-1',
      activeSessionId: 'sess-1',
      isPrivateTurn: false,
      currentPrivateMode: false,
    }),
    false
  );

  // Switched session
  assert.equal(
    isReplyCurrent({
      requestId: 3,
      activeRequestId: 3,
      sessionId: 'sess-1',
      activeSessionId: 'sess-2',
      isPrivateTurn: false,
      currentPrivateMode: false,
    }),
    false
  );

  // Private mode toggled mid-flight
  assert.equal(
    isReplyCurrent({
      requestId: 3,
      activeRequestId: 3,
      sessionId: 'sess-1',
      activeSessionId: 'sess-1',
      isPrivateTurn: true,
      currentPrivateMode: false,
    }),
    false
  );

  // Private mode stays current across session id label when mode matches and requestId matches
  assert.equal(
    isReplyCurrent({
      requestId: 4,
      activeRequestId: 4,
      sessionId: 'sess-1',
      activeSessionId: 'sess-2',
      isPrivateTurn: true,
      currentPrivateMode: true,
    }),
    true
  );
});

test('isTopicFollowUpPrompt detects English and Hinglish follow-up requests', () => {
  assert.equal(isTopicFollowUpPrompt('explain more'), true);
  assert.equal(isTopicFollowUpPrompt('uska example do'), true);
  assert.equal(isTopicFollowUpPrompt('aur batao'), true);
  assert.equal(isTopicFollowUpPrompt('fix that'), true);
  assert.equal(isTopicFollowUpPrompt('hindi mein'), true);
  assert.equal(isTopicFollowUpPrompt('What is React Server Components vs Client Components?'), false);
});

test('extractCurrentTopicAnchor skips tiny acks and follow-ups to preserve active topic', () => {
  const history = [
    { role: 'user' as const, content: 'Explain binary search in Python with time complexity' },
    { role: 'assistant' as const, content: 'Binary search halves a sorted list in O(log n).' },
    { role: 'user' as const, content: 'ok' },
    { role: 'assistant' as const, content: 'Let me know if you want an example.' },
    { role: 'user' as const, content: 'aur batao' },
  ];

  const topic = extractCurrentTopicAnchor(history, 'uska example do');
  assert.ok(topic);
  assert.equal(topic.isFollowUp, true);
  assert.equal(topic.anchor.includes('binary search in Python'), true);

  assert.equal(extractCurrentTopicAnchor([], 'hello'), null);
});

test('formatElapsedListeningTime formats duration cleanly as mm:ss', () => {
  assert.equal(formatElapsedListeningTime(0), '0:00');
  assert.equal(formatElapsedListeningTime(7), '0:07');
  assert.equal(formatElapsedListeningTime(65), '1:05');
  assert.equal(formatElapsedListeningTime(-3), '0:00');
});
