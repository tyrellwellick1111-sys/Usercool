import {
  detectSensitiveData,
  sanitizeText,
} from './jarvisLogic.ts';
import {
  getIstDateParts,
  getTaskPageBucket,
  isReminderMissed,
  parseIstDateTimeFromText,
} from './reminderUtils.ts';
import type {
  AutomationRoutine,
  AutomationStepKind,
  AutomationStepSpec,
  TaskItem,
} from './types.ts';

export const AUTOMATION_ALLOWED_STEPS: ReadonlySet<AutomationStepKind> = new Set([
  'read_tasks_reminders',
  'create_task',
  'create_reminder',
  'search_web',
  'summarize',
  'speak',
]);

export const AUTOMATION_WRITE_STEPS: ReadonlySet<AutomationStepKind> = new Set([
  'create_task',
  'create_reminder',
]);

export const AUTOMATION_STEP_LABELS: Record<AutomationStepKind, string> = {
  read_tasks_reminders: 'Read tasks & reminders',
  create_task: 'Create task',
  create_reminder: 'Create reminder',
  search_web: 'Search the web',
  summarize: 'Greet & summarize',
  speak: 'Speak aloud',
};

export const DAILY_BRIEFING_ROUTINE_ID = 'routine-daily-briefing';

export function isAllowedAutomationStep(kind: unknown): kind is AutomationStepKind {
  return (
    typeof kind === 'string' &&
    AUTOMATION_ALLOWED_STEPS.has(kind as AutomationStepKind)
  );
}

export function routineRequiresWriteConfirmation(
  steps: ReadonlyArray<Pick<AutomationStepSpec, 'kind'>>
): boolean {
  return steps.some((step) => AUTOMATION_WRITE_STEPS.has(step.kind));
}

export function isValidIstScheduleTime(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.trim());
}

export function getIstDateKey(now: Date = new Date()): string {
  const p = getIstDateParts(now);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function getIstTimeHHMM(now: Date = new Date()): string {
  const p = getIstDateParts(now);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function getIstGreetingByTime(now: Date = new Date()): string {
  const { hour } = getIstDateParts(now);
  if (hour >= 5 && hour < 12) {
    return 'Good morning';
  }
  if (hour >= 12 && hour < 17) {
    return 'Good afternoon';
  }
  if (hour >= 17 && hour < 22) {
    return 'Good evening';
  }
  return 'Good night — remember to rest soon';
}

export function collectTodaysTasksAndReminders(
  tasks: TaskItem[],
  now: Date = new Date()
): {
  todaysTasks: TaskItem[];
  todaysReminders: TaskItem[];
  missedReminders: TaskItem[];
  formattedSummary: string;
} {
  const active = tasks.filter((t) => t.status !== 'completed');
  const todaysTasks: TaskItem[] = [];
  const todaysReminders: TaskItem[] = [];
  const missedReminders: TaskItem[] = [];

  for (const item of active) {
    const bucket = getTaskPageBucket(item, now);
    if (item.kind === 'reminder') {
      if (isReminderMissed(item, now)) {
        missedReminders.push(item);
      } else if (bucket === 'today') {
        todaysReminders.push(item);
      }
    } else if (bucket === 'today') {
      todaysTasks.push(item);
    }
  }

  const parts: string[] = [];
  if (todaysReminders.length > 0) {
    parts.push(
      `Today's reminders (${todaysReminders.length}): ${todaysReminders
        .slice(0, 5)
        .map((r) => `${r.title} (${r.dueLabel})`)
        .join('; ')}.`
    );
  } else {
    parts.push('No upcoming reminders scheduled for today.');
  }

  if (missedReminders.length > 0) {
    parts.push(
      `Missed reminders (${missedReminders.length}): ${missedReminders
        .slice(0, 3)
        .map((r) => `${r.title} (${r.dueLabel})`)
        .join('; ')}.`
    );
  }

  if (todaysTasks.length > 0) {
    parts.push(
      `Today's tasks (${todaysTasks.length}): ${todaysTasks
        .slice(0, 5)
        .map((t) => t.title)
        .join('; ')}.`
    );
  } else {
    parts.push('No pending tasks for today.');
  }

  return {
    todaysTasks,
    todaysReminders,
    missedReminders,
    formattedSummary: parts.join(' '),
  };
}

export function createDefaultDailyBriefingRoutine(
  nowIso: string = new Date().toISOString()
): AutomationRoutine {
  return {
    id: DAILY_BRIEFING_ROUTINE_ID,
    title: 'Daily Briefing',
    description:
      'Greets by IST time of day, reads today’s tasks and reminders, checks live weather and top news if search works, and speaks the briefing.',
    plainText:
      "Daily Briefing: greet me by IST time, read today's tasks and reminders, search weather and top news, summarize and speak",
    voiceTrigger: 'daily briefing',
    scheduleEnabled: false,
    scheduleTimeIst: '08:00',
    lastScheduledRunDateIst: null,
    builtIn: true,
    steps: [
      {
        id: 'step-db-1',
        kind: 'read_tasks_reminders',
        label: "Read today's tasks and reminders",
      },
      {
        id: 'step-db-2',
        kind: 'search_web',
        label: 'Search live weather and top news',
        params: {
          query: 'today weather forecast India and top news headlines',
        },
      },
      {
        id: 'step-db-3',
        kind: 'summarize',
        label: 'Greet by IST time and summarize briefing',
        params: {
          prompt: 'Include IST time greeting, tasks/reminders, and verified weather/news if available.',
        },
      },
      {
        id: 'step-db-4',
        kind: 'speak',
        label: 'Speak briefing in selected voice',
      },
    ],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

const DISALLOWED_AUTOMATION_CLAUSE_RE =
  /\b(delete|remove|wipe|erase|clear\s+history|forget|edit|modify|update\s+task|update\s+memory|send\s+(?:an?\s+)?(?:email|mail|sms|whatsapp|message)|email\s+to|run\s+(?:shell|bash|command|script|code)|execute\s+(?:shell|command|code)|terminal|filesystem|upload\s+file|make\s+payment|transfer\s+money)\b/i;

export function parsePlainWordRoutine(input: {
  plainText: string;
  title?: string;
  scheduleEnabled?: boolean;
  scheduleTimeIst?: string;
  voiceTrigger?: string;
}): {
  ok: boolean;
  routine?: {
    title: string;
    description: string;
    plainText: string;
    voiceTrigger: string;
    scheduleEnabled: boolean;
    scheduleTimeIst: string;
    steps: AutomationStepSpec[];
  };
  rejectedClauses: string[];
  error?: string;
} {
  const rawText = sanitizeText(input.plainText, 600);
  if (!rawText) {
    return {
      ok: false,
      rejectedClauses: [],
      error: 'Describe the routine in plain words first.',
    };
  }

  let parsedTitle = sanitizeText(input.title, 80);
  let body = rawText;

  const colonIdx = rawText.indexOf(':');
  if (colonIdx > 0 && colonIdx < 64) {
    if (!parsedTitle) {
      parsedTitle = sanitizeText(rawText.slice(0, colonIdx), 80);
    }
    body = rawText.slice(colonIdx + 1).trim();
  }
  if (!parsedTitle) {
    parsedTitle = 'Custom Routine';
  }

  const rawClauses = body
    .split(
      /\s*(?:,|;|\n|\band\s+then\b|\bthen\b|\band\s+(?=(?:create|add|make|remind|read|search|check|get|give|greet|summarize|summary|speak|read\s+aloud|say\s+aloud|delete|remove|wipe|erase|clear|forget|edit|modify|update|send|run|execute|upload|make\s+payment|transfer)\b))\s*/i
    )
    .map((c) => c.trim())
    .filter(Boolean);

  const rejectedClauses: string[] = [];
  const dataAndActionSteps: AutomationStepSpec[] = [];
  let wantsGreetingOrSummary = false;
  let wantsSpeak = false;
  let stepCounter = 1;

  const nextId = () => `step-${stepCounter++}`;

  for (const clause of rawClauses) {
    if (DISALLOWED_AUTOMATION_CLAUSE_RE.test(clause)) {
      rejectedClauses.push(clause);
      continue;
    }

    const lower = clause.toLowerCase();

    // Create reminder step
    if (/\b(create\s+(?:a\s+)?reminder|add\s+(?:a\s+)?reminder|remind\s+me|reminder\s+set|yaad\s+dilana)\b/i.test(lower)) {
      const cleanedTitle = sanitizeText(
        clause
          .replace(/^(?:create|add|set)\s+(?:a\s+)?reminder\s*(?:to|for|:)?\s*/i, '')
          .replace(/^remind\s+me\s*(?:to|about)?\s*/i, ''),
        120
      );
      const sensitive = detectSensitiveData(cleanedTitle || clause);
      if (sensitive.hasSensitive) {
        rejectedClauses.push(`${clause} (blocked: contains sensitive data)`);
        continue;
      }
      const parsedIst = parseIstDateTimeFromText(clause, new Date());
      const resolvedTitle = sanitizeText(
        parsedIst.ok && parsedIst.strippedTitle
          ? parsedIst.strippedTitle
          : cleanedTitle || 'Routine reminder',
        120
      );
      dataAndActionSteps.push({
        id: nextId(),
        kind: 'create_reminder',
        label: `Create reminder: ${resolvedTitle}`,
        params: {
          title: resolvedTitle,
          remindAtText: clause,
          dueLabel: parsedIst.dueLabel || 'In 10 minutes',
          ...(parsedIst.repeat !== 'none' ? { repeat: parsedIst.repeat } : {}),
        },
      });
      continue;
    }

    // Create task step
    if (/\b(create\s+(?:a\s+)?task|add\s+(?:a\s+)?task|make\s+(?:a\s+)?task|new\s+task|task\s+add)\b/i.test(lower)) {
      const cleanedTitle = sanitizeText(
        clause.replace(/^(?:create|add|make)\s+(?:a\s+)?(?:new\s+)?task\s*(?:to|for|:)?\s*/i, ''),
        120
      );
      const sensitive = detectSensitiveData(cleanedTitle || clause);
      if (sensitive.hasSensitive) {
        rejectedClauses.push(`${clause} (blocked: contains sensitive data)`);
        continue;
      }
      dataAndActionSteps.push({
        id: nextId(),
        kind: 'create_task',
        label: `Create task: ${cleanedTitle || 'Routine task'}`,
        params: {
          title: cleanedTitle || 'Routine task',
          dueLabel: 'Today',
        },
      });
      continue;
    }

    // Read tasks & reminders step
    if (/\b(tasks?|reminders?|agenda|schedule|pending|to-?do|kaam)\b/i.test(lower)) {
      if (!dataAndActionSteps.some((s) => s.kind === 'read_tasks_reminders')) {
        dataAndActionSteps.push({
          id: nextId(),
          kind: 'read_tasks_reminders',
          label: "Read today's tasks and reminders",
        });
      }
      continue;
    }

    // Web search step (weather, news, prices, search)
    if (/\b(weather|mausam|news|khabar|headlines|search|look\s*up|latest|price|forecast|cricket|score|stocks?)\b/i.test(lower)) {
      const hasWeather = /\b(weather|mausam|forecast)\b/i.test(lower);
      const hasNews = /\b(news|khabar|headlines)\b/i.test(lower);
      const query =
        hasWeather && hasNews
          ? 'today weather forecast India and top news headlines'
          : sanitizeText(
              clause.replace(/^(?:give|get|check|fetch|tell\s+me|search(?:\s+for)?)\s+/i, ''),
              140
            ) || 'today weather forecast and top news';
      dataAndActionSteps.push({
        id: nextId(),
        kind: 'search_web',
        label: `Search the web: ${query}`,
        params: { query },
      });
      continue;
    }

    // Greet or summarize step
    if (/\b(greet|greeting|namaste|good\s+morning|good\s+evening|summarize|summary|briefing|brief|recap)\b/i.test(lower)) {
      wantsGreetingOrSummary = true;
      continue;
    }

    // Speak aloud step
    if (/\b(speak|read\s+aloud|say\s+aloud|voice|bol\s+kar|sunao)\b/i.test(lower)) {
      wantsSpeak = true;
      continue;
    }

    // Unrecognized actions are blocked safely by the strict whitelist
    rejectedClauses.push(clause);
  }

  const steps: AutomationStepSpec[] = [...dataAndActionSteps];
  if (wantsGreetingOrSummary || steps.length > 0) {
    steps.push({
      id: nextId(),
      kind: 'summarize',
      label: 'Greet by IST time and summarize results',
      params: {
        prompt: parsedTitle,
      },
    });
  }
  if (wantsSpeak) {
    steps.push({
      id: nextId(),
      kind: 'speak',
      label: 'Speak routine summary aloud',
    });
  }

  if (steps.length === 0) {
    return {
      ok: false,
      rejectedClauses,
      error:
        rejectedClauses.length > 0
          ? `Blocked non-whitelisted step(s): ${rejectedClauses.join(', ')}. Allowed steps: read tasks/reminders, create task, create reminder, search web, summarize, speak.`
          : 'No supported routine steps found. Try steps like: read tasks and reminders, give weather and news, create a task, summarize, or speak.',
    };
  }

  const scheduleTimeIst = isValidIstScheduleTime(input.scheduleTimeIst)
    ? input.scheduleTimeIst.trim()
    : '08:00';
  const voiceTrigger = sanitizeText(
    input.voiceTrigger || parsedTitle.toLowerCase(),
    60
  ).toLowerCase();

  return {
    ok: true,
    rejectedClauses,
    routine: {
      title: parsedTitle,
      description: `Whitelisted routine (${steps.length} steps)`,
      plainText: rawText,
      voiceTrigger: voiceTrigger || parsedTitle.toLowerCase(),
      scheduleEnabled: Boolean(input.scheduleEnabled),
      scheduleTimeIst,
      steps,
    },
  };
}

export function validateAutomationSteps(
  rawSteps: unknown
): { ok: true; steps: AutomationStepSpec[] } | { ok: false; error: string } {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return { ok: false, error: 'Routine must include at least 1 whitelisted step.' };
  }
  if (rawSteps.length > 10) {
    return { ok: false, error: 'Routine cannot exceed 10 steps.' };
  }

  const steps: AutomationStepSpec[] = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const raw = rawSteps[i];
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: `Invalid step object at index ${i}.` };
    }
    const obj = raw as Record<string, unknown>;
    if (!isAllowedAutomationStep(obj.kind)) {
      return {
        ok: false,
        error: `Step "${String(obj.kind ?? 'unknown')}" is not allowed. Only read_tasks_reminders, create_task, create_reminder, search_web, summarize, and speak are permitted.`,
      };
    }

    const label =
      sanitizeText(obj.label, 140) || AUTOMATION_STEP_LABELS[obj.kind];
    const id = sanitizeText(obj.id, 40) || `step-${i + 1}`;
    const rawParams =
      obj.params && typeof obj.params === 'object'
        ? (obj.params as Record<string, unknown>)
        : {};

    const titleParam = sanitizeText(rawParams.title, 120);
    if (
      (obj.kind === 'create_task' || obj.kind === 'create_reminder') &&
      titleParam
    ) {
      const sensitive = detectSensitiveData(titleParam);
      if (sensitive.hasSensitive) {
        return {
          ok: false,
          error: `Step "${label}" blocked by sensitive data guard (${sensitive.matches.map((m) => m.label).join(', ')}).`,
        };
      }
    }

    steps.push({
      id,
      kind: obj.kind,
      label,
      params: {
        ...(titleParam ? { title: titleParam } : {}),
        ...(sanitizeText(rawParams.dueLabel, 60)
          ? { dueLabel: sanitizeText(rawParams.dueLabel, 60) }
          : {}),
        ...(sanitizeText(rawParams.remindAtText, 120)
          ? { remindAtText: sanitizeText(rawParams.remindAtText, 120) }
          : {}),
        ...(sanitizeText(rawParams.query, 180)
          ? { query: sanitizeText(rawParams.query, 180) }
          : {}),
        ...(sanitizeText(rawParams.prompt, 240)
          ? { prompt: sanitizeText(rawParams.prompt, 240) }
          : {}),
        ...(rawParams.repeat === 'daily' || rawParams.repeat === 'weekly'
          ? { repeat: rawParams.repeat }
          : {}),
      },
    });
  }

  return { ok: true, steps };
}

export function validateRoutinePayload(
  raw: unknown
):
  | {
      ok: true;
      data: {
        title: string;
        description: string;
        plainText: string;
        voiceTrigger: string;
        scheduleEnabled: boolean;
        scheduleTimeIst: string;
        steps: AutomationStepSpec[];
      };
    }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Invalid routine payload.' };
  }
  const obj = raw as Record<string, unknown>;
  const title = sanitizeText(obj.title, 80);
  const plainText = sanitizeText(obj.plainText, 600);

  if (!title && !plainText) {
    return { ok: false, error: 'Routine title or plain-word instructions are required.' };
  }

  if (Array.isArray(obj.steps) && obj.steps.length > 0) {
    const stepValidation = validateAutomationSteps(obj.steps);
    if (!stepValidation.ok) {
      return stepValidation;
    }
    const resolvedTitle = title || 'Custom Routine';
    const scheduleTimeIst = isValidIstScheduleTime(obj.scheduleTimeIst)
      ? obj.scheduleTimeIst.trim()
      : '08:00';
    return {
      ok: true,
      data: {
        title: resolvedTitle,
        description:
          sanitizeText(obj.description, 220) ||
          `Whitelisted routine (${stepValidation.steps.length} steps)`,
        plainText: plainText || `${resolvedTitle}: ${stepValidation.steps.map((s) => s.label).join(', ')}`,
        voiceTrigger: (
          sanitizeText(obj.voiceTrigger, 60) || resolvedTitle.toLowerCase()
        ).toLowerCase(),
        scheduleEnabled: Boolean(obj.scheduleEnabled),
        scheduleTimeIst,
        steps: stepValidation.steps,
      },
    };
  }

  const parsed = parsePlainWordRoutine({
    plainText,
    title,
    scheduleEnabled: Boolean(obj.scheduleEnabled),
    scheduleTimeIst:
      typeof obj.scheduleTimeIst === 'string' ? obj.scheduleTimeIst : undefined,
    voiceTrigger:
      typeof obj.voiceTrigger === 'string' ? obj.voiceTrigger : undefined,
  });

  if (!parsed.ok || !parsed.routine) {
    return { ok: false, error: parsed.error || 'Could not parse routine.' };
  }
  if (parsed.rejectedClauses.length > 0) {
    return {
      ok: false,
      error: `Blocked non-whitelisted step(s): ${parsed.rejectedClauses.join(', ')}. Allowed steps: read tasks/reminders, create task, create reminder, search web, summarize, speak.`,
    };
  }

  return { ok: true, data: parsed.routine };
}

export function matchRoutineByVoiceCommand(
  prompt: string,
  routines: AutomationRoutine[]
): AutomationRoutine | null {
  const trimmed = prompt.trim().toLowerCase();
  if (!trimmed || trimmed.length > 140) return null;

  const hasRunVerb =
    /\b(run|start|trigger|execute|launch|play|give\s+me|chalao|shuru\s+karo|sunao)\b/i.test(
      trimmed
    ) || /(?:चलाओ|शुरू\s*करो|सुनाओ)/.test(trimmed);

  for (const routine of routines) {
    const titleLower = routine.title.trim().toLowerCase();
    const triggerLower = (routine.voiceTrigger || titleLower).trim().toLowerCase();
    const exactMatch =
      trimmed === titleLower ||
      trimmed === triggerLower ||
      trimmed === `my ${triggerLower}` ||
      trimmed === `jarvis ${triggerLower}`;
    if (exactMatch) {
      return routine;
    }
    if (
      hasRunVerb &&
      ((triggerLower.length >= 4 && trimmed.includes(triggerLower)) ||
        (titleLower.length >= 4 && trimmed.includes(titleLower)))
    ) {
      return routine;
    }
  }

  if (
    hasRunVerb &&
    /\b(daily\s+briefing|morning\s+briefing)\b/i.test(trimmed)
  ) {
    return (
      routines.find((r) => r.id === DAILY_BRIEFING_ROUTINE_ID) ??
      routines[0] ??
      null
    );
  }

  return null;
}

export function findDueScheduledRoutines(
  routines: AutomationRoutine[],
  now: Date = new Date()
): AutomationRoutine[] {
  const todayIst = getIstDateKey(now);
  const currentHHMM = getIstTimeHHMM(now);
  return routines.filter(
    (r) =>
      r.scheduleEnabled &&
      isValidIstScheduleTime(r.scheduleTimeIst) &&
      r.scheduleTimeIst.trim() === currentHHMM &&
      r.lastScheduledRunDateIst !== todayIst
  );
}
