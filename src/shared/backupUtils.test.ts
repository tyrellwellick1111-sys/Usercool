import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKUP_REMINDER_SNOOZE_MS,
  buildFullBackupPayload,
  getBackupReminderSnoozeUntil,
  getDaysSinceLastBackup,
  JARVIS_BACKUP_FORMAT,
  JARVIS_BACKUP_VERSION,
  parseBackupTimestampMs,
  shouldShowWeeklyBackupReminder,
  validateAndApplyBackupToWorkspace,
  WEEKLY_BACKUP_INTERVAL_MS,
} from './backupUtils.ts';
import {
  createDefaultDailyBriefingRoutine,
  DAILY_BRIEFING_ROUTINE_ID,
} from './automationUtils.ts';
import { formatUserFriendlyError } from './jarvisLogic.ts';
import { DEFAULT_VOICE_SETTINGS } from './voiceUtils.ts';
import type { WorkspaceState } from './types.ts';

function makeWorkspaceFixture(): WorkspaceState {
  const now = '2026-12-15T05:00:00.000Z';
  return {
    activeSessionId: 'session-1',
    sessions: [],
    memories: [
      {
        id: 'mem-1',
        title: 'Tablet setup',
        content: 'Runs on Samsung Galaxy Tab S9 in dark mode',
        tier: 'core',
        category: 'device',
        tags: ['tablet'],
        importance: 4,
        pinned: true,
        accessCount: 2,
        sourceAgent: 'user',
        createdAt: now,
        updatedAt: now,
      },
    ],
    tasks: [
      {
        id: 'task-1',
        title: 'Drink water',
        notes: 'Every afternoon',
        priority: 'medium',
        status: 'pending',
        dueLabel: '04:00 PM IST',
        kind: 'reminder',
        remindAt: '2026-12-15T10:30:00.000Z',
        repeat: 'daily',
        snoozedUntil: null,
        triggeredAt: null,
        missed: false,
        agentId: 'planner',
        createdAt: now,
        updatedAt: now,
      },
    ],
    notes: [
      {
        id: 'note-1',
        title: 'Exam prep note',
        content: 'Revise OS scheduling algorithms',
        tags: ['study'],
        sourceAgent: 'user',
        createdAt: now,
        updatedAt: now,
      },
    ],
    agents: [],
    pendingActions: [],
    agentRuns: [],
    routines: [
      createDefaultDailyBriefingRoutine(now),
      {
        id: 'routine-1',
        title: 'Evening check-in',
        description: 'Read today tasks and summarize',
        plainText: 'Evening check-in: read today tasks, summarize',
        steps: [
          { id: 's1', kind: 'read_tasks_reminders', label: 'Read tasks' },
          { id: 's2', kind: 'summarize', label: 'Summarize' },
        ],
        voiceTrigger: 'evening check-in',
        scheduleEnabled: true,
        scheduleTimeIst: '20:00',
        builtIn: false,
        lastScheduledRunDateIst: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
    automationRuns: [],
    securitySettings: {
      requireExternalApproval: true,
      requireMemoryApproval: false,
      allowWebGrounding: true,
    },
    voiceSettings: {
      ...DEFAULT_VOICE_SETTINGS,
      voiceStyle: 'tyler',
      voiceName: 'Fenrir',
      handsFreeMode: true,
    },
    lastBackupAt: null,
  };
}

test('buildFullBackupPayload exports workspace state and strips secrets/passcode/API keys', () => {
  const ws = makeWorkspaceFixture() as WorkspaceState & Record<string, unknown>;
  ws.adminAuthHash = 'scrypt$secret_hash_value';
  ws.apiKey = 'AIzaSyFakeKey12345678901234567890';
  ws.passcode = 'supersecret';
  ws.token = 'bearer-secret';
  (ws.memories[0] as unknown as Record<string, unknown>).secret = 'leak';

  const backup = buildFullBackupPayload(ws, '2026-12-15T06:00:00.000Z');
  assert.equal(backup.format, JARVIS_BACKUP_FORMAT);
  assert.equal(backup.version, JARVIS_BACKUP_VERSION);
  assert.equal(backup.exportedAt, '2026-12-15T06:00:00.000Z');

  assert.equal(backup.data.memories.length, 1);
  assert.equal(backup.data.tasks.length, 1);
  assert.equal(backup.data.notes.length, 1);
  assert.equal(backup.data.routines.length, 2);
  assert.equal(backup.data.settings.voiceSettings.voiceStyle, 'tyler');
  assert.equal(backup.data.settings.securitySettings.requireExternalApproval, true);

  const serialized = JSON.stringify(backup);
  assert.equal(serialized.includes('adminAuthHash'), false);
  assert.equal(serialized.includes('scrypt$secret_hash_value'), false);
  assert.equal(serialized.includes('supersecret'), false);
  assert.equal(serialized.includes('AIzaSyFakeKey'), false);
  assert.equal(serialized.includes('bearer-secret'), false);
  assert.equal(
    'secret' in (backup.data.memories[0] as unknown as Record<string, unknown>),
    false
  );
});

test('validateAndApplyBackupToWorkspace rejects corrupt or wrong-format backups cleanly', () => {
  const draft = makeWorkspaceFixture();
  const badJson = validateAndApplyBackupToWorkspace({
    rawBackup: null,
    draft,
    mode: 'merge',
    createIdFn: (p) => `${p}-new`,
  });
  assert.equal(badJson.ok, false);

  const wrongFormat = validateAndApplyBackupToWorkspace({
    rawBackup: { format: 'other-app', version: 1, data: {} },
    draft,
    mode: 'merge',
    createIdFn: (p) => `${p}-new`,
  });
  assert.equal(wrongFormat.ok, false);
  assert.match(wrongFormat.error, /Unrecognized backup format/i);
});

test('validateAndApplyBackupToWorkspace merges new items, deduplicates, and blocks sensitive data', () => {
  const draft = makeWorkspaceFixture();
  const source = makeWorkspaceFixture();
  source.memories.push(
    {
      ...source.memories[0],
      id: 'mem-new',
      title: 'Coffee order',
      content: 'Black coffee without sugar',
    },
    {
      ...source.memories[0],
      id: 'mem-secret',
      title: 'Leaked key',
      content: 'My API key is AIzaSyD8392019384910293840192abc',
    }
  );
  if (source.routines?.[0]) {
    source.routines[0].scheduleEnabled = true;
    source.routines[0].scheduleTimeIst = '07:30';
  }

  const backup = buildFullBackupPayload(source, '2026-12-15T06:10:00.000Z');
  let seq = 0;
  const res = validateAndApplyBackupToWorkspace({
    rawBackup: backup,
    draft,
    mode: 'merge',
    createIdFn: (p) => `${p}-${++seq}`,
    nowIso: '2026-12-15T06:15:00.000Z',
  });

  assert.equal(res.ok, true);
  assert.equal(res.summary.memoriesAdded, 1);
  assert.equal(res.summary.skippedSensitiveCount, 1);
  assert.ok(res.summary.skippedDuplicateCount >= 3);
  assert.equal(draft.memories.length, 2);

  const briefing = (draft.routines ?? []).find(
    (r) => r.id === DAILY_BRIEFING_ROUTINE_ID
  );
  assert.ok(briefing);
  assert.equal(briefing.scheduleEnabled, true);
  assert.equal(briefing.scheduleTimeIst, '07:30');
});

test('validateAndApplyBackupToWorkspace replace mode replaces collections while keeping Daily Briefing', () => {
  const draft = makeWorkspaceFixture();
  const replacementBackup = buildFullBackupPayload({
    ...makeWorkspaceFixture(),
    memories: [
      {
        id: 'mem-fresh',
        title: 'Fresh Start',
        content: 'Moved cleanly to new account',
        tier: 'core',
        category: 'project',
        tags: ['migration'],
        importance: 5,
        pinned: true,
        accessCount: 0,
        sourceAgent: 'user',
        createdAt: '2026-12-15T06:00:00.000Z',
        updatedAt: '2026-12-15T06:00:00.000Z',
      },
    ],
    tasks: [],
    notes: [],
    routines: [],
  });

  // Strip routines manually to verify Daily Briefing invariant even if empty in backup
  replacementBackup.data.routines = [];

  const res = validateAndApplyBackupToWorkspace({
    rawBackup: replacementBackup,
    draft,
    mode: 'replace',
    createIdFn: (p) => `${p}-r`,
    nowIso: '2026-12-15T06:20:00.000Z',
  });

  assert.equal(res.ok, true);
  assert.equal(draft.memories.length, 1);
  assert.equal(draft.memories[0].title, 'Fresh Start');
  assert.equal(draft.tasks.length, 0);
  assert.equal(draft.notes.length, 0);
  assert.equal(
    (draft.routines ?? []).some((r) => r.id === DAILY_BRIEFING_ROUTINE_ID),
    true
  );
});

test('formatUserFriendlyError produces plain-language errors for quota, network, and voice failures', () => {
  const quotaMsg = formatUserFriendlyError(
    new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for quota metric'),
    'chat'
  );
  assert.match(quotaMsg, /Free-tier AI limit reached/i);
  assert.doesNotMatch(quotaMsg, /RESOURCE_EXHAUSTED/);

  const netMsg = formatUserFriendlyError(new TypeError('Failed to fetch'), 'chat');
  assert.match(netMsg, /Check your internet connection/i);

  const micDeniedMsg = formatUserFriendlyError('not-allowed', 'voice');
  assert.match(micDeniedMsg, /Microphone permission is blocked/i);

  const noMicMsg = formatUserFriendlyError('audio-capture', 'voice');
  assert.match(noMicMsg, /No working microphone was found/i);

  const ttsMsg = formatUserFriendlyError('', 'tts');
  assert.match(ttsMsg, /Voice playback failed/i);
});

test('shouldShowWeeklyBackupReminder shows when never backed up or invalid timestamp', () => {
  const nowMs = Date.now();
  assert.equal(
    shouldShowWeeklyBackupReminder({ lastBackupAt: null, snoozedUntilMs: null, nowMs }),
    true
  );
  assert.equal(
    shouldShowWeeklyBackupReminder({
      lastBackupAt: undefined,
      snoozedUntilMs: null,
      nowMs,
    }),
    true
  );
  assert.equal(
    shouldShowWeeklyBackupReminder({
      lastBackupAt: 'not-a-valid-date',
      snoozedUntilMs: null,
      nowMs,
    }),
    true
  );
  assert.equal(getDaysSinceLastBackup(null, nowMs), null);
  assert.equal(getDaysSinceLastBackup('invalid', nowMs), null);
});

test('shouldShowWeeklyBackupReminder enforces 7-day threshold using relative timestamps', () => {
  const nowMs = Date.now();
  const almostSevenDaysAgo = new Date(
    nowMs - WEEKLY_BACKUP_INTERVAL_MS + 1000
  ).toISOString();
  const exactlySevenDaysAgo = new Date(
    nowMs - WEEKLY_BACKUP_INTERVAL_MS
  ).toISOString();
  const tenDaysAgo = new Date(nowMs - 10 * 24 * 60 * 60 * 1000).toISOString();

  assert.equal(
    shouldShowWeeklyBackupReminder({
      lastBackupAt: almostSevenDaysAgo,
      snoozedUntilMs: null,
      nowMs,
    }),
    false
  );
  assert.equal(
    shouldShowWeeklyBackupReminder({
      lastBackupAt: exactlySevenDaysAgo,
      snoozedUntilMs: null,
      nowMs,
    }),
    true
  );
  assert.equal(
    shouldShowWeeklyBackupReminder({
      lastBackupAt: tenDaysAgo,
      snoozedUntilMs: null,
      nowMs,
    }),
    true
  );
  assert.equal(getDaysSinceLastBackup(almostSevenDaysAgo, nowMs), 6);
  assert.equal(getDaysSinceLastBackup(exactlySevenDaysAgo, nowMs), 7);
  assert.equal(getDaysSinceLastBackup(tenDaysAgo, nowMs), 10);
});

test('Later snooze hides reminder for 1 day and falls back cleanly on invalid snooze', () => {
  const nowMs = Date.now();
  const snoozeUntil = getBackupReminderSnoozeUntil(nowMs);
  assert.equal(snoozeUntil - nowMs, BACKUP_REMINDER_SNOOZE_MS);

  const overdueIso = new Date(nowMs - 10 * 24 * 60 * 60 * 1000).toISOString();
  assert.equal(
    shouldShowWeeklyBackupReminder({
      lastBackupAt: overdueIso,
      snoozedUntilMs: snoozeUntil,
      nowMs: snoozeUntil - 1,
    }),
    false
  );
  assert.equal(
    shouldShowWeeklyBackupReminder({
      lastBackupAt: overdueIso,
      snoozedUntilMs: snoozeUntil,
      nowMs: snoozeUntil,
    }),
    true
  );
  assert.equal(
    shouldShowWeeklyBackupReminder({
      lastBackupAt: null,
      snoozedUntilMs: snoozeUntil,
      nowMs,
    }),
    false
  );

  // Invalid snooze values safely show the reminder
  assert.equal(parseBackupTimestampMs(''), null);
  assert.equal(parseBackupTimestampMs('abc'), null);
  assert.equal(parseBackupTimestampMs(0), null);
  assert.equal(parseBackupTimestampMs(-100), null);
  assert.equal(parseBackupTimestampMs(String(snoozeUntil)), snoozeUntil);
  assert.equal(
    shouldShowWeeklyBackupReminder({
      lastBackupAt: null,
      snoozedUntilMs: Number.NaN,
      nowMs,
    }),
    true
  );
});

