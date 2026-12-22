import type {
  AgentToolExecution,
  MemoryItem,
  NoteItem,
  PendingAction,
  ReminderRepeat,
  TaskItem,
  TaskKind,
  TaskPriority,
  TaskStatus,
} from './types.ts';
import {
  detectSensitiveData,
  findExactTaskMatch,
  sanitizeText,
  verifyToolExecution,
} from './jarvisLogic.ts';

const IST_OFFSET_MS = 330 * 60_000;
const MISSED_GRACE_MS = 60_000;

export const REMINDER_ALERT_REPEAT_INTERVAL_MS = 10_000;
export const REMINDER_ALERT_MAX_DURATION_MS = 5 * 60_000;

export interface IstDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
  dayOfWeek: number; // 0 (Sun) - 6 (Sat)
}

export function getIstDateParts(date: Date = new Date()): IstDateParts {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    year: ist.getUTCFullYear(),
    month: ist.getUTCMonth() + 1,
    day: ist.getUTCDate(),
    hour: ist.getUTCHours(),
    minute: ist.getUTCMinutes(),
    second: ist.getUTCSeconds(),
    dayOfWeek: ist.getUTCDay(),
  };
}

export function buildIstUtcDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0
): Date {
  const utcMs =
    Date.UTC(year, month - 1, day, hour, minute, second, 0) - IST_OFFSET_MS;
  return new Date(utcMs);
}

export function addIstDays(
  parts: Pick<IstDateParts, 'year' | 'month' | 'day'>,
  days: number
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

export function getIstDayKey(date: Date): string {
  const p = getIstDateParts(date);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function formatIstTimeWithSeconds(isoOrDate: string | Date): string {
  const target = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(target.getTime())) return 'Scheduled';
  const targetParts = getIstDateParts(target);
  const hour12 = targetParts.hour % 12 === 0 ? 12 : targetParts.hour % 12;
  const ampm = targetParts.hour >= 12 ? 'PM' : 'AM';
  return `${hour12}:${String(targetParts.minute).padStart(2, '0')}:${String(
    targetParts.second
  ).padStart(2, '0')} ${ampm}`;
}

export function formatIstDueLabel(
  isoOrDate: string | Date,
  now: Date = new Date()
): string {
  const target = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(target.getTime())) return 'Scheduled';

  const targetParts = getIstDateParts(target);
  const todayKey = getIstDayKey(now);
  const tomorrowParts = addIstDays(getIstDateParts(now), 1);
  const tomorrowKey = `${tomorrowParts.year}-${String(
    tomorrowParts.month
  ).padStart(2, '0')}-${String(tomorrowParts.day).padStart(2, '0')}`;
  const targetKey = getIstDayKey(target);

  const hour12 = targetParts.hour % 12 === 0 ? 12 : targetParts.hour % 12;
  const ampm = targetParts.hour >= 12 ? 'PM' : 'AM';
  const secPart =
    targetParts.second !== 0
      ? `:${String(targetParts.second).padStart(2, '0')}`
      : '';
  const timeStr = `${hour12}:${String(targetParts.minute).padStart(2, '0')}${secPart} ${ampm} IST`;

  if (targetKey === todayKey) {
    return `Today, ${timeStr}`;
  }
  if (targetKey === tomorrowKey) {
    return `Tomorrow, ${timeStr}`;
  }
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
  return `${targetParts.day} ${months[targetParts.month - 1]}, ${timeStr}`;
}

export function formatDurationSummary(durationMs: number): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${days === 1 ? 'day' : 'days'}`);
  if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
  if (minutes > 0) parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
  if (seconds > 0 && days === 0) {
    parts.push(`${seconds} ${seconds === 1 ? 'second' : 'seconds'}`);
  }
  if (parts.length === 0) {
    return 'in 1 second';
  }
  return `in ${parts.slice(0, 2).join(' ')}`;
}

export function formatReminderConfirmationText(
  isoOrDate: string | Date,
  now: Date = new Date(),
  durationMs?: number
): string {
  const target = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(target.getTime())) return 'Reminder time unclear.';
  const diffMs =
    typeof durationMs === 'number' && Number.isFinite(durationMs)
      ? Math.max(1000, durationMs)
      : Math.max(1000, target.getTime() - now.getTime());
  const timeWithSec = formatIstTimeWithSeconds(target);
  const todayKey = getIstDayKey(now);
  const targetKey = getIstDayKey(target);
  const durationLabel = formatDurationSummary(diffMs);
  if (targetKey === todayKey) {
    return `Reminder set for ${timeWithSec} (${durationLabel})`;
  }
  const tomorrowParts = addIstDays(getIstDateParts(now), 1);
  const tomorrowKey = `${tomorrowParts.year}-${String(
    tomorrowParts.month
  ).padStart(2, '0')}-${String(tomorrowParts.day).padStart(2, '0')}`;
  const dayPrefix =
    targetKey === tomorrowKey
      ? 'Tomorrow, '
      : `${formatIstDueLabel(target, now).split(',')[0]}, `;
  return `Reminder set for ${dayPrefix}${timeWithSec} (${durationLabel})`;
}

export function formatReminderCountdown(
  isoOrDate: string | Date | null | undefined,
  nowMs: number = Date.now()
): string {
  if (!isoOrDate) return '';
  const target = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  const targetMs = target.getTime();
  if (Number.isNaN(targetMs)) return '';

  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    if (diffMs > -10_000) return 'Firing now';
    const overdueSec = Math.floor(Math.abs(diffMs) / 1000);
    if (overdueSec < 60) return `Overdue ${overdueSec}s`;
    const overdueMin = Math.floor(overdueSec / 60);
    if (overdueMin < 60) {
      return `Overdue ${overdueMin}m ${overdueSec % 60}s`;
    }
    const overdueHr = Math.floor(overdueMin / 60);
    return `Overdue ${overdueHr}h ${overdueMin % 60}m`;
  }

  const totalSec = Math.ceil(diffMs / 1000);
  const days = Math.floor(totalSec / 86_400);
  const hours = Math.floor((totalSec % 86_400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  if (days > 0) {
    return `${days}d ${hours}h ${mins}m left`;
  }
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s left`;
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s left`;
  }
  return `${secs}s left`;
}

export function getEffectiveReminderIso(task: TaskItem): string | null {
  if (task.snoozedUntil && !Number.isNaN(new Date(task.snoozedUntil).getTime())) {
    return task.snoozedUntil;
  }
  if (task.remindAt && !Number.isNaN(new Date(task.remindAt).getTime())) {
    return task.remindAt;
  }
  return null;
}

export function isReminderMissed(task: TaskItem, now: Date = new Date()): boolean {
  if (task.kind !== 'reminder' || task.status === 'completed') return false;
  if (task.triggeredAt) return false;
  const iso = getEffectiveReminderIso(task);
  if (!iso) return Boolean(task.missed);
  const dueMs = new Date(iso).getTime();
  return dueMs <= now.getTime() - MISSED_GRACE_MS;
}

export function reconcileMissedReminders(tasks: TaskItem[], now: Date = new Date()): boolean {
  let changed = false;
  for (const task of tasks) {
    if (task.kind === 'reminder' && task.status !== 'completed') {
      const shouldBeMissed = isReminderMissed(task, now);
      if (Boolean(task.missed) !== shouldBeMissed) {
        task.missed = shouldBeMissed;
        changed = true;
      }
    } else if (task.missed) {
      task.missed = false;
      changed = true;
    }
  }
  return changed;
}

export function computeNextRepeatIso(
  currentIso: string | null | undefined,
  repeat: ReminderRepeat,
  now: Date = new Date()
): string | null {
  if (repeat === 'none') return null;
  const stepDays = repeat === 'weekly' ? 7 : 1;
  const base =
    currentIso && !Number.isNaN(new Date(currentIso).getTime())
      ? new Date(currentIso)
      : now;
  const parts = getIstDateParts(base);
  let nextDate = buildIstUtcDate(
    parts.year,
    parts.month,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
  // Advance in IST wall-clock days until strictly in the future
  let guard = 0;
  while (nextDate.getTime() <= now.getTime() && guard < 400) {
    const nextParts = addIstDays(getIstDateParts(nextDate), stepDays);
    nextDate = buildIstUtcDate(
      nextParts.year,
      nextParts.month,
      nextParts.day,
      parts.hour,
      parts.minute,
      parts.second
    );
    guard += 1;
  }
  return nextDate.toISOString();
}

export type TasksPageBucket = 'today' | 'upcoming' | 'done';

export function getTaskPageBucket(
  task: TaskItem,
  now: Date = new Date()
): TasksPageBucket {
  if (task.status === 'completed') {
    return 'done';
  }
  const iso = getEffectiveReminderIso(task);
  if (iso) {
    const todayKey = getIstDayKey(now);
    const dueKey = getIstDayKey(new Date(iso));
    return dueKey <= todayKey ? 'today' : 'upcoming';
  }
  const due = (task.dueLabel || '').toLowerCase();
  if (
    /\b(tomorrow|kal|parso|next\s+week|this\s+week|next\s+month|upcoming|later)\b/.test(
      due
    ) ||
    /कल|परसों|अगले/.test(due)
  ) {
    return 'upcoming';
  }
  return 'today';
}

export interface ParsedIstReminderResult {
  ok: boolean;
  ambiguous: boolean;
  clarificationQuestion?: string;
  remindAt?: string;
  dueLabel?: string;
  durationMs?: number;
  confirmationText?: string;
  repeat: ReminderRepeat;
  matchedDateTime: boolean;
  strippedTitle: string;
}

const WEEKDAY_MAP: Record<string, number> = {
  sunday: 0,
  ravivar: 0,
  raviwar: 0,
  रविवार: 0,
  monday: 1,
  somvar: 1,
  somwar: 1,
  सोमवार: 1,
  tuesday: 2,
  mangalvar: 2,
  mangalwar: 2,
  मंगलवार: 2,
  wednesday: 3,
  budhvar: 3,
  budhwar: 3,
  बुधवार: 3,
  thursday: 4,
  guruvar: 4,
  guruwar: 4,
  गुरुवार: 4,
  friday: 5,
  shukravar: 5,
  shukrawar: 5,
  शुक्रवार: 5,
  saturday: 6,
  shanivar: 6,
  shaniwar: 6,
  शनिवार: 6,
};

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const DEVANAGARI_DIGITS: Record<string, string> = {
  '०': '0',
  '१': '1',
  '२': '2',
  '३': '3',
  '४': '4',
  '५': '5',
  '६': '6',
  '७': '7',
  '८': '8',
  '९': '9',
};

function normalizeDevanagariDigits(input: string): string {
  return input.replace(/[०-९]/g, (ch) => DEVANAGARI_DIGITS[ch] ?? ch);
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  'twenty-five': 25,
  'twenty five': 25,
  thirty: 30,
  'thirty-five': 35,
  'thirty five': 35,
  forty: 40,
  fourty: 40,
  'forty-five': 45,
  'forty five': 45,
  fifty: 50,
  sixty: 60,
  ninety: 90,
  half: 0.5,
  'half a': 0.5,
  'half an': 0.5,
  'one and a half': 1.5,
  'two and a half': 2.5,
  ek: 1,
  aik: 1,
  do: 2,
  teen: 3,
  tin: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
  panch: 5,
  chhah: 6,
  chhe: 6,
  che: 6,
  saat: 7,
  sat: 7,
  aath: 8,
  ath: 8,
  nau: 9,
  das: 10,
  gyarah: 11,
  barah: 12,
  terah: 13,
  chaudah: 14,
  pandrah: 15,
  bees: 20,
  pachees: 25,
  pachchis: 25,
  tees: 30,
  chalis: 40,
  chaalis: 40,
  paintalis: 45,
  pachaas: 50,
  pachas: 50,
  saath: 60,
  aadha: 0.5,
  aadhe: 0.5,
  adha: 0.5,
  adhe: 0.5,
  dedh: 1.5,
  derh: 1.5,
  dhai: 2.5,
  dhaai: 2.5,
  एक: 1,
  दो: 2,
  तीन: 3,
  चार: 4,
  पांच: 5,
  पाँच: 5,
  छह: 6,
  सात: 7,
  आठ: 8,
  नौ: 9,
  दस: 10,
  ग्यारह: 11,
  बारह: 12,
  पंद्रह: 15,
  पन्द्रह: 15,
  बीस: 20,
  पच्चीस: 25,
  तीस: 30,
  चालीस: 40,
  पचास: 50,
  साठ: 60,
  आधा: 0.5,
  आधे: 0.5,
  डेढ़: 1.5,
  डेढ: 1.5,
  ढाई: 2.5,
};

function parseQuantityToken(rawToken: string): number | null {
  const cleaned = normalizeDevanagariDigits(rawToken).trim().toLowerCase();
  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    const val = Number(cleaned);
    return Number.isFinite(val) && val > 0 ? val : null;
  }
  const mapped = NUMBER_WORDS[cleaned];
  return typeof mapped === 'number' && mapped > 0 ? mapped : null;
}

const NUMBER_WORD_PATTERN = Object.keys(NUMBER_WORDS)
  .sort((a, b) => b.length - a.length)
  .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'))
  .join('|');

const DURATION_UNIT_REGEX_PART =
  '(?:seconds?|secs?|sec|सेकंड|सेकेण्ड|सैकंड|minutes?|mins?|min|मिनट|hours?|hrs?|hr|ghante|ghanta|घंटे|घंटा|days?|din|दिन)';

const DURATION_TERM_REGEX = new RegExp(
  `(?:^|[\\s,;:(])(?:(?:in|after)\\s+)?(\\d+(?:\\.\\d+)?|${NUMBER_WORD_PATTERN})\\s*(${DURATION_UNIT_REGEX_PART})(?:\\s+(?:baad|mein|me|बाद|में|ke\\s+baad|के\\s+बाद))?(?=$|[\\s,.;:!?\\-])`,
  'gi'
);

function durationUnitToMs(unitRaw: string): number | null {
  const u = unitRaw.toLowerCase();
  if (u.startsWith('sec') || u.includes('सेकंड') || u.includes('सेकेण्ड') || u.includes('सैकंड')) {
    return 1000;
  }
  if (u.startsWith('min') || u.includes('मिनट')) {
    return 60_000;
  }
  if (u.startsWith('h') || u.startsWith('g') || u.includes('घंट')) {
    return 3_600_000;
  }
  if (u === 'day' || u === 'days' || u === 'din' || u === 'दिन') {
    return 86_400_000;
  }
  return null;
}

function replaceHourNumberWordsForBaje(input: string): string {
  const hourWords =
    'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|ek|do|teen|char|chaar|paanch|panch|chhah|chhe|saat|aath|nau|das|gyarah|barah|एक|दो|तीन|चार|पांच|पाँच|छह|सात|आठ|नौ|दस|ग्यारह|बारह';
  const re = new RegExp(
    `(^|[\\s,;:(])(${hourWords})(?=\\s+(?:baje|बजे|am|pm|a\\.m\\.|p\\.m\\.))`,
    'gi'
  );
  return input.replace(re, (full, prefix: string, word: string) => {
    const val = NUMBER_WORDS[word.toLowerCase()];
    return typeof val === 'number' ? `${prefix}${val}` : full;
  });
}

export function parseIstDateTimeFromText(
  rawText: string,
  now: Date = new Date()
): ParsedIstReminderResult {
  const text = normalizeDevanagariDigits(rawText.trim());
  const lower = text.toLowerCase();
  const istNow = getIstDateParts(now);

  // Repeat detection
  let repeat: ReminderRepeat = 'none';
  if (
    /\b(daily|every\s*day|everyday|roz|rozana|har\s*roz|har\s*din)\b/i.test(lower) ||
    /रोज़|रोज|हर\s*रोज़|हर\s*दिन/.test(text)
  ) {
    repeat = 'daily';
  } else if (
    /\b(weekly|every\s*week|har\s*hafte|har\s*week)\b/i.test(lower) ||
    /हर\s*हफ्ते|साप्ताहिक/.test(text)
  ) {
    repeat = 'weekly';
  }

  // 1. Deterministic relative duration extraction (supports seconds, minutes, hours, days + Hindi/English number words + compound durations)
  let totalDurationMs = 0;
  let workingAfterDurations = text;
  const durationMatches = [...text.matchAll(DURATION_TERM_REGEX)];
  if (durationMatches.length > 0) {
    let matchedAny = false;
    for (const m of durationMatches) {
      const qtyToken = m[1];
      const unitToken = m[2];
      const qty = parseQuantityToken(qtyToken);
      const unitMs = durationUnitToMs(unitToken);
      if (qty !== null && unitMs !== null) {
        totalDurationMs += Math.round(qty * unitMs);
        workingAfterDurations = workingAfterDurations.replace(m[0], ' ');
        matchedAny = true;
      }
    }
    if (matchedAny && totalDurationMs > 0) {
      const target = new Date(now.getTime() + totalDurationMs);
      const stripped = cleanupReminderTitle(workingAfterDurations);
      return {
        ok: true,
        ambiguous: false,
        remindAt: target.toISOString(),
        dueLabel: formatIstDueLabel(target, now),
        durationMs: totalDurationMs,
        confirmationText: formatReminderConfirmationText(target, now, totalDurationMs),
        repeat,
        matchedDateTime: true,
        strippedTitle: stripped,
      };
    }
  }

  // 2. Date / day resolution in IST
  let dayOffset: number | null = null;
  let explicitYmd: { year: number; month: number; day: number } | null = null;
  let dateTokenMatched = false;
  let workingText = replaceHourNumberWordsForBaje(text);

  if (/\b(parso|parson|day\s+after\s+tomorrow)\b/i.test(lower) || /परसों/.test(text)) {
    dayOffset = 2;
    dateTokenMatched = true;
    workingText = workingText.replace(
      /\b(parso|parson|day\s+after\s+tomorrow)\b|परसों/gi,
      ' '
    );
  } else if (/\b(kal|tomorrow)\b/i.test(lower) || /कल/.test(text)) {
    dayOffset = 1;
    dateTokenMatched = true;
    workingText = workingText.replace(/\b(kal|tomorrow)\b|कल/gi, ' ');
  } else if (/\b(aaj|today)\b/i.test(lower) || /आज/.test(text)) {
    dayOffset = 0;
    dateTokenMatched = true;
    workingText = workingText.replace(/\b(aaj|today)\b|आज/gi, ' ');
  } else {
    // Weekday match
    for (const [name, targetDow] of Object.entries(WEEKDAY_MAP)) {
      const re = new RegExp(`(?:^|\\s)(?:on\\s+|next\\s+)?${name}(?=\\s|$|[,.!?])`, 'i');
      if (re.test(workingText)) {
        let diff = (targetDow - istNow.dayOfWeek + 7) % 7;
        if (diff === 0) diff = 7;
        dayOffset = diff;
        dateTokenMatched = true;
        workingText = workingText.replace(re, ' ');
        break;
      }
    }

    // Explicit date (e.g., "15 Dec" / "15/12" / "2026-12-15")
    if (!dateTokenMatched) {
      const isoDateMatch = workingText.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
      const slashDateMatch = workingText.match(/\b(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](20\d{2}))?\b/);
      const monthNameMatch = workingText.match(
        /\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i
      );
      if (isoDateMatch) {
        explicitYmd = {
          year: Number(isoDateMatch[1]),
          month: Number(isoDateMatch[2]),
          day: Number(isoDateMatch[3]),
        };
        dateTokenMatched = true;
        workingText = workingText.replace(isoDateMatch[0], ' ');
      } else if (monthNameMatch) {
        const mNum = MONTH_MAP[monthNameMatch[2].toLowerCase()];
        const dNum = Number(monthNameMatch[1]);
        if (mNum && dNum >= 1 && dNum <= 31) {
          let yr = istNow.year;
          if (mNum < istNow.month || (mNum === istNow.month && dNum < istNow.day)) {
            yr += 1;
          }
          explicitYmd = { year: yr, month: mNum, day: dNum };
          dateTokenMatched = true;
          workingText = workingText.replace(monthNameMatch[0], ' ');
        }
      } else if (slashDateMatch) {
        const dNum = Number(slashDateMatch[1]);
        const mNum = Number(slashDateMatch[2]);
        const yr = slashDateMatch[3] ? Number(slashDateMatch[3]) : istNow.year;
        if (mNum >= 1 && mNum <= 12 && dNum >= 1 && dNum <= 31) {
          explicitYmd = { year: yr, month: mNum, day: dNum };
          dateTokenMatched = true;
          workingText = workingText.replace(slashDateMatch[0], ' ');
        }
      }
    }
  }

  // 3. Time-of-day qualifiers (Hindi + English)
  const hasMorning =
    /\b(subah|subha|morning|am|a\.m\.)\b/i.test(workingText) ||
    /सुबह/.test(workingText);
  const hasAfternoon =
    /\b(dopahar|afternoon)\b/i.test(workingText) || /दोपहर/.test(workingText);
  const hasEvening =
    /\b(shaam|sham|evening)\b/i.test(workingText) || /शाम/.test(workingText);
  const hasNight =
    /\b(raat|rat|night|pm|p\.m\.)\b/i.test(workingText) || /रात/.test(workingText);

  // 4. Clock time detection:
  // Supports: "5:30 pm", "5:30:15 pm", "17:30", "5 pm", "5 baje", "5:30 baje", "5 बजे", "at 5", "at 5:30"
  const timeMatch =
    workingText.match(
      /(?:^|\s)(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|baje|बजे)?(?=\s|$|[,.!?])/i
    ) ||
    workingText.match(
      /(?:^|\s)(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.|baje|बजे)(?=\s|$|[,.!?])/i
    ) ||
    workingText.match(
      /\b(?:at|@)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\b/i
    ) ||
    workingText.match(
      /(?:subah|subha|shaam|sham|dopahar|raat|morning|afternoon|evening|night|सुबह|शाम|दोपहर|रात)\s+(?:ko\s+)?(\d{1,2})(?::(\d{2}))?(?=\s|$|[,.!?])/i
    );

  if (!timeMatch) {
    // Check if user provided a day or vague part-of-day WITHOUT an exact clock time
    if (dateTokenMatched || hasMorning || hasAfternoon || hasEvening || hasNight || repeat !== 'none') {
      return {
        ok: false,
        ambiguous: true,
        clarificationQuestion:
          'Time clear nahi hai — kis exact time (IST) par reminder set karun? (e.g., 5:00 PM)',
        repeat,
        matchedDateTime: false,
        strippedTitle: cleanupReminderTitle(workingText),
      };
    }
    return {
      ok: false,
      ambiguous: false,
      repeat,
      matchedDateTime: false,
      strippedTitle: cleanupReminderTitle(workingText),
    };
  }

  const rawHour = Number(timeMatch[1]);
  const hasMinDigits = Boolean(timeMatch[2] && /^\d{1,2}$/.test(timeMatch[2]));
  const rawMinute = hasMinDigits ? Number(timeMatch[2]) : 0;
  const hasSecDigits = Boolean(timeMatch[3] && /^\d{1,2}$/.test(timeMatch[3]));
  const rawSecond = hasSecDigits ? Number(timeMatch[3]) : 0;
  const suffix = (
    timeMatch[4] ||
    (timeMatch[3] && !hasSecDigits ? timeMatch[3] : '') ||
    (timeMatch[2] && !hasMinDigits ? timeMatch[2] : '') ||
    ''
  ).toLowerCase();

  if (rawHour > 23 || rawMinute > 59 || rawSecond > 59) {
    return {
      ok: false,
      ambiguous: true,
      clarificationQuestion:
        'Yeh time valid nahi lag raha — sahi IST time batana (jaise 5:30 PM)?',
      repeat,
      matchedDateTime: false,
      strippedTitle: cleanupReminderTitle(workingText),
    };
  }

  let hour24 = rawHour;
  const isExplicitAm = suffix.startsWith('a') || hasMorning;
  const isExplicitPm =
    suffix.startsWith('p') || hasAfternoon || hasEvening || hasNight;
  const is24Hour = rawHour > 12 || rawHour === 0;

  if (!is24Hour && !isExplicitAm && !isExplicitPm) {
    const dayHint = dayOffset === 1 ? 'kal ' : dayOffset === 2 ? 'parso ' : '';
    const minStr = String(rawMinute).padStart(2, '0');
    return {
      ok: false,
      ambiguous: true,
      clarificationQuestion: `${dayHint}${rawHour}:${minStr} subah (AM) ya shaam/raat (PM) IST par set karun?`,
      repeat,
      matchedDateTime: false,
      strippedTitle: cleanupReminderTitle(workingText.replace(timeMatch[0], ' ')),
    };
  }

  if (!is24Hour) {
    if (isExplicitPm && hour24 < 12) {
      hour24 += 12;
    } else if (isExplicitAm && hour24 === 12) {
      hour24 = 0;
    }
  }

  let targetYmd = explicitYmd ?? addIstDays(istNow, dayOffset ?? 0);
  let targetDate = buildIstUtcDate(
    targetYmd.year,
    targetYmd.month,
    targetYmd.day,
    hour24,
    rawMinute,
    rawSecond
  );

  // If no explicit day was given and today's time has already passed (e.g. "daily at 8 AM" at 10 AM), roll to tomorrow
  if (!dateTokenMatched && !explicitYmd && targetDate.getTime() <= now.getTime()) {
    targetYmd = addIstDays(targetYmd, 1);
    targetDate = buildIstUtcDate(
      targetYmd.year,
      targetYmd.month,
      targetYmd.day,
      hour24,
      rawMinute,
      rawSecond
    );
  }

  workingText = workingText
    .replace(timeMatch[0], ' ')
    .replace(
      /\b(subah|subha|morning|dopahar|afternoon|shaam|sham|evening|raat|rat|night|baje|ko|pe|par|at|am|pm|a\.m\.|p\.m\.|daily|everyday|every\s*day|weekly|every\s*week|roz|rozana|har\s*roz|har\s*hafte)\b/gi,
      ' '
    )
    .replace(/सुबह|दोपहर|शाम|रात|बजे|को|पर|रोज़|रोज|हर\s*रोज़|हर\s*हफ्ते/g, ' ');

  const durationMs = Math.max(1000, targetDate.getTime() - now.getTime());

  return {
    ok: true,
    ambiguous: false,
    remindAt: targetDate.toISOString(),
    dueLabel: formatIstDueLabel(targetDate, now),
    durationMs,
    confirmationText: formatReminderConfirmationText(targetDate, now, durationMs),
    repeat,
    matchedDateTime: true,
    strippedTitle: cleanupReminderTitle(workingText),
  };
}

function cleanupReminderTitle(raw: string): string {
  let s = raw
    .replace(
      /\b(remind\s+me(\s+to)?|set\s+(a\s+)?reminder(\s+to|\s+for)?|reminder\s*:?|add\s+(?:a\s+)?reminder\s*:?|set\s+(?:a\s+)?timer(\s+for)?|yaad\s+dilana(\s+ki)?|yaad\s+dila\s+dena(\s+ki)?|yad\s+dilana(\s+ki)?|yad\s+dila(\s+do)?|mujhe|please|plz|bhai|yar|yaar|dost)\b/gi,
      ' '
    )
    .replace(
      /मुझे|याद\s*दिलाना|याद\s*दिला\s*देना|याद\s*दिला\s*दो|रिमाइंडर|कि/g,
      ' '
    )
    .replace(/^[\s:,\-–—]+|[\s:,\-–—]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > 0) {
    s = s.charAt(0).toUpperCase() + s.slice(1);
  }
  return sanitizeText(s, 140);
}

export function isExplicitReminderPhrase(prompt: string): boolean {
  const trimmed = prompt.trim();
  return (
    /\b(remind\s+me|set\s+(?:a\s+)?reminder|add\s+(?:a\s+)?reminder|reminder\s*:?|set\s+(?:a\s+)?timer|yaad\s+dila(?:na|o|\s+dena|\s+do)?|yad\s+dila(?:na|o)?|yaad\s+rakh(?:na)?)\b/i.test(
      trimmed
    ) || /याद\s*दिला|रिमाइंडर/.test(trimmed)
  );
}

export function isDurationOrScheduleReminderPrompt(
  prompt: string,
  now: Date = new Date()
): boolean {
  const trimmed = prompt.trim();
  if (!trimmed) return false;
  if (isExplicitReminderPhrase(trimmed)) return true;
  if (trimmed.endsWith('?')) return false;
  if (
    /^(what|why|how|who|when|where|which|explain|tell me|can you|could you|kya|kaise|kyu|kyon|kab|kahan)\b/i.test(
      trimmed
    )
  ) {
    return false;
  }
  const parsed = parseIstDateTimeFromText(trimmed, now);
  if (!parsed.ok || !parsed.remindAt) return false;
  const wordCount = trimmed.split(/\s+/).length;
  const hasScheduleCue =
    /(?:baad|mein|baje|बाद|में|बजे|kal|aaj|parso|कल|आज|परसों|subah|shaam|raat|सुबह|शाम|रात|\b(?:sec|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|ghanta|ghante|सेकंड|मिनट|घंटा|घंटे)\b)/i.test(
      trimmed
    );
  return hasScheduleCue && wordCount <= 12;
}

export function isTaskOrReminderCommandPrompt(prompt: string): boolean {
  const text = prompt.trim();
  if (!text) return false;
  if (isDurationOrScheduleReminderPrompt(text)) return true;
  return (
    /\b(task|tasks|todo|to-do|remind|reminder|reminders|snooze|yaad\s*dila|yad\s*dila|yaad\s*rakh|complete|mark\s+.*done|baje|rozana|har\s*roz|har\s*hafte|baad)\b/i.test(
      text
    ) || /याद\s*दिला|रिमाइंडर|टास्क|काम\s*जोड़|बजे|मिनट|सेकंड|घंट/.test(text)
  );
}

export interface ReminderAlertLoopState {
  taskId: string;
  startedAtMs: number;
  lastAlertAtMs: number;
  repeatCount: number;
  pausedForMic: boolean;
  missed: boolean;
}

export type ReminderAlertTickAction =
  | { type: 'noop' }
  | { type: 'repeat'; nextState: ReminderAlertLoopState }
  | { type: 'paused_for_mic'; nextState: ReminderAlertLoopState }
  | { type: 'mark_missed'; nextState: ReminderAlertLoopState };

export function createReminderAlertLoopState(
  taskId: string,
  nowMs: number
): ReminderAlertLoopState {
  return {
    taskId,
    startedAtMs: nowMs,
    lastAlertAtMs: nowMs,
    repeatCount: 1,
    pausedForMic: false,
    missed: false,
  };
}

export function evaluateReminderAlertTick(
  state: ReminderAlertLoopState,
  nowMs: number,
  micListening: boolean
): ReminderAlertTickAction {
  if (state.missed) {
    return { type: 'noop' };
  }
  const elapsedMs = nowMs - state.startedAtMs;
  if (elapsedMs >= REMINDER_ALERT_MAX_DURATION_MS) {
    return {
      type: 'mark_missed',
      nextState: {
        ...state,
        pausedForMic: false,
        missed: true,
      },
    };
  }

  const sinceLastMs = nowMs - state.lastAlertAtMs;
  if (sinceLastMs >= REMINDER_ALERT_REPEAT_INTERVAL_MS) {
    if (micListening) {
      if (state.pausedForMic) {
        return { type: 'noop' };
      }
      return {
        type: 'paused_for_mic',
        nextState: {
          ...state,
          pausedForMic: true,
        },
      };
    }
    return {
      type: 'repeat',
      nextState: {
        ...state,
        lastAlertAtMs: nowMs,
        repeatCount: state.repeatCount + 1,
        pausedForMic: false,
      },
    };
  }

  if (state.pausedForMic && !micListening) {
    return {
      type: 'repeat',
      nextState: {
        ...state,
        lastAlertAtMs: nowMs,
        repeatCount: state.repeatCount + 1,
        pausedForMic: false,
      },
    };
  }

  return { type: 'noop' };
}

export interface LocalTaskCommandOutcome {
  handled: boolean;
  replyText: string;
  addedTasks: TaskItem[];
  updatedTasks: TaskItem[];
  completedTaskIds: string[];
  deletedTaskIds: string[];
  queuedActions: PendingAction[];
  toolsUsed: AgentToolExecution[];
  addedMemories: MemoryItem[];
  updatedMemories: MemoryItem[];
  addedNotes: NoteItem[];
}

export function tryHandleNaturalTaskReminderCommand(params: {
  prompt: string;
  tasks: TaskItem[];
  memories?: MemoryItem[];
  notes?: NoteItem[];
  pendingActions?: PendingAction[];
  privateMode?: boolean;
  now?: Date;
  createIdFn: (prefix: string) => string;
}): LocalTaskCommandOutcome | null {
  const {
    prompt,
    tasks,
    memories = [],
    notes = [],
    pendingActions = [],
    privateMode = false,
    now = new Date(),
    createIdFn,
  } = params;
  const trimmed = prompt.trim();
  const lower = trimmed.toLowerCase();

  // Skip if user is asking for multi-step/compound web/code/calculator/notes orchestration
  if (
    /\b(calculate|sqrt|https?:\/\/|weather|news|search|research|latest|current|prices?|forecast|mausam|khabar|daam|email|draft\s+note|code|debug|delegate)\b/i.test(
      lower
    )
  ) {
    return null;
  }

  const nowIso = now.toISOString();
  const makeResult = (
    partial: Partial<LocalTaskCommandOutcome> & { replyText: string }
  ): LocalTaskCommandOutcome => ({
    handled: true,
    addedTasks: [],
    updatedTasks: [],
    completedTaskIds: [],
    deletedTaskIds: [],
    queuedActions: [],
    toolsUsed: [],
    addedMemories: [],
    updatedMemories: [],
    addedNotes: [],
    ...partial,
  });

  // 1. LIST TASKS / REMINDERS (safe even in Private Mode)
  const isListCmd =
    /^(?:list|show|get|what(?:'s| are)|view|check)\s+(?:my\s+|all\s+|today'?s?\s+|upcoming\s+|done\s+|completed\s+|missed\s+)?(?:tasks?|reminders?|to-?dos?)\b/i.test(
      trimmed
    ) ||
    /^(?:aaj\s+ke|mere|sabhi|saare)?\s*(?:tasks?|reminders?)\s*(?:dikhao|batao|list\s+karo|kya\s+hai)/i.test(
      trimmed
    ) ||
    /^(?:आज\s*के|मेरे)?\s*(?:टास्क|रिमाइंडर)\s*(?:दिखाओ|बताओ)/.test(trimmed);

  if (isListCmd) {
    reconcileMissedReminders(tasks, now);
    let bucketFilter: TasksPageBucket | 'all' | 'missed' = 'all';
    if (/\b(today|aaj|आज)\b/i.test(lower)) bucketFilter = 'today';
    else if (/\b(upcoming|tomorrow|kal|कल)\b/i.test(lower)) bucketFilter = 'upcoming';
    else if (/\b(done|completed|finished|पूर्ण)\b/i.test(lower)) bucketFilter = 'done';
    else if (/\b(missed)\b/i.test(lower)) bucketFilter = 'missed';

    const items = tasks.filter((t) => {
      if (bucketFilter === 'missed') return Boolean(t.missed);
      if (bucketFilter === 'all') return true;
      return getTaskPageBucket(t, now) === bucketFilter;
    });

    const toolExec: AgentToolExecution = {
      name: 'list_tasks',
      agentId: 'planner',
      summary: `Listed ${items.length} ${bucketFilter} item(s)`,
      detail: `${items.length} item(s)`,
      status: 'verified',
      verified: true,
    };

    if (items.length === 0) {
      return makeResult({
        replyText:
          bucketFilter === 'all'
            ? 'No tasks or reminders saved right now.'
            : `No ${bucketFilter} tasks or reminders found.`,
        toolsUsed: [toolExec],
      });
    }

    const lines = items.slice(0, 12).map((t) => {
      const kindLabel = t.kind === 'reminder' ? 'Reminder' : 'Task';
      const missedTag = t.missed ? ' [MISSED]' : '';
      const repeatTag = t.repeat && t.repeat !== 'none' ? ` [${t.repeat}]` : '';
      return `- [${t.status}] ${kindLabel}: ${t.title} (${t.dueLabel})${repeatTag}${missedTag} [ID: ${t.id}]`;
    });
    return makeResult({
      replyText: `Tasks & Reminders (${items.length}):\n${lines.join('\n')}`,
      toolsUsed: [toolExec],
    });
  }

  // 2. SNOOZE REMINDER (10 min default or specified minutes)
  const snoozeMatch = trimmed.match(
    /^(?:please\s+)?snooze(?:\s+(?:the\s+|my\s+)?reminder)?(?:\s+(.+?))?(?:\s+(?:for|by)\s+(\d{1,3})\s*(?:mins?|minutes?|m))?$/i
  );
  if (snoozeMatch || /\bsnooze\b/i.test(lower)) {
    if (privateMode) {
      return makeResult({
        replyText: 'Private Mode is ON: reminders cannot be modified or saved.',
      });
    }
    const minsMatch = trimmed.match(/(\d{1,3})\s*(?:mins?|minutes?|min|m)\b/i);
    const minutes = minsMatch ? Math.min(1440, Math.max(1, Number(minsMatch[1]))) : 10;
    const rawTarget = (snoozeMatch?.[1] || '')
      .replace(/(\d{1,3})\s*(?:mins?|minutes?|min|m)\b/i, '')
      .trim()
      .toLowerCase();

    const reminders = tasks.filter(
      (t) => t.kind === 'reminder' && t.status !== 'completed'
    );
    const target = rawTarget
      ? reminders.find(
          (t) =>
            t.id.toLowerCase() === rawTarget ||
            t.title.toLowerCase().includes(rawTarget)
        )
      : reminders.find((t) => t.missed || t.triggeredAt) ?? reminders[0];

    if (!target) {
      return makeResult({
        replyText: 'No active reminder found to snooze.',
        toolsUsed: [
          {
            name: 'snooze_reminder',
            agentId: 'planner',
            summary: 'No active reminder matched',
            detail: 'FAILED: not found',
            status: 'failed',
            verified: false,
          },
        ],
      });
    }

    const nextIso = new Date(now.getTime() + minutes * 60_000).toISOString();
    const updated: TaskItem = {
      ...target,
      remindAt: nextIso,
      snoozedUntil: nextIso,
      dueLabel: formatIstDueLabel(nextIso, now),
      triggeredAt: null,
      missed: false,
      updatedAt: nowIso,
    };

    return makeResult({
      replyText: `Snoozed reminder "${updated.title}" for ${minutes} minutes (${updated.dueLabel}).`,
      updatedTasks: [updated],
      toolsUsed: [
        {
          name: 'snooze_reminder',
          agentId: 'planner',
          summary: `Snoozed "${updated.title}" by ${minutes}m`,
          detail: updated.dueLabel,
          status: 'verified',
          verified: true,
        },
      ],
    });
  }

  // 3. COMPLETE TASK / REMINDER
  const completeMatch =
    trimmed.match(
      /^(?:complete|finish|mark\s+(?:done|completed)|done)\s+(?:task|reminder)?\s*:?\s*(.+)$/i
    ) ||
    trimmed.match(
      /^(?:mark)\s+(.+?)\s+(?:as\s+)?(?:done|completed)$/i
    );
  if (completeMatch?.[1]) {
    if (privateMode) {
      return makeResult({
        replyText: 'Private Mode is ON: tasks and reminders cannot be modified.',
      });
    }
    const query = completeMatch[1].trim().toLowerCase();
    const matched = tasks.find(
      (t) =>
        t.id.toLowerCase() === query || t.title.toLowerCase().includes(query)
    );
    if (!matched) {
      return makeResult({
        replyText: `No matching task or reminder found for "${completeMatch[1].trim()}".`,
        toolsUsed: [
          {
            name: 'complete_task',
            agentId: 'planner',
            summary: `No task matched "${completeMatch[1].trim()}"`,
            detail: 'FAILED',
            status: 'failed',
            verified: false,
          },
        ],
      });
    }

    if (
      matched.kind === 'reminder' &&
      matched.repeat &&
      matched.repeat !== 'none'
    ) {
      const nextIso = computeNextRepeatIso(matched.remindAt, matched.repeat, now);
      const updated: TaskItem = {
        ...matched,
        remindAt: nextIso,
        snoozedUntil: null,
        triggeredAt: null,
        missed: false,
        status: 'pending',
        dueLabel: nextIso ? formatIstDueLabel(nextIso, now) : matched.dueLabel,
        updatedAt: nowIso,
      };
      return makeResult({
        replyText: `Completed today's occurrence of "${updated.title}". Next ${updated.repeat} reminder set for ${updated.dueLabel}.`,
        updatedTasks: [updated],
        toolsUsed: [
          {
            name: 'complete_task',
            agentId: 'planner',
            summary: `Advanced ${updated.repeat} reminder "${updated.title}"`,
            detail: updated.dueLabel,
            status: 'verified',
            verified: true,
          },
        ],
      });
    }

    const updated: TaskItem = {
      ...matched,
      status: 'completed',
      missed: false,
      updatedAt: nowIso,
    };
    const verification = verifyToolExecution(
      'complete_task',
      { completed: true, taskId: matched.id },
      {
        memories,
        tasks: tasks.map((t) => (t.id === matched.id ? updated : t)),
        notes,
        queuedActions: pendingActions,
      }
    );
    return makeResult({
      replyText: `Marked "${matched.title}" as completed.`,
      completedTaskIds: [matched.id],
      updatedTasks: [updated],
      toolsUsed: [
        {
          name: 'complete_task',
          agentId: 'planner',
          summary: `Completed "${matched.title}"`,
          detail: verification.detail,
          status: verification.status,
          verified: verification.verified,
        },
      ],
    });
  }

  // 4. DELETE TASK / REMINDER (exact ID or exact full title + chat confirmation!)
  const deleteMatch = trimmed.match(
    /^(?:confirm\s+)?(?:delete|remove)\s+(?:task|reminder)?\s*:?\s*(.+)$/i
  );
  if (deleteMatch?.[1]) {
    if (privateMode) {
      return makeResult({
        replyText: 'Private Mode is ON: deletions from saved tasks are disabled.',
      });
    }
    const confirmed = /\bconfirm(?:ed)?\b/i.test(trimmed);
    const identifier = sanitizeText(
      deleteMatch[1].replace(/\bconfirm(?:ed)?\b/gi, '').replace(/^["']|["']$/g, '').trim(),
      200
    );
    const matched = findExactTaskMatch(tasks, identifier);
    if (!matched) {
      return makeResult({
        replyText: `FAILED: No task or reminder matched exact ID or exact title "${identifier}".`,
        toolsUsed: [
          {
            name: 'delete_task',
            agentId: 'planner',
            summary: `No exact match for "${identifier}"`,
            detail: 'FAILED',
            status: 'failed',
            verified: false,
          },
        ],
      });
    }
    if (!confirmed) {
      return makeResult({
        replyText: `Please confirm: delete "${matched.title}" (${matched.id})? Reply with "confirm delete task ${matched.id}".`,
        toolsUsed: [
          {
            name: 'delete_task',
            agentId: 'planner',
            summary: `Asked confirmation to delete "${matched.title}"`,
            detail: 'SKIPPED (awaiting confirmation)',
            status: 'skipped',
            verified: false,
          },
        ],
      });
    }
    const remaining = tasks.filter((t) => t.id !== matched.id);
    const verification = verifyToolExecution(
      'delete_task',
      { deleted: true, taskId: matched.id },
      { memories, tasks: remaining, notes, queuedActions: pendingActions }
    );
    return makeResult({
      replyText: `VERIFIED: Deleted "${matched.title}" (${matched.id}).`,
      deletedTaskIds: [matched.id],
      toolsUsed: [
        {
          name: 'delete_task',
          agentId: 'planner',
          summary: `Deleted "${matched.title}"`,
          detail: verification.detail,
          status: verification.status,
          verified: verification.verified,
        },
      ],
    });
  }

  // 5. EDIT / RESCHEDULE TASK OR REMINDER ("edit task <id|title> to <new title>")
  const editMatch = trimmed.match(
    /^(?:edit|rename|update)\s+(?:task|reminder)\s+["']?(.+?)["']?\s+(?:to|->)\s+(.+)$/i
  );
  if (editMatch?.[1] && editMatch?.[2]) {
    if (privateMode) {
      return makeResult({
        replyText: 'Private Mode is ON: tasks and reminders cannot be edited.',
      });
    }
    const lookup = editMatch[1].trim().toLowerCase();
    const matched = tasks.find(
      (t) =>
        t.id.toLowerCase() === lookup || t.title.toLowerCase().includes(lookup)
    );
    if (!matched) {
      return makeResult({
        replyText: `No task or reminder matched "${editMatch[1].trim()}".`,
        toolsUsed: [
          {
            name: 'update_task',
            agentId: 'planner',
            summary: `No task matched "${editMatch[1].trim()}"`,
            detail: 'FAILED',
            status: 'failed',
            verified: false,
          },
        ],
      });
    }
    const newValue = sanitizeText(editMatch[2].trim(), 140);
    const sensitive = detectSensitiveData(newValue);
    if (sensitive.hasSensitive) {
      return makeResult({
        replyText: `Sensitive data detected (${sensitive.matches.map((m) => m.label).join(', ')}). I did not save that into Tasks.`,
      });
    }
    const parsedNewTime = parseIstDateTimeFromText(newValue, now);
    if (parsedNewTime.ambiguous && parsedNewTime.clarificationQuestion) {
      return makeResult({ replyText: parsedNewTime.clarificationQuestion });
    }
    const updated: TaskItem = {
      ...matched,
      ...(parsedNewTime.ok && parsedNewTime.remindAt
        ? {
            kind: 'reminder' as TaskKind,
            remindAt: parsedNewTime.remindAt,
            dueLabel: parsedNewTime.dueLabel || matched.dueLabel,
            repeat:
              parsedNewTime.repeat !== 'none'
                ? parsedNewTime.repeat
                : matched.repeat ?? 'none',
            triggeredAt: null,
            snoozedUntil: null,
            missed: false,
            ...(parsedNewTime.strippedTitle
              ? { title: parsedNewTime.strippedTitle }
              : {}),
          }
        : { title: newValue }),
      updatedAt: nowIso,
    };
    return makeResult({
      replyText: `Updated "${updated.title}" (${updated.dueLabel}).`,
      updatedTasks: [updated],
      toolsUsed: [
        {
          name: 'update_task',
          agentId: 'planner',
          summary: `Updated "${updated.title}"`,
          detail: updated.dueLabel,
          status: 'verified',
          verified: true,
        },
      ],
    });
  }

  // 6. ADD REMINDER (natural Hindi/Hinglish/English or explicit duration command)
  const isReminderPhrase =
    isExplicitReminderPhrase(trimmed) ||
    isDurationOrScheduleReminderPrompt(trimmed, now);

  if (isReminderPhrase) {
    if (privateMode) {
      return makeResult({
        replyText: 'Private Mode is ON: I did not save any reminder.',
      });
    }
    const sensitive = detectSensitiveData(trimmed);
    if (sensitive.hasSensitive) {
      const kinds = sensitive.matches.map((m) => m.label).join(', ');
      return makeResult({
        replyText: `Sensitive data detected (${kinds}). I did not save that reminder automatically.`,
      });
    }

    const parsed = parseIstDateTimeFromText(trimmed, now);
    if (!parsed.ok || parsed.ambiguous || !parsed.remindAt) {
      return makeResult({
        replyText:
          parsed.clarificationQuestion ||
          'Time clear nahi hai — kis exact IST time par reminder set karun?',
      });
    }

    const title = parsed.strippedTitle || 'Reminder';
    const newReminder: TaskItem = {
      id: createIdFn('task'),
      title,
      notes: `Scheduled in IST (${parsed.dueLabel})`,
      priority: 'medium',
      status: 'pending',
      dueLabel: parsed.dueLabel || 'Today',
      kind: 'reminder',
      remindAt: parsed.remindAt,
      repeat: parsed.repeat,
      snoozedUntil: null,
      triggeredAt: null,
      missed: false,
      agentId: 'planner',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const verification = verifyToolExecution(
      'create_task',
      { created: true, task: newReminder },
      { memories, tasks: [newReminder, ...tasks], notes, queuedActions: pendingActions }
    );
    const repeatSuffix =
      newReminder.repeat && newReminder.repeat !== 'none'
        ? ` (${newReminder.repeat})`
        : '';
    const confirmText =
      parsed.confirmationText ||
      formatReminderConfirmationText(parsed.remindAt, now, parsed.durationMs);
    return makeResult({
      replyText: `${confirmText}${repeatSuffix} — "${newReminder.title}".`,
      addedTasks: [newReminder],
      toolsUsed: [
        {
          name: 'create_task',
          agentId: 'planner',
          summary: `Scheduled reminder "${newReminder.title}"`,
          detail: `${newReminder.dueLabel}${repeatSuffix}`,
          status: verification.status,
          verified: verification.verified,
        },
      ],
    });
  }

  // 7. ADD TASK ("add task: bijli ka bill", "create task: ...", "new task: ...")
  const addTaskMatch =
    trimmed.match(
      /^(?:please\s+)?(?:add|create|new)\s+(?:a\s+)?(?:task|to-?do)\s*:?\s+(.+)$/i
    ) ||
    trimmed.match(/^task\s+(?:add|banao|likho|jodo)\s*:?\s+(.+)$/i);

  if (addTaskMatch?.[1]) {
    if (privateMode) {
      return makeResult({
        replyText: 'Private Mode is ON: I did not save any task.',
      });
    }
    const rawBody = addTaskMatch[1].trim();
    const sensitive = detectSensitiveData(rawBody);
    if (sensitive.hasSensitive) {
      const kinds = sensitive.matches.map((m) => m.label).join(', ');
      return makeResult({
        replyText: `Sensitive data detected (${kinds}). I did not save that task automatically.`,
      });
    }

    const parsed = parseIstDateTimeFromText(rawBody, now);
    if (parsed.ambiguous && parsed.clarificationQuestion) {
      return makeResult({ replyText: parsed.clarificationQuestion });
    }

    const isReminderWithTime = Boolean(parsed.ok && parsed.remindAt);
    const rawTaskTitle = sanitizeText(
      (isReminderWithTime ? parsed.strippedTitle : rawBody) || rawBody,
      140
    );
    const title =
      rawTaskTitle.length > 0
        ? rawTaskTitle.charAt(0).toUpperCase() + rawTaskTitle.slice(1)
        : rawTaskTitle;
    const dueLabel = isReminderWithTime
      ? parsed.dueLabel || 'Today'
      : /\b(tomorrow|kal)\b/i.test(rawBody)
        ? 'Tomorrow'
        : 'Today';

    const newTask: TaskItem = {
      id: createIdFn('task'),
      title,
      notes: '',
      priority: 'medium',
      status: 'pending',
      dueLabel,
      kind: isReminderWithTime ? 'reminder' : 'task',
      ...(isReminderWithTime
        ? {
            remindAt: parsed.remindAt,
            repeat: parsed.repeat,
            snoozedUntil: null,
            triggeredAt: null,
            missed: false,
          }
        : {}),
      agentId: 'planner',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const verification = verifyToolExecution(
      'create_task',
      { created: true, task: newTask },
      { memories, tasks: [newTask, ...tasks], notes, queuedActions: pendingActions }
    );
    return makeResult({
      replyText: isReminderWithTime
        ? `${parsed.confirmationText || formatReminderConfirmationText(parsed.remindAt!, now, parsed.durationMs)} — "${newTask.title}".`
        : `Task added: "${newTask.title}" (${newTask.dueLabel}).`,
      addedTasks: [newTask],
      toolsUsed: [
        {
          name: 'create_task',
          agentId: 'planner',
          summary: `Added "${newTask.title}"`,
          detail: newTask.dueLabel,
          status: verification.status,
          verified: verification.verified,
        },
      ],
    });
  }

  return null;
}

export type ClientReminderPrepResult =
  | {
      status: 'ambiguous';
      clarificationQuestion: string;
    }
  | {
      status: 'confirm';
      title: string;
      remindAt: string;
      dueLabel: string;
      durationMs: number;
      isRelativeDuration: boolean;
      repeat: ReminderRepeat;
      confirmationText: string;
      originalPrompt: string;
    };

export function prepareClientReminderConfirmation(
  prompt: string,
  now: Date = new Date()
): ClientReminderPrepResult | null {
  const trimmed = prompt.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  // Do not intercept list/snooze/complete/delete/edit/add-task commands or multi-tool queries
  if (
    /\b(calculate|sqrt|https?:\/\/|weather|news|search|research|latest|current|prices?|forecast|mausam|khabar|daam|email|draft\s+note|code|debug|delegate)\b/i.test(
      lower
    ) ||
    /^(?:list|show|get|what(?:'s| are)|view|check|snooze|complete|finish|mark|done|confirm|delete|remove|edit|rename|update|add\s+task|create\s+task|new\s+task)\b/i.test(
      lower
    )
  ) {
    return null;
  }

  const isReminder =
    isExplicitReminderPhrase(trimmed) ||
    isDurationOrScheduleReminderPrompt(trimmed, now);
  if (!isReminder) return null;

  if (detectSensitiveData(trimmed).hasSensitive) {
    return null;
  }

  const parsed = parseIstDateTimeFromText(trimmed, now);
  if (!parsed.ok || parsed.ambiguous || !parsed.remindAt) {
    return {
      status: 'ambiguous',
      clarificationQuestion:
        parsed.clarificationQuestion ||
        'Time clear nahi hai — kis exact IST time par reminder set karun?',
    };
  }

  const hasRelativeTerm = new RegExp(DURATION_TERM_REGEX.source, 'i').test(trimmed);
  const durationMs =
    parsed.durationMs ??
    Math.max(1000, new Date(parsed.remindAt).getTime() - now.getTime());

  return {
    status: 'confirm',
    title: parsed.strippedTitle || 'Reminder',
    remindAt: parsed.remindAt,
    dueLabel: parsed.dueLabel || formatIstDueLabel(parsed.remindAt, now),
    durationMs,
    isRelativeDuration: hasRelativeTerm,
    repeat: parsed.repeat,
    confirmationText:
      parsed.confirmationText ||
      formatReminderConfirmationText(parsed.remindAt, now, durationMs),
    originalPrompt: trimmed,
  };
}
