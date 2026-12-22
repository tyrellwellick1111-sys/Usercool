import { detectSensitiveData, sanitizeText } from './jarvisLogic.ts';
import { formatIstDueLabel, parseIstDateTimeFromText } from './reminderUtils.ts';
import type {
  ReminderRepeat,
  SensitiveDataMatch,
  TaskPriority,
} from './types.ts';

export type QuickCaptureKind = 'note' | 'task' | 'reminder';

export interface QuickCapturePreview {
  detectedKind: QuickCaptureKind;
  confidenceReason: string;
  title: string;
  content: string;
  priority: TaskPriority;
  dueLabel: string;
  remindAt: string | null;
  remindInputText: string;
  repeat: ReminderRepeat;
  needsReminderTime: boolean;
  tags: string[];
  sensitiveMatches: SensitiveDataMatch[];
}

export type QuickCaptureSavePayload =
  | {
      ok: true;
      kind: 'note';
      body: {
        title: string;
        content: string;
        tags: string[];
        allowSensitive?: boolean;
      };
    }
  | {
      ok: true;
      kind: 'task' | 'reminder';
      body: {
        title: string;
        notes: string;
        priority: TaskPriority;
        dueLabel: string;
        kind: 'task' | 'reminder';
        remindAt: string | null;
        repeat: ReminderRepeat;
        allowSensitive?: boolean;
      };
    }
  | {
      ok: false;
      error: string;
    };

const EXPLICIT_NOTE_PREFIX_RE = /^(?:note|memo|idea|thought|journal)\s*:\s*/i;
const EXPLICIT_TASK_PREFIX_RE = /^(?:task|todo|to-do|action|add\s+task)\s*[:\-]?\s+/i;
const EXPLICIT_REMINDER_PREFIX_RE =
  /^(?:remind(?:\s+me)?(?:\s+to)?|reminder\s*[:\-]?\s*(?:to|about|for)?|set\s+(?:a\s+)?reminder(?:\s+to|\s+for)?|yaad\s+dilana(?:\s+ki)?|रिमाइंडर)\s+/i;

const ACTION_TASK_START_RE =
  /^(?:buy|call|email|pay|submit|finish|complete|fix|prepare|schedule|book|renew|order|pick\s+up|drop\s+off|send|review|update|clean|check|write|refactor|deploy|test|study|read|practice|need\s+to|have\s+to|must)\b/i;

const URGENT_RE = /\b(urgent|asap|high\s+priority|critical|immediately|p1)\b/i;
const LOW_PRIORITY_RE = /\b(low\s+priority|later|someday|whenever|optional)\b/i;

function stripLeadingConnectors(raw: string): string {
  return raw
    .replace(/^(?:to|that|about|for)\s+/i, '')
    .trim();
}

function deriveConciseTitle(text: string, maxLen = 72): string {
  const firstLine = text.split(/\r?\n/)[0]?.trim() ?? text;
  const firstClause = firstLine.split(/[.!?](?:\s|$)/)[0]?.trim() ?? firstLine;
  const chosen = firstClause.length >= 3 ? firstClause : firstLine;
  return sanitizeText(chosen, maxLen) || 'Quick Note';
}

function stripTimeFragmentsForTitle(raw: string): string {
  let cleaned = raw
    .replace(EXPLICIT_REMINDER_PREFIX_RE, '')
    .replace(EXPLICIT_TASK_PREFIX_RE, '')
    .replace(
      /\b(?:in\s+\d+\s*(?:minutes?|mins?|hours?|hrs?|seconds?|secs?)|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|on\s+\d{4}-\d{2}-\d{2}|today|tonight|tomorrow|every\s+(?:day|morning|evening|night|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|daily|weekly)\b/gi,
      ' '
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
  cleaned = stripLeadingConnectors(cleaned);
  return sanitizeText(cleaned, 110);
}

function inferPriority(text: string): TaskPriority {
  if (URGENT_RE.test(text)) return 'high';
  if (LOW_PRIORITY_RE.test(text)) return 'low';
  return 'medium';
}

function inferTaskDueLabel(text: string): string {
  if (/\btomorrow\b|\bkal\b/i.test(text)) return 'Tomorrow';
  if (/\bnext\s+week\b/i.test(text)) return 'Next Week';
  if (/\btoday\b|\btonight\b|\baaj\b/i.test(text)) return 'Today';
  return 'Today';
}

export function analyzeQuickCaptureInput(
  rawInput: string,
  now: Date = new Date()
): QuickCapturePreview {
  const raw = sanitizeText(rawInput, 1200);
  const sensitiveMatches = raw ? detectSensitiveData(raw).matches : [];

  if (!raw) {
    return {
      detectedKind: 'note',
      confidenceReason: 'Type anything to detect Note, Task, or Reminder automatically.',
      title: '',
      content: '',
      priority: 'medium',
      dueLabel: 'Today',
      remindAt: null,
      remindInputText: '',
      repeat: 'none',
      needsReminderTime: true,
      tags: ['quick-capture'],
      sensitiveMatches: [],
    };
  }

  const parsedTime = parseIstDateTimeFromText(raw, now);
  const priority = inferPriority(raw);
  const hasExplicitNotePrefix = EXPLICIT_NOTE_PREFIX_RE.test(raw);
  const hasExplicitTaskPrefix = EXPLICIT_TASK_PREFIX_RE.test(raw);
  const hasExplicitReminderCue =
    EXPLICIT_REMINDER_PREFIX_RE.test(raw) ||
    /\b(?:remind\s+me|reminder|yaad\s+dilana|baje)\b/i.test(raw) ||
    /याद\s*दिला|रिमाइंडर/.test(raw);
  const hasTemporalCue =
    /\b(at|in|after|today|tomorrow|tonight|kal|aaj|parso|am|pm|baje|daily|weekly|every\s+day|every\s+week)\b/i.test(
      raw
    ) || /सुबह|शाम|दोपहर|रात|कल|आज|बजे|रोज़|हर\s+दिन/.test(raw);

  // 1. Explicit Note prefix always wins (unless reminder prefix)
  if (hasExplicitNotePrefix && !hasExplicitReminderCue) {
    const body = sanitizeText(raw.replace(EXPLICIT_NOTE_PREFIX_RE, ''), 1200) || raw;
    return {
      detectedKind: 'note',
      confidenceReason: 'Detected explicit note / idea prefix',
      title: deriveConciseTitle(body, 68),
      content: body,
      priority,
      dueLabel: 'Today',
      remindAt: null,
      remindInputText: '',
      repeat: 'none',
      needsReminderTime: true,
      tags: ['quick-capture', 'note'],
      sensitiveMatches,
    };
  }

  // 2. Reminder intent: explicit reminder cue OR parsed future IST time/schedule with temporal cue
  if (
    hasExplicitReminderCue ||
    (parsedTime.ok && parsedTime.remindAt && hasTemporalCue && !hasExplicitTaskPrefix)
  ) {
    const cleanTitle =
      parsedTime.strippedTitle ||
      stripTimeFragmentsForTitle(raw) ||
      deriveConciseTitle(raw, 80);
    const remindAt = parsedTime.ok && parsedTime.remindAt ? parsedTime.remindAt : null;
    const dueLabel =
      remindAt
        ? formatIstDueLabel(new Date(remindAt), now)
        : parsedTime.dueLabel || 'Today';

    return {
      detectedKind: 'reminder',
      confidenceReason: remindAt
        ? `Detected reminder schedule (${dueLabel})`
        : 'Detected reminder intent — set a time before saving',
      title: cleanTitle,
      content: raw,
      priority,
      dueLabel,
      remindAt,
      remindInputText: remindAt ? dueLabel : '',
      repeat: parsedTime.repeat ?? 'none',
      needsReminderTime: !remindAt,
      tags: ['quick-capture', 'reminder'],
      sensitiveMatches,
    };
  }

  // 3. Task intent: explicit task prefix OR single-line action item / urgent priority
  const isSingleShortLine = !raw.includes('\n') && raw.length <= 140;
  if (
    hasExplicitTaskPrefix ||
    (isSingleShortLine && (ACTION_TASK_START_RE.test(raw) || URGENT_RE.test(raw)))
  ) {
    const cleanTaskTitle =
      sanitizeText(raw.replace(EXPLICIT_TASK_PREFIX_RE, ''), 120) ||
      deriveConciseTitle(raw, 100);
    return {
      detectedKind: 'task',
      confidenceReason: hasExplicitTaskPrefix
        ? 'Detected explicit task / to-do prefix'
        : 'Detected actionable task item',
      title: cleanTaskTitle,
      content: raw,
      priority,
      dueLabel: inferTaskDueLabel(raw),
      remindAt: null,
      remindInputText: '',
      repeat: 'none',
      needsReminderTime: true,
      tags: ['quick-capture', 'task'],
      sensitiveMatches,
    };
  }

  // 4. Default to Note for thoughts, facts, snippets, or multi-sentence text
  return {
    detectedKind: 'note',
    confidenceReason: 'Detected general note or reference snippet',
    title: deriveConciseTitle(raw, 68),
    content: raw,
    priority,
    dueLabel: 'Today',
    remindAt: null,
    remindInputText: '',
    repeat: 'none',
    needsReminderTime: true,
    tags: ['quick-capture'],
    sensitiveMatches,
  };
}

export function buildQuickCaptureSavePayload(params: {
  rawText: string;
  selectedKind: QuickCaptureKind;
  customTitle?: string;
  customRemindText?: string;
  customPriority?: TaskPriority;
  allowSensitive?: boolean;
  now?: Date;
}): QuickCaptureSavePayload {
  const now = params.now ?? new Date();
  const raw = sanitizeText(params.rawText, 1200);
  if (!raw) {
    return { ok: false, error: 'Enter something to quick-capture first.' };
  }

  const preview = analyzeQuickCaptureInput(raw, now);
  const titleOverride = sanitizeText(params.customTitle, 140);

  if (params.selectedKind === 'note') {
    const noteTitle = titleOverride || preview.title || deriveConciseTitle(raw, 68);
    return {
      ok: true,
      kind: 'note',
      body: {
        title: noteTitle,
        content: preview.content || raw,
        tags: ['quick-capture'],
        ...(params.allowSensitive ? { allowSensitive: true } : {}),
      },
    };
  }

  const priority = params.customPriority ?? preview.priority;

  if (params.selectedKind === 'task') {
    const taskTitle =
      titleOverride ||
      (preview.detectedKind === 'task'
        ? preview.title
        : sanitizeText(raw.replace(EXPLICIT_NOTE_PREFIX_RE, ''), 120)) ||
      deriveConciseTitle(raw, 100);

    return {
      ok: true,
      kind: 'task',
      body: {
        title: taskTitle,
        notes: taskTitle === raw ? '' : raw,
        priority,
        dueLabel: inferTaskDueLabel(raw),
        kind: 'task',
        remindAt: null,
        repeat: 'none',
        ...(params.allowSensitive ? { allowSensitive: true } : {}),
      },
    };
  }

  // selectedKind === 'reminder'
  const remindSpecText = sanitizeText(params.customRemindText, 120);
  let resolvedIso = preview.remindAt;
  let resolvedDueLabel = preview.dueLabel;
  let resolvedRepeat = preview.repeat;

  if (remindSpecText && remindSpecText !== preview.dueLabel) {
    const parsedOverride = parseIstDateTimeFromText(remindSpecText, now);
    if (!parsedOverride.ok || !parsedOverride.remindAt) {
      return {
        ok: false,
        error:
          parsedOverride.clarificationQuestion ||
          'Enter a clear reminder time (for example: "in 20 min", "today 6 pm", or "tomorrow 9 am").',
      };
    }
    resolvedIso = parsedOverride.remindAt;
    resolvedDueLabel = parsedOverride.dueLabel || formatIstDueLabel(new Date(resolvedIso), now);
    resolvedRepeat = parsedOverride.repeat ?? resolvedRepeat;
  } else if (!resolvedIso) {
    const parsedFromRaw = parseIstDateTimeFromText(raw, now);
    if (parsedFromRaw.ok && parsedFromRaw.remindAt) {
      resolvedIso = parsedFromRaw.remindAt;
      resolvedDueLabel = parsedFromRaw.dueLabel || formatIstDueLabel(new Date(resolvedIso), now);
      resolvedRepeat = parsedFromRaw.repeat ?? resolvedRepeat;
    }
  }

  if (!resolvedIso) {
    return {
      ok: false,
      error:
        'Specify a reminder time (e.g. "in 30 min", "today 7 pm", or "tomorrow 9 am") before saving.',
    };
  }

  const reminderTitle =
    titleOverride ||
    stripTimeFragmentsForTitle(raw) ||
    preview.title ||
    deriveConciseTitle(raw, 80);

  return {
    ok: true,
    kind: 'reminder',
    body: {
      title: reminderTitle,
      notes: '',
      priority,
      dueLabel: resolvedDueLabel,
      kind: 'reminder',
      remindAt: resolvedIso,
      repeat: resolvedRepeat,
      ...(params.allowSensitive ? { allowSensitive: true } : {}),
    },
  };
}
