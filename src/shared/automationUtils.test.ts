import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTOMATION_ALLOWED_STEPS,
  collectTodaysTasksAndReminders,
  createDefaultDailyBriefingRoutine,
  findDueScheduledRoutines,
  getIstDateKey,
  getIstGreetingByTime,
  matchRoutineByVoiceCommand,
  parsePlainWordRoutine,
  routineRequiresWriteConfirmation,
  validateAutomationSteps,
  validateRoutinePayload,
} from './automationUtils.ts';
import type { TaskItem } from './types.ts';

test('parsePlainWordRoutine parses the Good morning routine example into whitelisted steps', () => {
  const parsed = parsePlainWordRoutine({
    plainText:
      "Good morning routine: greet me, read today's tasks and reminders, give weather and top news",
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.rejectedClauses.length, 0);
  assert.ok(parsed.routine);
  assert.equal(parsed.routine.title, 'Good morning routine');
  assert.deepEqual(
    parsed.routine.steps.map((s) => s.kind),
    ['read_tasks_reminders', 'search_web', 'summarize']
  );
  for (const step of parsed.routine.steps) {
    assert.equal(AUTOMATION_ALLOWED_STEPS.has(step.kind), true);
  }
});

test('parsePlainWordRoutine and validateRoutinePayload enforce the strict 6-step whitelist', () => {
  const mixed = parsePlainWordRoutine({
    plainText:
      'Cleanup check: read tasks and delete all history and run shell ls',
  });
  assert.equal(mixed.ok, true);
  assert.equal(mixed.rejectedClauses.length, 2);

  const rejectedPayload = validateRoutinePayload({
    plainText: 'Bad routine: delete all history, send email to boss, run shell script',
  });
  assert.equal(rejectedPayload.ok, false);
  assert.match(rejectedPayload.error, /Blocked non-whitelisted step/i);

  const badRawSteps = validateAutomationSteps([
    { id: 's1', kind: 'delete_memory', label: 'Delete memory' },
  ]);
  assert.equal(badRawSteps.ok, false);
  assert.match(badRawSteps.error, /not allowed/i);
});

test('routineRequiresWriteConfirmation flags only routines creating tasks or reminders', () => {
  const briefing = createDefaultDailyBriefingRoutine();
  assert.equal(routineRequiresWriteConfirmation(briefing.steps), false);

  const withWrite = parsePlainWordRoutine({
    plainText:
      'Night prep: create task Pay electricity bill, remind me in 10 minutes to drink water, speak',
  });
  assert.equal(withWrite.ok, true);
  assert.ok(withWrite.routine);
  assert.equal(routineRequiresWriteConfirmation(withWrite.routine.steps), true);
  assert.deepEqual(
    withWrite.routine.steps.map((s) => s.kind),
    ['create_task', 'create_reminder', 'summarize', 'speak']
  );
});

test('parsePlainWordRoutine blocks sensitive secrets via sensitive data guard', () => {
  const blocked = validateRoutinePayload({
    plainText: 'Secret task: create task Store key AIzaSyD8392019384910293840192',
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /sensitive/i);
});

test('getIstGreetingByTime selects greeting strictly by IST hour of day', () => {
  // 08:00 IST = 02:30 UTC
  assert.equal(
    getIstGreetingByTime(new Date('2026-12-15T02:30:00.000Z')),
    'Good morning'
  );
  // 14:00 IST = 08:30 UTC
  assert.equal(
    getIstGreetingByTime(new Date('2026-12-15T08:30:00.000Z')),
    'Good afternoon'
  );
  // 19:30 IST = 14:00 UTC
  assert.equal(
    getIstGreetingByTime(new Date('2026-12-15T14:00:00.000Z')),
    'Good evening'
  );
});

test('collectTodaysTasksAndReminders filters pending tasks and today/missed reminders in IST', () => {
  const now = new Date('2026-12-15T03:30:00.000Z'); // 09:00 IST
  const tasks: TaskItem[] = [
    {
      id: 't1',
      title: 'Pay broadband bill',
      notes: '',
      priority: 'medium',
      status: 'pending',
      dueLabel: 'Today',
      kind: 'task',
      agentId: 'user',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
    {
      id: 't2',
      title: 'Future vacation prep',
      notes: '',
      priority: 'low',
      status: 'pending',
      dueLabel: 'Next Week',
      kind: 'task',
      agentId: 'user',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
    {
      id: 'r1',
      title: 'Standup call',
      notes: '',
      priority: 'high',
      status: 'pending',
      dueLabel: 'Today, 10:30 AM IST',
      kind: 'reminder',
      remindAt: '2026-12-15T05:00:00.000Z', // 10:30 IST today
      agentId: 'user',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
    {
      id: 'r2',
      title: 'Done morning stretch',
      notes: '',
      priority: 'low',
      status: 'completed',
      dueLabel: 'Today',
      kind: 'reminder',
      remindAt: '2026-12-15T02:00:00.000Z',
      agentId: 'user',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    },
  ];

  const summary = collectTodaysTasksAndReminders(tasks, now);
  assert.equal(summary.todaysTasks.length, 1);
  assert.equal(summary.todaysTasks[0].title, 'Pay broadband bill');
  assert.equal(summary.todaysReminders.length, 1);
  assert.equal(summary.todaysReminders[0].title, 'Standup call');
  assert.match(summary.formattedSummary, /Pay broadband bill/);
  assert.match(summary.formattedSummary, /Standup call/);
});

test('matchRoutineByVoiceCommand and findDueScheduledRoutines match voice and IST schedules accurately', () => {
  const briefing = createDefaultDailyBriefingRoutine();
  briefing.scheduleEnabled = true;
  briefing.scheduleTimeIst = '08:00';
  briefing.lastScheduledRunDateIst = null;

  assert.equal(
    matchRoutineByVoiceCommand('Jarvis run daily briefing', [briefing])?.id,
    briefing.id
  );
  assert.equal(
    matchRoutineByVoiceCommand('what is the capital of France', [briefing]),
    null
  );

  // 08:00 IST = 02:30 UTC
  const ist0800 = new Date('2026-12-15T02:30:00.000Z');
  const due = findDueScheduledRoutines([briefing], ist0800);
  assert.equal(due.length, 1);
  assert.equal(due[0].id, briefing.id);

  // Already ran today IST -> should not re-trigger same IST day
  briefing.lastScheduledRunDateIst = getIstDateKey(ist0800);
  assert.equal(findDueScheduledRoutines([briefing], ist0800).length, 0);
});
