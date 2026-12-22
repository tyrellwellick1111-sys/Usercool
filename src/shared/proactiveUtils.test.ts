import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_AGENTS } from './agents.ts';
import {
  buildFullBackupPayload,
  validateAndApplyBackupToWorkspace,
} from './backupUtils.ts';
import {
  buildTodaySnapshot,
  buildWeeklySummaryReport,
  DEFAULT_NUDGE_SETTINGS,
  evaluateDueNudge,
  isWeeklySummaryRequest,
  MAX_DAILY_NUDGES,
  normalizeNudgeSettings,
  recordNudgeFired,
  tryHandleWeeklySummaryCommand,
} from './proactiveUtils.ts';
import { buildIstUtcDate } from './reminderUtils.ts';
import type { TaskItem, WorkspaceState } from './types.ts';

function makeTask(overrides: Partial<TaskItem> & { id: string; title: string }): TaskItem {
  const now = '2026-12-16T06:00:00.000Z';
  return {
    notes: '',
    priority: 'medium',
    status: 'pending',
    dueLabel: 'Today',
    kind: 'task',
    remindAt: null,
    repeat: 'none',
    snoozedUntil: null,
    triggeredAt: null,
    missed: false,
    agentId: 'user',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeWorkspace(tasks: TaskItem[] = []): WorkspaceState {
  const now = '2026-12-16T06:00:00.000Z';
  return {
    memories: [],
    tasks,
    notes: [],
    pendingActions: [],
    agents: DEFAULT_AGENTS.map((a) => ({ ...a })),
    sessions: [
      {
        id: 'sess-b',
        title: 'Main',
        activeAgentId: 'auto',
        messages: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
    activeSessionId: 'sess-b',
    voiceSettings: {
      ttsEnabled: false,
      ttsEngine: 'browser',
      voiceName: 'Puck',
      voiceStyle: 'friendly',
      autoSendVoice: true,
      handsFreeMode: false,
      speechRate: 1.0,
    },
    securitySettings: {
      requireExternalApproval: true,
      requireMemoryApproval: false,
      allowWebGrounding: true,
    },
    nudgeSettings: structuredClone(DEFAULT_NUDGE_SETTINGS),
    agentRuns: [],
    routines: [],
    automationRuns: [],
  };
}

test('buildTodaySnapshot generates IST time-of-day greetings, counts, and honest priority suggestion', () => {
  const morningIst = buildIstUtcDate(2026, 12, 16, 8, 15, 0);
  const afternoonIst = buildIstUtcDate(2026, 12, 16, 14, 20, 0);
  const eveningIst = buildIstUtcDate(2026, 12, 16, 19, 10, 0);
  const nightIst = buildIstUtcDate(2026, 12, 16, 23, 5, 0);

  assert.equal(buildTodaySnapshot({ tasks: [], now: morningIst }).greeting, 'Good morning');
  assert.equal(buildTodaySnapshot({ tasks: [], now: afternoonIst }).greeting, 'Good afternoon');
  assert.equal(buildTodaySnapshot({ tasks: [], now: eveningIst }).greeting, 'Good evening');
  assert.match(buildTodaySnapshot({ tasks: [], now: nightIst }).greeting, /Good night/);

  const missedRem = makeTask({
    id: 'rem-missed',
    title: 'Take morning vitamin',
    kind: 'reminder',
    dueLabel: 'Today, 7:30 AM IST',
    remindAt: buildIstUtcDate(2026, 12, 16, 7, 30, 0).toISOString(),
    missed: true,
  });
  const upcomingRem = makeTask({
    id: 'rem-up',
    title: 'Call dentist',
    kind: 'reminder',
    dueLabel: 'Today, 5:00 PM IST',
    remindAt: buildIstUtcDate(2026, 12, 16, 17, 0, 0).toISOString(),
  });
  const highTask = makeTask({
    id: 'task-hi',
    title: 'Submit electricity bill',
    priority: 'high',
    dueLabel: 'Today',
  });

  const snap = buildTodaySnapshot({
    tasks: [upcomingRem, highTask, missedRem],
    now: morningIst,
  });

  assert.equal(snap.missedReminders.length, 1);
  assert.equal(snap.remindersToday.length, 1);
  assert.equal(snap.tasksDueToday.length, 1);
  assert.match(snap.suggestion, /Take morning vitamin/i);

  // Without missed reminders, suggestion prioritizes high-priority task
  const snapNoMissed = buildTodaySnapshot({
    tasks: [upcomingRem, highTask],
    now: morningIst,
  });
  assert.match(snapNoMissed.suggestion, /Submit electricity bill/i);
});

test('Gentle nudges start OFF, honor custom IST times, turn off cleanly, and strictly cap at 3 per IST day', () => {
  assert.equal(DEFAULT_NUDGE_SETTINGS.water.enabled, false);
  assert.equal(DEFAULT_NUDGE_SETTINGS.break.enabled, false);
  assert.equal(DEFAULT_NUDGE_SETTINGS.sleep.enabled, false);
  assert.equal(MAX_DAILY_NUDGES, 3);

  const settings = normalizeNudgeSettings({
    water: { enabled: true, timeIst: '10:30' },
    break: { enabled: true, timeIst: '15:45' },
    sleep: { enabled: true, timeIst: '22:15' },
  });

  // Before 10:30 IST: nothing due
  assert.equal(
    evaluateDueNudge({
      nudgeSettings: settings,
      now: buildIstUtcDate(2026, 12, 16, 10, 29, 0),
    }),
    null
  );

  // At 10:35 IST (within 30m window): water nudge fires
  const waterTime = buildIstUtcDate(2026, 12, 16, 10, 35, 0);
  const due1 = evaluateDueNudge({ nudgeSettings: settings, now: waterTime });
  assert.ok(due1);
  assert.equal(due1.kind, 'water');
  assert.equal(due1.countToday, 1);

  const ack1 = recordNudgeFired(settings, 'water', waterTime);
  assert.equal(ack1.accepted, true);
  assert.equal(ack1.settings.firedTodayCount, 1);

  // Turning off water means even before recording or on toggle it won't fire again
  const disabledBreak = {
    ...ack1.settings,
    break: { enabled: false, timeIst: '15:45' },
  };
  assert.equal(
    evaluateDueNudge({
      nudgeSettings: disabledBreak,
      now: buildIstUtcDate(2026, 12, 16, 15, 50, 0),
    }),
    null
  );

  // Record 2nd and 3rd nudges on same IST day
  const breakTime = buildIstUtcDate(2026, 12, 16, 15, 50, 0);
  const ack2 = recordNudgeFired(ack1.settings, 'break', breakTime);
  assert.equal(ack2.accepted, true);
  assert.equal(ack2.settings.firedTodayCount, 2);

  const sleepTime = buildIstUtcDate(2026, 12, 16, 22, 20, 0);
  const ack3 = recordNudgeFired(ack2.settings, 'sleep', sleepTime);
  assert.equal(ack3.accepted, true);
  assert.equal(ack3.settings.firedTodayCount, 3);

  // 4th attempt on same IST day MUST be blocked cleanly
  const extraDaySettings = {
    ...ack3.settings,
    water: { enabled: true, timeIst: '22:25' },
    lastFiredKinds: { break: '2026-12-16', sleep: '2026-12-16' }, // even if kind cleared, total count=3 blocks!
  };
  assert.equal(
    evaluateDueNudge({
      nudgeSettings: extraDaySettings,
      now: buildIstUtcDate(2026, 12, 16, 22, 26, 0),
    }),
    null
  );
  const ack4 = recordNudgeFired(extraDaySettings, 'water', sleepTime);
  assert.equal(ack4.accepted, false);
  assert.equal(ack4.settings.firedTodayCount, 3);

  // Next IST day resets cleanly
  const nextMorning = buildIstUtcDate(2026, 12, 17, 10, 31, 0);
  const nextDayDue = evaluateDueNudge({
    nudgeSettings: ack3.settings,
    now: nextMorning,
  });
  assert.ok(nextDayDue);
  assert.equal(nextDayDue.kind, 'water');
  assert.equal(nextDayDue.countToday, 1);
});

test('buildWeeklySummaryReport and tryHandleWeeklySummaryCommand report real completed, slipped, and next actions honestly', () => {
  const now = buildIstUtcDate(2026, 12, 16, 20, 0, 0);
  const completedRecently = makeTask({
    id: 'done-1',
    title: 'Prepare monthly budget sheet',
    status: 'completed',
    updatedAt: buildIstUtcDate(2026, 12, 14, 15, 0, 0).toISOString(),
  });
  const missedRem = makeTask({
    id: 'slip-1',
    title: 'Pay broadband invoice',
    kind: 'reminder',
    dueLabel: 'Yesterday, 6:00 PM IST',
    remindAt: buildIstUtcDate(2026, 12, 15, 18, 0, 0).toISOString(),
    missed: true,
  });
  const nextHigh = makeTask({
    id: 'next-1',
    title: 'Renew health insurance',
    priority: 'high',
    dueLabel: 'Tomorrow',
  });

  const ws = makeWorkspace([completedRecently, missedRem, nextHigh]);

  // Casual chat must NOT trigger weekly summary
  assert.equal(isWeeklySummaryRequest('hi'), false);
  assert.equal(isWeeklySummaryRequest('how are you doing today?'), false);
  assert.equal(
    tryHandleWeeklySummaryCommand({ prompt: 'hello', workspace: ws, now }),
    null
  );

  // Explicit request triggers deterministic verified summary
  const res = tryHandleWeeklySummaryCommand({
    prompt: 'Give me my weekly summary',
    workspace: ws,
    now,
  });
  assert.ok(res);
  assert.equal(res.report.completedTasks.length, 1);
  assert.equal(res.report.slippedItems.length, 1);
  assert.equal(res.report.nextActions.length, 2);
  assert.match(res.replyText, /Prepare monthly budget sheet/);
  assert.match(res.replyText, /Pay broadband invoice/);
  assert.match(res.replyText, /Renew health insurance/);

  // Empty workspace produces honest zero-state summary
  const emptyReport = buildWeeklySummaryReport(makeWorkspace([]), now);
  assert.equal(emptyReport.completedTasks.length, 0);
  assert.equal(emptyReport.slippedItems.length, 0);
  assert.match(emptyReport.plainText, /No tasks or reminders were marked completed/);
  assert.match(emptyReport.plainText, /Nothing slipped/);
});

test('Full backup export and restore preserve Gentle Nudge settings cleanly without secrets', () => {
  const ws = makeWorkspace();
  ws.nudgeSettings = normalizeNudgeSettings({
    water: { enabled: true, timeIst: '10:15' },
    break: { enabled: false, timeIst: '16:00' },
    sleep: { enabled: true, timeIst: '22:45' },
    speakAloud: true,
  });

  const payload = buildFullBackupPayload(ws, '2026-12-16T10:00:00.000Z');
  assert.equal(payload.data.settings.nudgeSettings?.water.enabled, true);
  assert.equal(payload.data.settings.nudgeSettings?.water.timeIst, '10:15');
  assert.equal(payload.data.settings.nudgeSettings?.sleep.enabled, true);
  assert.equal(payload.data.settings.nudgeSettings?.speakAloud, true);

  const targetDraft = makeWorkspace();
  const applied = validateAndApplyBackupToWorkspace({
    rawBackup: payload,
    draft: targetDraft,
    mode: 'replace',
    createIdFn: (p) => `${p}-1`,
  });
  assert.equal(applied.ok, true);
  assert.equal(targetDraft.nudgeSettings?.water.enabled, true);
  assert.equal(targetDraft.nudgeSettings?.water.timeIst, '10:15');
  assert.equal(targetDraft.nudgeSettings?.sleep.timeIst, '22:45');
  assert.equal(targetDraft.nudgeSettings?.speakAloud, true);
});
