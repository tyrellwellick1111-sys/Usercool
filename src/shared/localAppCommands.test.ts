import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLocalAppCommand,
  resolvePromptReference,
} from './localAppCommands.ts';

test('parseLocalAppCommand handles navigation, toggles, backup, and refuses silent destructive actions', () => {
  assert.deepEqual(parseLocalAppCommand('open settings'), {
    type: 'navigate',
    tab: 'settings',
    label: 'Settings',
  });
  assert.deepEqual(parseLocalAppCommand('memory kholo'), {
    type: 'navigate',
    tab: 'memory',
    label: 'Memory Vault',
  });
  assert.deepEqual(parseLocalAppCommand('show health'), {
    type: 'navigate',
    tab: 'health',
    label: 'System Health',
  });
  assert.deepEqual(parseLocalAppCommand('turn on lite mode'), {
    type: 'set_lite_mode',
    enabled: true,
  });
  assert.deepEqual(parseLocalAppCommand('private mode band karo'), {
    type: 'set_private_mode',
    enabled: false,
  });
  assert.deepEqual(parseLocalAppCommand('light mode'), {
    type: 'set_theme',
    dark: false,
  });
  assert.deepEqual(parseLocalAppCommand('download backup'), {
    type: 'download_backup',
  });
  assert.deepEqual(parseLocalAppCommand('backup download karo'), {
    type: 'download_backup',
  });

  const destructive = parseLocalAppCommand('clear all chat history');
  assert.equal(destructive?.type, 'confirm_destructive');

  // Ordinary chat questions should return null so AI handles them
  assert.equal(parseLocalAppCommand('explain how React settings context works in detail'), null);
});

test('resolvePromptReference resolves active attachments, notes, and last assistant reply cleanly', () => {
  const fileRef = resolvePromptReference({
    prompt: 'is file ka summary do',
    history: [],
    activeAttachmentName: 'budget.pdf',
  });
  assert.equal(fileRef?.includes('budget.pdf'), true);

  const noteRef = resolvePromptReference({
    prompt: 'update that note',
    history: [],
    noteTitles: ['GATE Study Plan'],
  });
  assert.equal(noteRef?.includes('GATE Study Plan'), true);

  const replyRef = resolvePromptReference({
    prompt: 'uska example do',
    history: [
      { role: 'user', content: 'What is binary search?' },
      { role: 'assistant', content: 'Binary search finds an item in a sorted array in O(log n) time.' },
    ],
  });
  assert.equal(replyRef?.includes('Binary search finds an item'), true);

  assert.equal(
    resolvePromptReference({ prompt: 'Hello how are you?', history: [] }),
    null
  );
});
