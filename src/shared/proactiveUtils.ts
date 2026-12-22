import {
  collectTodaysTasksAndReminders,
  getIstDateKey,
  getIstGreetingByTime,
  isValidIstScheduleTime,
} from './automationUtils.ts';
import { sanitizeText } from './jarvisLogic.ts';
import {
  addIstDays,
  buildIstUtcDate,
  formatIstDueLabel,
  getEffectiveReminderIso,
  getIstDateParts,
  getIstDayKey,
  isReminderMissed,
} from './reminderUtils.ts';
import type {
  ActiveInAppNudge,
  AgentToolExecution,
  NudgeKind,
  NudgePreference,
  NudgeSettings,
  TaskItem,
  TodaySummarySnapshot,
  VoiceStyle,
  WeeklySummaryReport,
  WorkspaceState,
} from './types.ts';

export const MAX_DAILY_NUDGES = 3;
export const NUDGE_TRIGGER_WINDOW_MINUTES = 30;
export const NUDGE_KINDS: readonly NudgeKind[] = ['water', 'break', 'sleep'];

export const NUDGE_CATALOG: Record<
  NudgeKind,
  {
    label: string;
    title: string;
    message: string;
    defaultTimeIst: string;
    description: string;
  }
> = {
  water: {
    label: 'Water',
    title: 'Hydration Check',
    message: 'Take a quick sip of water to stay fresh and focused.',
    defaultTimeIst: '11:00',
    description: 'Gentle reminder to drink water during your day.',
  },
  break: {
    label: 'Break',
    title: 'Stretch & Screen Break',
    message: 'Step back from the screen for 2–3 minutes and stretch your shoulders.',
    defaultTimeIst: '16:00',
    description: 'Short posture and eye rest pause in the afternoon.',
  },
  sleep: {
    label: 'Sleep at night',
    title: 'Wind Down for Sleep',
    message: 'It is getting late — wrap up for today and get some rest.',
    defaultTimeIst: '22:30',
    description: 'Gentle night cue to close work and protect your sleep.',
  },
};

export const DEFAULT_NUDGE_SETTINGS: NudgeSettings = {
  water: { enabled: false, timeIst: NUDGE_CATALOG.water.defaultTimeIst },
  break: { enabled: false, timeIst: NUDGE_CATALOG.break.defaultTimeIst },
  sleep: { enabled: false, timeIst: NUDGE_CATALOG.sleep.defaultTimeIst },
  speakAloud: false,
  firedDateIst: null,
  firedTodayCount: 0,
  lastFiredKinds: {},
};

function normalizeSingleNudge(
  raw: unknown,
  fallback: NudgePreference
): NudgePreference {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled;
  const timeCandidate = typeof obj.timeIst === 'string' ? obj.timeIst.trim() : '';
  return {
    enabled,
    timeIst: isValidIstScheduleTime(timeCandidate) ? timeCandidate : fallback.timeIst,
  };
}

export function normalizeNudgeSettings(
  raw: unknown,
  now: Date = new Date()
): NudgeSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const todayKey = getIstDateKey(now);
  const rawDate =
    typeof obj.firedDateIst === 'string' ? obj.firedDateIst.trim() : null;
  const isSameDay = rawDate === todayKey;

  const rawLastKinds =
    obj.lastFiredKinds && typeof obj.lastFiredKinds === 'object'
      ? (obj.lastFiredKinds as Record<string, unknown>)
      : {};
  const lastFiredKinds: Partial<Record<NudgeKind, string>> = {};
  for (const kind of NUDGE_KINDS) {
    const val = rawLastKinds[kind];
    if (typeof val === 'string' && val === todayKey) {
      lastFiredKinds[kind] = val;
    }
  }

  const rawCount =
    isSameDay && typeof obj.firedTodayCount === 'number' && Number.isFinite(obj.firedTodayCount)
      ? Math.max(0, Math.min(MAX_DAILY_NUDGES, Math.floor(obj.firedTodayCount)))
      : 0;
  const effectiveCount = isSameDay
    ? Math.min(MAX_DAILY_NUDGES, Math.max(rawCount, Object.keys(lastFiredKinds).length))
    : 0;

  return {
    water: normalizeSingleNudge(obj.water, DEFAULT_NUDGE_SETTINGS.water),
    break: normalizeSingleNudge(obj.break, DEFAULT_NUDGE_SETTINGS.break),
    sleep: normalizeSingleNudge(obj.sleep, DEFAULT_NUDGE_SETTINGS.sleep),
    speakAloud: typeof obj.speakAloud === 'boolean' ? obj.speakAloud : false,
    firedDateIst: isSameDay ? todayKey : null,
    firedTodayCount: effectiveCount,
    lastFiredKinds,
  };
}

export function formatIstTime24To12(hhmm: string): string {
  if (!isValidIstScheduleTime(hhmm)) return hhmm;
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  const ampm = h >= 12 ? 'PM' : 'AM';
  return `${hour12}:${mStr} ${ampm} IST`;
}

export function formatIstHeaderDateTime(now: Date = new Date()): string {
  const p = getIstDateParts(now);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const hour12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  const ampm = p.hour >= 12 ? 'PM' : 'AM';
  return `${days[p.dayOfWeek]}, ${p.day} ${months[p.month - 1]} · ${hour12}:${String(
    p.minute
  ).padStart(2, '0')} ${ampm} IST`;
}

export function formatProactiveGreeting(
  now: Date = new Date(),
  voiceStyle?: VoiceStyle
): string {
  const base = getIstGreetingByTime(now);
  if (voiceStyle === 'tyler') {
    const { hour } = getIstDateParts(now);
    if (hour >= 5 && hour < 12) return 'Good morning. Ready when you are.';
    if (hour >= 12 && hour < 17) return 'Good afternoon. Let us keep things moving.';
    if (hour >= 17 && hour < 22) return 'Good evening. What is next?';
    return 'Late evening IST — wrap up essentials and rest soon.';
  }
  return base;
}

function parseMinutesOfDay(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function buildTodaySuggestion(params: {
  tasksDueToday: TaskItem[];
  remindersToday: TaskItem[];
  missedReminders: TaskItem[];
  now?: Date;
}): string {
  const { tasksDueToday, remindersToday, missedReminders, now = new Date() } = params;
  const { hour } = getIstDateParts(now);

  if (missedReminders.length > 0) {
    const first = missedReminders[0];
    return `Clear missed reminder “${first.title}” first, or snooze it for 10 minutes.`;
  }

  const highPriority = tasksDueToday.find((t) => t.priority === 'high');
  if (highPriority) {
    return `Start with your high-priority task: “${highPriority.title}”.`;
  }

  if (tasksDueToday.length > 0) {
    return `Next up for today: “${tasksDueToday[0].title}” (${tasksDueToday.length} open).`;
  }

  if (remindersToday.length > 0) {
    const upcoming = [...remindersToday].sort((a, b) => {
      const aMs = new Date(getEffectiveReminderIso(a) ?? a.updatedAt).getTime();
      const bMs = new Date(getEffectiveReminderIso(b) ?? b.updatedAt).getTime();
      return aMs - bMs;
    })[0];
    return `Next reminder today: “${upcoming.title}” (${upcoming.dueLabel}).`;
  }

  if (hour >= 22 || hour < 5) {
    return 'Today’s queue is clear — unwind and get good rest tonight.';
  }

  return 'Nothing overdue right now — add a quick goal for today or check your Library.';
}

export function buildTodaySnapshot(params: {
  tasks: TaskItem[];
  nudgeSettings?: NudgeSettings;
  now?: Date;
  voiceStyle?: VoiceStyle;
}): TodaySummarySnapshot {
  const { tasks, nudgeSettings, now = new Date(), voiceStyle } = params;
  const normalizedNudges = normalizeNudgeSettings(nudgeSettings, now);
  const { todaysTasks, todaysReminders, missedReminders } =
    collectTodaysTasksAndReminders(tasks, now);

  const nudgesEnabledCount = NUDGE_KINDS.filter(
    (k) => normalizedNudges[k].enabled
  ).length;
  const nudgesUsedToday = normalizedNudges.firedTodayCount ?? 0;

  return {
    istDateKey: getIstDateKey(now),
    istDateTimeLabel: formatIstHeaderDateTime(now),
    greeting: formatProactiveGreeting(now, voiceStyle),
    tasksDueToday: todaysTasks,
    remindersToday: todaysReminders,
    missedReminders,
    suggestion: buildTodaySuggestion({
      tasksDueToday: todaysTasks,
      remindersToday: todaysReminders,
      missedReminders,
      now,
    }),
    nudgesEnabledCount,
    nudgesUsedToday,
    nudgesRemainingToday: Math.max(0, MAX_DAILY_NUDGES - nudgesUsedToday),
  };
}

export function evaluateDueNudge(params: {
  nudgeSettings?: NudgeSettings;
  now?: Date;
  localFiredKindsToday?: ReadonlySet<NudgeKind>;
  localFiredCountToday?: number;
}): ActiveInAppNudge | null {
  const {
    nudgeSettings,
    now = new Date(),
    localFiredKindsToday,
    localFiredCountToday = 0,
  } = params;

  const settings = normalizeNudgeSettings(nudgeSettings, now);
  const todayKey = getIstDateKey(now);
  const storedCount = settings.firedDateIst === todayKey ? settings.firedTodayCount ?? 0 : 0;
  const effectiveUsedToday = Math.max(storedCount, localFiredCountToday);

  if (effectiveUsedToday >= MAX_DAILY_NUDGES) {
    return null;
  }

  const p = getIstDateParts(now);
  const nowMinutes = p.hour * 60 + p.minute;

  for (const kind of NUDGE_KINDS) {
    const pref = settings[kind];
    if (!pref.enabled || !isValidIstScheduleTime(pref.timeIst)) continue;
    if (settings.lastFiredKinds?.[kind] === todayKey) continue;
    if (localFiredKindsToday?.has(kind)) continue;

    const scheduledMinutes = parseMinutesOfDay(pref.timeIst);
    const elapsedMinutes = nowMinutes - scheduledMinutes;
    if (elapsedMinutes >= 0 && elapsedMinutes <= NUDGE_TRIGGER_WINDOW_MINUTES) {
      const meta = NUDGE_CATALOG[kind];
      return {
        kind,
        title: meta.title,
        message: meta.message,
        scheduledTimeIst: pref.timeIst,
        triggeredAt: now.toISOString(),
        countToday: Math.min(MAX_DAILY_NUDGES, effectiveUsedToday + 1),
        maxPerDay: MAX_DAILY_NUDGES,
      };
    }
  }

  return null;
}

export function recordNudgeFired(
  rawSettings: NudgeSettings | undefined,
  kind: NudgeKind,
  now: Date = new Date()
): { accepted: boolean; settings: NudgeSettings; reason?: string } {
  const current = normalizeNudgeSettings(rawSettings, now);
  const todayKey = getIstDateKey(now);
  const used = current.firedDateIst === todayKey ? current.firedTodayCount ?? 0 : 0;

  if (used >= MAX_DAILY_NUDGES) {
    return {
      accepted: false,
      settings: current,
      reason: `Daily limit of ${MAX_DAILY_NUDGES} gentle nudges reached for today.`,
    };
  }

  if (current.lastFiredKinds?.[kind] === todayKey) {
    return {
      accepted: false,
      settings: current,
      reason: `${NUDGE_CATALOG[kind].label} nudge already shown today.`,
    };
  }

  const updated: NudgeSettings = {
    ...current,
    firedDateIst: todayKey,
    firedTodayCount: Math.min(MAX_DAILY_NUDGES, used + 1),
    lastFiredKinds: {
      ...(current.lastFiredKinds ?? {}),
      [kind]: todayKey,
    },
  };

  return {
    accepted: true,
    settings: updated,
  };
}

function formatShortIstDay(date: Date): string {
  const p = getIstDateParts(date);
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  return `${p.day} ${months[p.month - 1]}`;
}

export function buildWeeklySummaryReport(
  workspace: Pick<WorkspaceState, 'tasks' | 'automationRuns'>,
  now: Date = new Date()
): WeeklySummaryReport {
  const nowParts = getIstDateParts(now);
  const startDay = addIstDays(nowParts, -6);
  const windowStartDate = buildIstUtcDate(startDay.year, startDay.month, startDay.day, 0, 0, 0);
  const windowStartMs = windowStartDate.getTime();
  const nowMs = now.getTime();
  const todayKey = getIstDayKey(now);

  const windowLabel = `${formatShortIstDay(windowStartDate)} – ${formatShortIstDay(now)} (last 7 days IST)`;

  const tasks = workspace.tasks ?? [];
  const completedTasks: TaskItem[] = [];
  const completedReminders: TaskItem[] = [];
  const slippedItems: Array<{ task: TaskItem; reason: string }> = [];
  const activePool: TaskItem[] = [];

  for (const task of tasks) {
    const completedAtMs = new Date(task.updatedAt || task.createdAt).getTime();
    if (task.status === 'completed') {
      if (
        !Number.isNaN(completedAtMs) &&
        completedAtMs >= windowStartMs &&
        completedAtMs <= nowMs + 60_000
      ) {
        if (task.kind === 'reminder') {
          completedReminders.push(task);
        } else {
          completedTasks.push(task);
        }
      }
      continue;
    }

    activePool.push(task);

    if (task.kind === 'reminder') {
      const effectiveIso = getEffectiveReminderIso(task);
      const effectiveMs = effectiveIso ? new Date(effectiveIso).getTime() : NaN;
      if (task.missed || isReminderMissed(task, now)) {
        slippedItems.push({
          task,
          reason: `Missed reminder (${task.dueLabel || formatIstDueLabel(effectiveIso ?? task.updatedAt, now)})`,
        });
      } else if (!Number.isNaN(effectiveMs) && effectiveMs < nowMs - 60_000) {
        slippedItems.push({
          task,
          reason: `Overdue reminder (${formatIstDueLabel(effectiveIso!, now)})`,
        });
      }
      continue;
    }

    // Active regular task: detect slipped if explicitly labeled Yesterday or created before today & overdue-looking
    const dueLower = (task.dueLabel || '').toLowerCase();
    const createdMs = new Date(task.createdAt).getTime();
    if (dueLower.includes('yesterday')) {
      slippedItems.push({
        task,
        reason: `Due label: ${task.dueLabel}`,
      });
    } else if (
      task.remindAt &&
      !Number.isNaN(new Date(task.remindAt).getTime()) &&
      new Date(task.remindAt).getTime() < nowMs - 60_000 &&
      getIstDayKey(new Date(task.remindAt)) !== todayKey
    ) {
      slippedItems.push({
        task,
        reason: `Past due (${formatIstDueLabel(task.remindAt, now)})`,
      });
    } else if (!Number.isNaN(createdMs) && createdMs < windowStartMs) {
      slippedItems.push({
        task,
        reason: `Open for >7 days (${task.dueLabel || 'no due date'})`,
      });
    }
  }

  const completedRoutinesCount = (workspace.automationRuns ?? []).filter((run) => {
    const t = new Date(run.startedAt).getTime();
    return run.status === 'completed' && !Number.isNaN(t) && t >= windowStartMs && t <= nowMs + 60_000;
  }).length;

  // Build prioritized "what to do next" without inventing anything
  const slippedIds = new Set(slippedItems.map((s) => s.task.id));
  const nextActions: Array<{ task: TaskItem; reason: string }> = [];

  for (const s of slippedItems.slice(0, 2)) {
    nextActions.push({
      task: s.task,
      reason: `Recover slipped item (${s.reason})`,
    });
  }

  const remainingActive = activePool.filter((t) => !slippedIds.has(t.id));
  const priorityScore = (t: TaskItem): number => {
    let score = t.priority === 'high' ? 30 : t.priority === 'medium' ? 20 : 10;
    if (t.kind === 'reminder') score += 5;
    if ((t.dueLabel || '').toLowerCase().includes('today')) score += 6;
    return score;
  };
  remainingActive.sort((a, b) => priorityScore(b) - priorityScore(a));

  for (const item of remainingActive) {
    if (nextActions.length >= 5) break;
    nextActions.push({
      task: item,
      reason:
        item.kind === 'reminder'
          ? `Reminder · ${item.dueLabel}`
          : `${item.priority.toUpperCase()} priority · ${item.dueLabel || 'No due date'}`,
    });
  }

  const lines: string[] = [
    `Weekly Summary (${windowLabel})`,
    '',
    `1. What you completed (${completedTasks.length} tasks, ${completedReminders.length} reminders${
      completedRoutinesCount > 0 ? `, ${completedRoutinesCount} routines` : ''
    }):`,
  ];

  const allCompleted = [...completedTasks, ...completedReminders];
  if (allCompleted.length === 0) {
    lines.push('• No tasks or reminders were marked completed in the last 7 days.');
  } else {
    for (const item of allCompleted.slice(0, 8)) {
      lines.push(
        `• ${item.title}${item.kind === 'reminder' ? ' (reminder)' : ''}`
      );
    }
    if (allCompleted.length > 8) {
      lines.push(`• ...and ${allCompleted.length - 8} more completed.`);
    }
  }

  lines.push('', `2. What slipped (${slippedItems.length}):`);
  if (slippedItems.length === 0) {
    lines.push('• Nothing slipped — no overdue tasks or missed reminders.');
  } else {
    for (const s of slippedItems.slice(0, 8)) {
      lines.push(`• ${s.task.title} — ${s.reason}`);
    }
  }

  lines.push('', `3. What to do next (${nextActions.length}):`);
  if (nextActions.length === 0) {
    lines.push('• Your task queue is completely clear right now.');
  } else {
    for (const n of nextActions) {
      lines.push(`• ${n.task.title} (${n.reason})`);
    }
  }

  return {
    windowLabel,
    completedTasks,
    completedReminders,
    completedRoutinesCount,
    slippedItems,
    nextActions,
    plainText: lines.join('\n'),
  };
}

const WEEKLY_SUMMARY_PATTERNS: RegExp[] = [
  /\b(?:weekly|week(?:'s)?)\s+(?:summary|review|recap|report|brief(?:ing)?)\b/i,
  /\bsummary\s+of\s+(?:the|my|this)\s+week\b/i,
  /\bwhat\s+(?:did\s+i|have\s+i)\s+(?:complete|finish|get\s+done|miss|slip)\b.*\bweek\b/i,
  /\bwhat\s+slipped\b/i,
  /(?:साप्ताहिक\s*सारांश|इस\s*हफ्ते\s*(?:क्या|का)|हफ्ते\s*का\s*सारांश)/u,
];

export function isWeeklySummaryRequest(prompt: string): boolean {
  const clean = sanitizeText(prompt, 400).trim();
  if (!clean || clean.length > 220) return false;
  return WEEKLY_SUMMARY_PATTERNS.some((re) => re.test(clean));
}

export function tryHandleWeeklySummaryCommand(params: {
  prompt: string;
  workspace: Pick<WorkspaceState, 'tasks' | 'automationRuns'>;
  now?: Date;
}): {
  replyText: string;
  report: WeeklySummaryReport;
  toolsUsed: AgentToolExecution[];
} | null {
  const { prompt, workspace, now = new Date() } = params;
  if (!isWeeklySummaryRequest(prompt)) {
    return null;
  }

  const report = buildWeeklySummaryReport(workspace, now);
  return {
    replyText: report.plainText,
    report,
    toolsUsed: [
      {
        name: 'weekly_summary',
        summary: `Summarized ${report.completedTasks.length + report.completedReminders.length} completed, ${report.slippedItems.length} slipped, and ${report.nextActions.length} next items.`,
        status: 'verified',
        verified: true,
      },
    ],
  };
}
