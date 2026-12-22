import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeQuickCaptureInput,
  buildQuickCaptureSavePayload,
} from './quickCaptureUtils.ts';

const FIXED_NOW = new Date('2026-12-16T04:30:00.000Z'); // 10:00 AM IST

test('analyzeQuickCaptureInput detects Reminder intent and parses IST schedule', () => {
  const preview = analyzeQuickCaptureInput(
    'Remind me tomorrow 6 pm call Priya',
    FIXED_NOW
  );
  assert.equal(preview.detectedKind, 'reminder');
  assert.ok(preview.remindAt, 'expected parsed ISO remindAt');
  assert.equal(preview.needsReminderTime, false);
  assert.match(preview.title.toLowerCase(), /priya/);
});

test('analyzeQuickCaptureInput detects actionable Task intent without time', () => {
  const preview = analyzeQuickCaptureInput('Buy AA batteries urgent', FIXED_NOW);
  assert.equal(preview.detectedKind, 'task');
  assert.equal(preview.priority, 'high');
  assert.equal(preview.remindAt, null);
  assert.match(preview.title, /Buy AA batteries/);
});

test('analyzeQuickCaptureInput detects Note intent from explicit prefix or freeform snippet', () => {
  const explicit = analyzeQuickCaptureInput(
    'Idea: Add slash shortcut to jump into Quick Capture',
    FIXED_NOW
  );
  assert.equal(explicit.detectedKind, 'note');
  assert.equal(explicit.content, 'Add slash shortcut to jump into Quick Capture');

  const snippet = analyzeQuickCaptureInput(
    'Samsung DeX uses 16:10 split-screen mode cleanly on Galaxy Tab S9',
    FIXED_NOW
  );
  assert.equal(snippet.detectedKind, 'note');
});

test('buildQuickCaptureSavePayload lets user override detected type before saving', () => {
  // Detected as Reminder, user overrides to Task
  const asTask = buildQuickCaptureSavePayload({
    rawText: 'Remind me tomorrow 6 pm call Priya',
    selectedKind: 'task',
    customTitle: 'Call Priya about travel itinerary',
    customPriority: 'high',
    now: FIXED_NOW,
  });
  assert.equal(asTask.ok, true);
  if (asTask.ok && asTask.kind === 'task') {
    assert.equal(asTask.body.kind, 'task');
    assert.equal(asTask.body.title, 'Call Priya about travel itinerary');
    assert.equal(asTask.body.priority, 'high');
    assert.equal(asTask.body.remindAt, null);
  }

  // Detected as Task, user overrides to Note
  const asNote = buildQuickCaptureSavePayload({
    rawText: 'Check passport renewal fee',
    selectedKind: 'note',
    customTitle: 'Passport renewal reference',
    now: FIXED_NOW,
  });
  assert.equal(asNote.ok, true);
  if (asNote.ok && asNote.kind === 'note') {
    assert.equal(asNote.body.title, 'Passport renewal reference');
    assert.ok(asNote.body.tags.includes('quick-capture'));
  }
});

test('buildQuickCaptureSavePayload requires valid time when saving as Reminder and supports custom time override', () => {
  const missingTime = buildQuickCaptureSavePayload({
    rawText: 'Call electrician',
    selectedKind: 'reminder',
    now: FIXED_NOW,
  });
  assert.equal(missingTime.ok, false);

  const withTimeOverride = buildQuickCaptureSavePayload({
    rawText: 'Call electrician',
    selectedKind: 'reminder',
    customRemindText: 'in 30 minutes',
    now: FIXED_NOW,
  });
  assert.equal(withTimeOverride.ok, true);
  if (withTimeOverride.ok && withTimeOverride.kind === 'reminder') {
    assert.equal(withTimeOverride.body.kind, 'reminder');
    assert.ok(withTimeOverride.body.remindAt);
    assert.equal(withTimeOverride.body.title, 'Call electrician');
  }
});

test('analyzeQuickCaptureInput flags sensitive data without mutating draft', () => {
  const preview = analyzeQuickCaptureInput(
    'Note: api key is AIzaSyD9876543210abcdefghijklmn',
    FIXED_NOW
  );
  assert.equal(preview.detectedKind, 'note');
  assert.ok(preview.sensitiveMatches.length >= 1);
});
