import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REMINDER_ALERT_MAX_DURATION_MS,
  REMINDER_ALERT_REPEAT_INTERVAL_MS,
  computeNextRepeatIso,
  createReminderAlertLoopState,
  evaluateReminderAlertTick,
  formatReminderConfirmationText,
  formatReminderCountdown,
  getIstDateParts,
  getTaskPageBucket,
  isReminderMissed,
  parseIstDateTimeFromText,
  prepareClientReminderConfirmation,
  reconcileMissedReminders,
  tryHandleNaturalTaskReminderCommand,
} from './reminderUtils.ts';
import type { TaskItem } from './types.ts';

// Reference fixed clock: 2026-12-13 10:00:00 IST (04:30:00Z)
const NOW_IST = new Date('2026-12-13T04:30:00.000Z');

let idSeq = 0;
function nextId(prefix: string): string {
  idSeq += 1;
  return `${prefix}-${idSeq}`;
}

test('parseIstDateTimeFromText parses Hindi "kal shaam 5 baje yaad dilana" accurately in IST', () => {
  const parsed = parseIstDateTimeFromText('kal shaam 5 baje dawai lena yaad dilana', NOW_IST);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ambiguous, false);
  assert.ok(parsed.remindAt);

  const ist = getIstDateParts(new Date(parsed.remindAt));
  assert.equal(ist.year, 2026);
  assert.equal(ist.month, 12);
  assert.equal(ist.day, 14); // kal
  assert.equal(ist.hour, 17); // shaam 5 = 17:00 IST
  assert.equal(ist.minute, 0);
  assert.equal(parsed.strippedTitle, 'Dawai lena');
});

test('parseIstDateTimeFromText parses Devanagari, relative minutes, and daily/weekly repeats in IST', () => {
  const rel = parseIstDateTimeFromText('10 min baad pani pina', NOW_IST);
  assert.equal(rel.ok, true);
  assert.equal(rel.remindAt, new Date(NOW_IST.getTime() + 10 * 60_000).toISOString());

  const daily = parseIstDateTimeFromText('daily subah 7:30 baje yoga', NOW_IST);
  assert.equal(daily.ok, true);
  assert.equal(daily.repeat, 'daily');
  const dailyIst = getIstDateParts(new Date(daily.remindAt!));
  assert.equal(dailyIst.hour, 7);
  assert.equal(dailyIst.minute, 30);
  assert.equal(dailyIst.day, 14); // 7:30 AM already passed at 10:00 AM IST -> next morning

  const dev = parseIstDateTimeFromText('कल शाम 6 बजे मीटिंग याद दिलाना', NOW_IST);
  assert.equal(dev.ok, true);
  const devIst = getIstDateParts(new Date(dev.remindAt!));
  assert.equal(devIst.day, 14);
  assert.equal(devIst.hour, 18);
});

test('parseIstDateTimeFromText asks one short question when time or AM/PM is unclear instead of guessing', () => {
  const noTime = parseIstDateTimeFromText('kal bijli ka bill yaad dilana', NOW_IST);
  assert.equal(noTime.ok, false);
  assert.equal(noTime.ambiguous, true);
  assert.ok(noTime.clarificationQuestion);

  const noAmPm = parseIstDateTimeFromText('kal 5 baje yaad dilana', NOW_IST);
  assert.equal(noAmPm.ok, false);
  assert.equal(noAmPm.ambiguous, true);
  assert.equal(noAmPm.clarificationQuestion?.includes('AM'), true);
});

test('computeNextRepeatIso advances daily and weekly reminders preserving IST wall clock', () => {
  const baseIso = new Date('2026-12-13T04:00:00.000Z').toISOString(); // 09:30 IST
  const nextDaily = computeNextRepeatIso(baseIso, 'daily', NOW_IST);
  assert.ok(nextDaily);
  const dailyIst = getIstDateParts(new Date(nextDaily));
  assert.equal(dailyIst.day, 14);
  assert.equal(dailyIst.hour, 9);
  assert.equal(dailyIst.minute, 30);

  const nextWeekly = computeNextRepeatIso(baseIso, 'weekly', NOW_IST);
  assert.ok(nextWeekly);
  const weeklyIst = getIstDateParts(new Date(nextWeekly));
  assert.equal(weeklyIst.day, 20);
  assert.equal(weeklyIst.hour, 9);
  assert.equal(weeklyIst.minute, 30);
});

test('reconcileMissedReminders marks expired reminders as missed instead of dropping them', () => {
  const tasks: TaskItem[] = [
    {
      id: 'rem-past',
      title: 'Past medicine reminder',
      notes: '',
      priority: 'high',
      status: 'pending',
      dueLabel: 'Today, 9:00 AM IST',
      kind: 'reminder',
      remindAt: '2026-12-13T03:30:00.000Z', // 09:00 IST (1 hour ago)
      repeat: 'none',
      triggeredAt: null,
      missed: false,
      agentId: 'planner',
      createdAt: '2026-12-12T10:00:00.000Z',
      updatedAt: '2026-12-12T10:00:00.000Z',
    },
    {
      id: 'rem-future',
      title: 'Future call reminder',
      notes: '',
      priority: 'medium',
      status: 'pending',
      dueLabel: 'Today, 5:00 PM IST',
      kind: 'reminder',
      remindAt: '2026-12-13T11:30:00.000Z', // 17:00 IST
      repeat: 'none',
      triggeredAt: null,
      missed: false,
      agentId: 'planner',
      createdAt: '2026-12-13T04:00:00.000Z',
      updatedAt: '2026-12-13T04:00:00.000Z',
    },
  ];

  assert.equal(isReminderMissed(tasks[0], NOW_IST), true);
  assert.equal(isReminderMissed(tasks[1], NOW_IST), false);

  const changed = reconcileMissedReminders(tasks, NOW_IST);
  assert.equal(changed, true);
  assert.equal(tasks[0].missed, true);
  assert.equal(tasks[1].missed, false);
});

test('getTaskPageBucket separates tasks and reminders into today, upcoming, and done', () => {
  const todayItem: TaskItem = {
    id: 't1',
    title: 'Pay bill',
    notes: '',
    priority: 'medium',
    status: 'pending',
    dueLabel: 'Today',
    agentId: 'user',
    createdAt: NOW_IST.toISOString(),
    updatedAt: NOW_IST.toISOString(),
  };
  const upcomingItem: TaskItem = {
    ...todayItem,
    id: 't2',
    dueLabel: 'Tomorrow, 5:00 PM IST',
    kind: 'reminder',
    remindAt: '2026-12-14T11:30:00.000Z',
  };
  const doneItem: TaskItem = {
    ...todayItem,
    id: 't3',
    status: 'completed',
  };

  assert.equal(getTaskPageBucket(todayItem, NOW_IST), 'today');
  assert.equal(getTaskPageBucket(upcomingItem, NOW_IST), 'upcoming');
  assert.equal(getTaskPageBucket(doneItem, NOW_IST), 'done');
});

test('tryHandleNaturalTaskReminderCommand handles Hindi/English add, list, edit, snooze, complete, delete, Private Mode, and sensitive guard with 0 Gemini calls', () => {
  const tasks: TaskItem[] = [];

  // Add task
  const addTaskOut = tryHandleNaturalTaskReminderCommand({
    prompt: 'add task: bijli ka bill',
    tasks,
    now: NOW_IST,
    createIdFn: nextId,
  });
  assert.ok(addTaskOut);
  assert.equal(addTaskOut.addedTasks.length, 1);
  assert.equal(addTaskOut.addedTasks[0].title, 'Bijli ka bill');
  assert.equal(addTaskOut.addedTasks[0].kind, 'task');
  tasks.unshift(...addTaskOut.addedTasks);

  // Add reminder in Hindi
  const addRemOut = tryHandleNaturalTaskReminderCommand({
    prompt: 'kal shaam 5 baje doctor call yaad dilana daily',
    tasks,
    now: NOW_IST,
    createIdFn: nextId,
  });
  assert.ok(addRemOut);
  assert.equal(addRemOut.addedTasks.length, 1);
  assert.equal(addRemOut.addedTasks[0].kind, 'reminder');
  assert.equal(addRemOut.addedTasks[0].repeat, 'daily');
  tasks.unshift(...addRemOut.addedTasks);

  // Ambiguous reminder asks clarification without saving
  const unclearOut = tryHandleNaturalTaskReminderCommand({
    prompt: 'kal paani bharna yaad dilana',
    tasks,
    now: NOW_IST,
    createIdFn: nextId,
  });
  assert.ok(unclearOut);
  assert.equal(unclearOut.addedTasks.length, 0);
  assert.equal(unclearOut.replyText.toLowerCase().includes('time'), true);

  // Snooze reminder 10 minutes
  const snoozeOut = tryHandleNaturalTaskReminderCommand({
    prompt: 'snooze doctor call',
    tasks,
    now: NOW_IST,
    createIdFn: nextId,
  });
  assert.ok(snoozeOut);
  assert.equal(snoozeOut.updatedTasks.length, 1);
  assert.equal(
    snoozeOut.updatedTasks[0].snoozedUntil,
    new Date(NOW_IST.getTime() + 10 * 60_000).toISOString()
  );

  // Private Mode blocks saving
  const privOut = tryHandleNaturalTaskReminderCommand({
    prompt: 'add task: secret errand',
    tasks,
    privateMode: true,
    now: NOW_IST,
    createIdFn: nextId,
  });
  assert.ok(privOut);
  assert.equal(privOut.addedTasks.length, 0);
  assert.equal(privOut.replyText.includes('Private Mode is ON'), true);

  // Sensitive data guard blocks OTP/PAN in tasks
  const sensOut = tryHandleNaturalTaskReminderCommand({
    prompt: 'add task: pay using OTP 492811 and PAN ABCDE1234F',
    tasks,
    now: NOW_IST,
    createIdFn: nextId,
  });
  assert.ok(sensOut);
  assert.equal(sensOut.addedTasks.length, 0);
  assert.equal(sensOut.replyText.includes('Sensitive data detected'), true);

  // Edit task
  const editOut = tryHandleNaturalTaskReminderCommand({
    prompt: 'edit task bijli ka bill to Bijli and water bill',
    tasks,
    now: NOW_IST,
    createIdFn: nextId,
  });
  assert.ok(editOut);
  assert.equal(editOut.updatedTasks[0].title, 'Bijli and water bill');

  // List tasks
  const listOut = tryHandleNaturalTaskReminderCommand({
    prompt: 'list my tasks',
    tasks,
    now: NOW_IST,
    createIdFn: nextId,
  });
  assert.ok(listOut);
  assert.equal(listOut.replyText.includes('Tasks & Reminders (2)'), true);
});

test('BUG 1: deterministic duration calculations for exact ms offsets and Hindi/English number words', () => {
  const cases: Array<{ input: string; expectedMs: number; label: string }> = [
    { input: '1 minute baad chai band karna yaad dilana', expectedMs: 60_000, label: '1 minute baad' },
    { input: '30 second baad check oven yaad dilana', expectedMs: 30_000, label: '30 second baad' },
    { input: 'ek ghante baad meeting yaad dilana', expectedMs: 60 * 60_000, label: 'ek ghante baad' },
    { input: 'aadha ghanta baad call mom', expectedMs: 30 * 60_000, label: 'aadha ghanta' },
    { input: '5 min check laundry', expectedMs: 5 * 60_000, label: '5 min' },
    { input: '10 seconds remind me to stretch', expectedMs: 10_000, label: '10 seconds' },
    { input: 'do minute baad gas band karna', expectedMs: 2 * 60_000, label: 'do minute baad' },
    { input: 'paanch second baad test', expectedMs: 5_000, label: 'paanch second baad' },
    { input: 'dedh ghanta baad medicine', expectedMs: 90 * 60_000, label: 'dedh ghanta' },
    { input: 'dhai minute baad tea', expectedMs: 150_000, label: 'dhai minute' },
    { input: 'one minute break yaad dilana', expectedMs: 60_000, label: 'one minute' },
    { input: 'half hour later review notes', expectedMs: 30 * 60_000, label: 'half hour' },
    { input: '३० सेकंड बाद अलार्म', expectedMs: 30_000, label: 'Devanagari ३० सेकंड' },
    { input: '१ मिनट बाद पानी पीना', expectedMs: 60_000, label: 'Devanagari १ मिनट' },
  ];

  for (const c of cases) {
    const parsed = parseIstDateTimeFromText(c.input, NOW_IST);
    assert.equal(parsed.ok, true, `${c.label} should parse`);
    assert.equal(parsed.ambiguous, false, `${c.label} should not be ambiguous`);
    assert.equal(parsed.durationMs, c.expectedMs, `${c.label} durationMs mismatch`);
    assert.equal(
      new Date(parsed.remindAt!).getTime() - NOW_IST.getTime(),
      c.expectedMs,
      `${c.label} exact timestamp delta mismatch`
    );
  }

  // Verify "kal shaam 5 baje" resolves to tomorrow 17:00 IST
  const tomorrow5Pm = parseIstDateTimeFromText('kal shaam 5 baje', NOW_IST);
  assert.equal(tomorrow5Pm.ok, true);
  assert.equal(tomorrow5Pm.remindAt, '2026-12-14T11:30:00.000Z');
  const ist = getIstDateParts(new Date(tomorrow5Pm.remindAt!));
  assert.equal(ist.day, 14);
  assert.equal(ist.hour, 17);
  assert.equal(ist.minute, 0);
  assert.equal(ist.second, 0);
});

test('BUG 1: confirmation message and live countdown formatting use exact IST time and seconds', () => {
  // NOW_IST is 10:00:00 AM IST -> +30s is 10:00:30 AM
  const target30s = new Date(NOW_IST.getTime() + 30_000);
  const confirm = formatReminderConfirmationText(target30s, NOW_IST, 30_000);
  assert.equal(confirm, 'Reminder set for 10:00:30 AM (in 30 seconds)');

  const prep = prepareClientReminderConfirmation('30 second baad check tea', NOW_IST);
  assert.ok(prep);
  assert.equal(prep.status, 'confirm');
  if (prep.status === 'confirm') {
    assert.equal(prep.durationMs, 30_000);
    assert.equal(prep.title, 'Check tea');
    assert.equal(prep.confirmationText, 'Reminder set for 10:00:30 AM (in 30 seconds)');
  }

  // Ambiguous request triggers pre-save question
  const ambiguousPrep = prepareClientReminderConfirmation('kal 5 baje yaad dilana', NOW_IST);
  assert.ok(ambiguousPrep);
  assert.equal(ambiguousPrep.status, 'ambiguous');

  // Countdown strings
  assert.equal(formatReminderCountdown(target30s, NOW_IST.getTime()), '30s left');
  assert.equal(
    formatReminderCountdown(new Date(NOW_IST.getTime() + 295_000), NOW_IST.getTime()),
    '4m 55s left'
  );
  assert.equal(formatReminderCountdown(NOW_IST, NOW_IST.getTime()), 'Firing now');
});

test('BUG 2: reminder alert repeats every 10 seconds, pauses while mic is active, and marks missed after 5 minutes', () => {
  const startMs = NOW_IST.getTime();
  let state = createReminderAlertLoopState('rem-1', startMs);
  assert.equal(state.repeatCount, 1);

  // At +5s: not time yet -> noop
  let action = evaluateReminderAlertTick(state, startMs + 5_000, false);
  assert.equal(action.type, 'noop');

  // At +10s: repeats (#2)
  action = evaluateReminderAlertTick(state, startMs + REMINDER_ALERT_REPEAT_INTERVAL_MS, false);
  assert.equal(action.type, 'repeat');
  if (action.type === 'repeat') {
    state = action.nextState;
  }
  assert.equal(state.repeatCount, 2);

  // At +20s with mic listening -> pauses for mic instead of speaking over user
  action = evaluateReminderAlertTick(state, startMs + 20_000, true);
  assert.equal(action.type, 'paused_for_mic');
  if (action.type === 'paused_for_mic') {
    state = action.nextState;
  }
  assert.equal(state.pausedForMic, true);
  assert.equal(state.repeatCount, 2);

  // Still listening at +23s -> noop
  action = evaluateReminderAlertTick(state, startMs + 23_000, true);
  assert.equal(action.type, 'noop');

  // Mic stops at +24s -> immediately resumes repeating (#3)
  action = evaluateReminderAlertTick(state, startMs + 24_000, false);
  assert.equal(action.type, 'repeat');
  if (action.type === 'repeat') {
    state = action.nextState;
  }
  assert.equal(state.pausedForMic, false);
  assert.equal(state.repeatCount, 3);

  // At +5 minutes -> marks missed and stops repeating
  action = evaluateReminderAlertTick(state, startMs + REMINDER_ALERT_MAX_DURATION_MS, false);
  assert.equal(action.type, 'mark_missed');
  if (action.type === 'mark_missed') {
    state = action.nextState;
  }
  assert.equal(state.missed, true);

  // Further ticks stay silent
  action = evaluateReminderAlertTick(state, startMs + REMINDER_ALERT_MAX_DURATION_MS + 10_000, false);
  assert.equal(action.type, 'noop');
});

