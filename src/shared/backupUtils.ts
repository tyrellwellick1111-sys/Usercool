import {
  createDefaultDailyBriefingRoutine,
  DAILY_BRIEFING_ROUTINE_ID,
  validateRoutinePayload,
} from './automationUtils.ts';
import {
  detectSensitiveData,
  hasDuplicateMemoryTitle,
  sanitizeText,
  validateMemoryPayload,
  validateNotePayload,
  validateTaskPayload,
} from './jarvisLogic.ts';
import {
  clampSpeechPitch,
  clampSpeechRate,
  DEFAULT_VOICE_SETTINGS,
  normalizeVoiceLanguage,
  normalizeVoiceStyle,
} from './voiceUtils.ts';
import {
  DEFAULT_NUDGE_SETTINGS,
  normalizeNudgeSettings,
} from './proactiveUtils.ts';
import {
  normalizeOpenRouterFreeModelId,
  redactSecretPatterns,
} from './providerUtils.ts';
import type {
  AutomationRoutine,
  MemoryItem,
  NoteItem,
  NudgeSettings,
  SecuritySettings,
  TaskItem,
  VoiceSettings,
  WorkspaceState,
} from './types.ts';

export const JARVIS_BACKUP_FORMAT = 'project-jarvis-backup';
export const JARVIS_BACKUP_VERSION = 1;

export interface JarvisFullBackupPayload {
  format: typeof JARVIS_BACKUP_FORMAT;
  version: typeof JARVIS_BACKUP_VERSION;
  exportedAt: string;
  data: {
    memories: MemoryItem[];
    tasks: TaskItem[];
    notes: NoteItem[];
    routines: AutomationRoutine[];
    settings: {
      voiceSettings: VoiceSettings;
      securitySettings: SecuritySettings;
      nudgeSettings?: NudgeSettings;
    };
  };
}

const SECRET_KEY_RE =
  /^(?:adminAuthHash|apiKey|api_key|geminiApiKey|groqApiKey|openRouterApiKey|tavilyApiKey|xaiApiKey|anthropicApiKey|openAiApiKey|passcode|password|secret|sessionToken|token|bearer|privateKey|clientSecret|refreshToken|accessToken)$/i;

const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function stripSecretFieldsDeep<T>(value: T): T {
  if (typeof value === 'string') {
    return redactSecretPatterns(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripSecretFieldsDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PROTOTYPE_POLLUTION_KEYS.has(k)) continue;
      if (SECRET_KEY_RE.test(k)) continue;
      out[k] = stripSecretFieldsDeep(v);
    }
    return out as T;
  }
  return value;
}

function normalizeIsoTimestamp(value: unknown, fallbackIso: string): string {
  if (typeof value !== 'string') return fallbackIso;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 48) return fallbackIso;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallbackIso;
  return new Date(parsed).toISOString();
}

export function buildFullBackupPayload(
  workspace: WorkspaceState,
  exportedAt: string = new Date().toISOString()
): JarvisFullBackupPayload {
  const safeMemories = structuredClone(workspace.memories ?? []);
  const safeTasks = structuredClone(workspace.tasks ?? []);
  const safeNotes = structuredClone(workspace.notes ?? []);
  const safeRoutines = structuredClone(
    workspace.routines && workspace.routines.length > 0
      ? workspace.routines
      : [createDefaultDailyBriefingRoutine(exportedAt)]
  );
  const safeVoiceSettings: VoiceSettings = {
    ...DEFAULT_VOICE_SETTINGS,
    ...structuredClone(workspace.voiceSettings),
  };
  const safeSecuritySettings: SecuritySettings = {
    requireExternalApproval: true,
    requireMemoryApproval: Boolean(workspace.securitySettings?.requireMemoryApproval),
    allowWebGrounding: workspace.securitySettings?.allowWebGrounding !== false,
    liteMode: Boolean(workspace.securitySettings?.liteMode),
    autoGroqFallback: Boolean(workspace.securitySettings?.autoGroqFallback),
  };
  const safeNudgeSettings = normalizeNudgeSettings(
    workspace.nudgeSettings ?? DEFAULT_NUDGE_SETTINGS
  );

  return stripSecretFieldsDeep({
    format: JARVIS_BACKUP_FORMAT,
    version: JARVIS_BACKUP_VERSION,
    exportedAt,
    data: {
      memories: safeMemories,
      tasks: safeTasks,
      notes: safeNotes,
      routines: safeRoutines,
      settings: {
        voiceSettings: safeVoiceSettings,
        securitySettings: safeSecuritySettings,
        nudgeSettings: safeNudgeSettings,
      },
    },
  });
}

function normalizeVoiceSettingsForRestore(raw: unknown): VoiceSettings {
  const obj =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const style = normalizeVoiceStyle(obj.voiceStyle);
  return {
    ttsEnabled: typeof obj.ttsEnabled === 'boolean' ? obj.ttsEnabled : false,
    ttsEngine: obj.ttsEngine === 'gemini' ? 'gemini' : 'browser',
    ttsEngineUserSelected: Boolean(obj.ttsEngineUserSelected),
    voiceName:
      obj.voiceName === 'Kore' ||
      obj.voiceName === 'Puck' ||
      obj.voiceName === 'Charon' ||
      obj.voiceName === 'Fenrir' ||
      obj.voiceName === 'Zephyr'
        ? obj.voiceName
        : style === 'tyler'
          ? 'Fenrir'
          : 'Puck',
    voiceStyle: style,
    voiceStyleUserSelected: Boolean(obj.voiceStyleUserSelected || obj.voiceStyle),
    browserVoiceName: sanitizeText(obj.browserVoiceName, 160),
    browserVoiceLang: sanitizeText(obj.browserVoiceLang, 32),
    browserVoiceURI: sanitizeText(obj.browserVoiceURI, 160),
    recognitionLang: normalizeVoiceLanguage(obj.recognitionLang),
    autoSendVoice:
      typeof obj.autoSendVoice === 'boolean' ? obj.autoSendVoice : true,
    autoSendVoiceUserSelected: Boolean(
      obj.autoSendVoiceUserSelected || typeof obj.autoSendVoice === 'boolean'
    ),
    handsFreeMode: Boolean(obj.handsFreeMode),
    speechRate: clampSpeechRate(
      obj.speechRate,
      style === 'tyler' ? 0.9 : 1.0
    ),
    speechPitch: clampSpeechPitch(
      obj.speechPitch,
      style === 'tyler' ? 0.7 : 1.0
    ),
  };
}

function normalizeSecuritySettingsForRestore(raw: unknown): SecuritySettings {
  const obj =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    requireExternalApproval: true,
    requireMemoryApproval: Boolean(obj.requireMemoryApproval),
    allowWebGrounding:
      typeof obj.allowWebGrounding === 'boolean' ? obj.allowWebGrounding : true,
    liteMode: Boolean(obj.liteMode),
    autoGroqFallback: Boolean(obj.autoGroqFallback),
    openRouterModel: normalizeOpenRouterFreeModelId(obj.openRouterModel),
  };
}

export interface RestoreBackupResult {
  memoriesAdded: number;
  tasksAdded: number;
  notesAdded: number;
  routinesAdded: number;
  settingsRestored: boolean;
  skippedSensitiveCount: number;
  skippedDuplicateCount: number;
}

export function validateAndApplyBackupToWorkspace(params: {
  rawBackup: unknown;
  draft: WorkspaceState;
  mode: 'merge' | 'replace';
  createIdFn: (prefix: string) => string;
  nowIso?: string;
}):
  | { ok: true; summary: RestoreBackupResult }
  | { ok: false; error: string } {
  const {
    rawBackup,
    draft,
    mode,
    createIdFn,
    nowIso = new Date().toISOString(),
  } = params;

  if (!rawBackup || typeof rawBackup !== 'object' || Array.isArray(rawBackup)) {
    return {
      ok: false,
      error: 'Invalid backup file. Choose a JSON file exported by Project Jarvis.',
    };
  }

  const cleanedRoot = stripSecretFieldsDeep(rawBackup) as Record<string, unknown>;
  if (
    cleanedRoot.format !== JARVIS_BACKUP_FORMAT ||
    cleanedRoot.version !== JARVIS_BACKUP_VERSION
  ) {
    return {
      ok: false,
      error:
        'Unrecognized backup format. Expected a Project Jarvis v1 backup JSON file.',
    };
  }

  if (
    !cleanedRoot.data ||
    typeof cleanedRoot.data !== 'object' ||
    Array.isArray(cleanedRoot.data)
  ) {
    return { ok: false, error: 'Backup file is missing its workspace data.' };
  }

  const data = cleanedRoot.data as Record<string, unknown>;
  const rawMemories = Array.isArray(data.memories) ? data.memories.slice(0, 500) : [];
  const rawTasks = Array.isArray(data.tasks) ? data.tasks.slice(0, 300) : [];
  const rawNotes = Array.isArray(data.notes) ? data.notes.slice(0, 300) : [];
  const rawRoutines = Array.isArray(data.routines) ? data.routines.slice(0, 40) : [];

  let skippedSensitiveCount = 0;
  let skippedDuplicateCount = 0;

  const validMemories: MemoryItem[] = [];
  for (const item of rawMemories) {
    const rec =
      item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    if (!rec) continue;
    const validated = validateMemoryPayload(rec);
    if (!validated.ok) continue;
    const sensitive = detectSensitiveData(
      `${validated.data.title} ${validated.data.content}`
    );
    if (sensitive.hasSensitive) {
      skippedSensitiveCount += 1;
      continue;
    }
    if (
      hasDuplicateMemoryTitle(
        mode === 'replace' ? validMemories : [...draft.memories, ...validMemories],
        validated.data.title
      )
    ) {
      skippedDuplicateCount += 1;
      continue;
    }
    validMemories.push({
      id:
        typeof rec.id === 'string' && /^[a-zA-Z0-9_-]{3,64}$/.test(rec.id)
          ? rec.id
          : createIdFn('mem'),
      ...validated.data,
      accessCount:
        typeof rec.accessCount === 'number' && Number.isFinite(rec.accessCount)
          ? Math.max(0, Math.round(rec.accessCount))
          : 0,
      sourceAgent: 'user',
      createdAt: normalizeIsoTimestamp(rec.createdAt, nowIso),
      updatedAt: normalizeIsoTimestamp(rec.updatedAt, nowIso),
    });
  }

  const validTasks: TaskItem[] = [];
  const existingTaskKeys = new Set(
    (mode === 'replace' ? [] : draft.tasks).map(
      (t) => `${t.title.trim().toLowerCase()}::${t.remindAt ?? ''}`
    )
  );
  for (const item of rawTasks) {
    const rec =
      item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    if (!rec) continue;
    const validated = validateTaskPayload(rec);
    if (!validated.ok) continue;
    const sensitive = detectSensitiveData(
      `${validated.data.title} ${validated.data.notes}`
    );
    if (sensitive.hasSensitive) {
      skippedSensitiveCount += 1;
      continue;
    }
    const dedupeKey = `${validated.data.title.trim().toLowerCase()}::${
      validated.data.remindAt ?? ''
    }`;
    if (existingTaskKeys.has(dedupeKey)) {
      skippedDuplicateCount += 1;
      continue;
    }
    existingTaskKeys.add(dedupeKey);
    validTasks.push({
      id:
        typeof rec.id === 'string' && /^[a-zA-Z0-9_-]{3,64}$/.test(rec.id)
          ? rec.id
          : createIdFn('task'),
      ...validated.data,
      snoozedUntil: validated.data.snoozedUntil ?? null,
      triggeredAt: validated.data.triggeredAt ?? null,
      missed: Boolean(validated.data.missed),
      agentId: 'user',
      createdAt: normalizeIsoTimestamp(rec.createdAt, nowIso),
      updatedAt: normalizeIsoTimestamp(rec.updatedAt, nowIso),
    });
  }

  const validNotes: NoteItem[] = [];
  const existingNoteTitles = new Set(
    (mode === 'replace' ? [] : draft.notes).map((n) =>
      n.title.trim().toLowerCase()
    )
  );
  for (const item of rawNotes) {
    const rec =
      item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    if (!rec) continue;
    const validated = validateNotePayload(rec);
    if (!validated.ok) continue;
    const sensitive = detectSensitiveData(
      `${validated.data.title} ${validated.data.content}`
    );
    if (sensitive.hasSensitive) {
      skippedSensitiveCount += 1;
      continue;
    }
    const titleKey = validated.data.title.trim().toLowerCase();
    if (existingNoteTitles.has(titleKey)) {
      skippedDuplicateCount += 1;
      continue;
    }
    existingNoteTitles.add(titleKey);
    validNotes.push({
      id:
        typeof rec.id === 'string' && /^[a-zA-Z0-9_-]{3,64}$/.test(rec.id)
          ? rec.id
          : createIdFn('note'),
      ...validated.data,
      sourceAgent: 'user',
      createdAt: normalizeIsoTimestamp(rec.createdAt, nowIso),
      updatedAt: normalizeIsoTimestamp(rec.updatedAt, nowIso),
    });
  }

  const validRoutines: AutomationRoutine[] = [];
  const existingRoutineTitles = new Set(
    (mode === 'replace' ? [] : draft.routines ?? []).map((r) =>
      r.title.trim().toLowerCase()
    )
  );
  for (const item of rawRoutines) {
    const rec =
      item && typeof item === 'object' && !Array.isArray(item)
        ? (item as Record<string, unknown>)
        : null;
    if (!rec) continue;
    const validated = validateRoutinePayload(rec);
    if (!validated.ok) continue;

    const routineSensitive = detectSensitiveData(
      [
        validated.data.title,
        validated.data.description,
        validated.data.plainText,
        validated.data.voiceTrigger,
        ...validated.data.steps.map(
          (s) =>
            `${s.label} ${s.params?.prompt ?? ''} ${s.params?.title ?? ''} ${s.params?.query ?? ''}`
        ),
      ].join(' ')
    );
    if (routineSensitive.hasSensitive) {
      skippedSensitiveCount += 1;
      continue;
    }

    const isBuiltInBriefing = rec.id === DAILY_BRIEFING_ROUTINE_ID;
    if (mode === 'merge' && !isBuiltInBriefing) {
      const titleKey = validated.data.title.trim().toLowerCase();
      if (existingRoutineTitles.has(titleKey)) {
        skippedDuplicateCount += 1;
        continue;
      }
      existingRoutineTitles.add(titleKey);
    }

    validRoutines.push({
      id: isBuiltInBriefing
        ? DAILY_BRIEFING_ROUTINE_ID
        : typeof rec.id === 'string' && /^[a-zA-Z0-9_-]{3,64}$/.test(rec.id)
          ? rec.id
          : createIdFn('routine'),
      ...validated.data,
      builtIn: isBuiltInBriefing,
      lastScheduledRunDateIst:
        typeof rec.lastScheduledRunDateIst === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(rec.lastScheduledRunDateIst)
          ? rec.lastScheduledRunDateIst
          : null,
      createdAt: normalizeIsoTimestamp(rec.createdAt, nowIso),
      updatedAt: normalizeIsoTimestamp(rec.updatedAt, nowIso),
    });
  }

  if (mode === 'replace') {
    draft.memories = validMemories;
    draft.tasks = validTasks;
    draft.notes = validNotes;
    const hasBriefing = validRoutines.some(
      (r) => r.id === DAILY_BRIEFING_ROUTINE_ID
    );
    draft.routines = hasBriefing
      ? validRoutines
      : [createDefaultDailyBriefingRoutine(nowIso), ...validRoutines];
  } else {
    draft.memories = [...validMemories, ...draft.memories];
    draft.tasks = [...validTasks, ...draft.tasks];
    draft.notes = [...validNotes, ...draft.notes];
    const builtInFromBackup = validRoutines.find(
      (r) => r.id === DAILY_BRIEFING_ROUTINE_ID
    );
    const customFromBackup = validRoutines.filter(
      (r) => r.id !== DAILY_BRIEFING_ROUTINE_ID
    );
    const currentRoutines = draft.routines ?? [
      createDefaultDailyBriefingRoutine(nowIso),
    ];
    draft.routines = [
      ...currentRoutines.map((r) =>
        r.id === DAILY_BRIEFING_ROUTINE_ID && builtInFromBackup
          ? {
              ...r,
              scheduleEnabled: builtInFromBackup.scheduleEnabled,
              scheduleTimeIst: builtInFromBackup.scheduleTimeIst,
              voiceTrigger: builtInFromBackup.voiceTrigger,
              updatedAt: nowIso,
            }
          : r
      ),
      ...customFromBackup,
    ];
  }

  let settingsRestored = false;
  if (data.settings && typeof data.settings === 'object') {
    const settingsObj = data.settings as Record<string, unknown>;
    if (settingsObj.voiceSettings) {
      draft.voiceSettings = normalizeVoiceSettingsForRestore(
        settingsObj.voiceSettings
      );
      settingsRestored = true;
    }
    if (settingsObj.securitySettings) {
      draft.securitySettings = normalizeSecuritySettingsForRestore(
        settingsObj.securitySettings
      );
      settingsRestored = true;
    }
    if (settingsObj.nudgeSettings) {
      draft.nudgeSettings = normalizeNudgeSettings(settingsObj.nudgeSettings);
      settingsRestored = true;
    }
  }

  return {
    ok: true,
    summary: {
      memoriesAdded: validMemories.length,
      tasksAdded: validTasks.length,
      notesAdded: validNotes.length,
      routinesAdded:
        mode === 'replace'
          ? validRoutines.length
          : validRoutines.filter((r) => r.id !== DAILY_BRIEFING_ROUTINE_ID).length,
      settingsRestored,
      skippedSensitiveCount,
      skippedDuplicateCount,
    },
  };
}

export const WEEKLY_BACKUP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
export const BACKUP_REMINDER_SNOOZE_MS = 24 * 60 * 60 * 1000;
export const BACKUP_REMINDER_SNOOZED_UNTIL_KEY =
  'jarvis-backup-reminder-snoozed-until';

export function parseBackupTimestampMs(
  value: string | number | null | undefined
): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const asNum = Number(trimmed);
    return Number.isFinite(asNum) && asNum > 0 ? asNum : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function getBackupReminderSnoozeUntil(nowMs: number = Date.now()): number {
  return nowMs + BACKUP_REMINDER_SNOOZE_MS;
}

export function shouldShowWeeklyBackupReminder(params: {
  lastBackupAt: string | null | undefined;
  snoozedUntilMs: number | null | undefined;
  nowMs?: number;
}): boolean {
  const nowMs = params.nowMs ?? Date.now();
  const snoozedUntil = parseBackupTimestampMs(params.snoozedUntilMs);
  if (snoozedUntil !== null && nowMs < snoozedUntil) {
    return false;
  }
  const lastBackupMs = parseBackupTimestampMs(params.lastBackupAt);
  if (lastBackupMs === null) {
    return true;
  }
  return nowMs - lastBackupMs >= WEEKLY_BACKUP_INTERVAL_MS;
}

export function getDaysSinceLastBackup(
  lastBackupAt: string | null | undefined,
  nowMs: number = Date.now()
): number | null {
  const lastBackupMs = parseBackupTimestampMs(lastBackupAt);
  if (lastBackupMs === null) return null;
  const diff = Math.max(0, nowMs - lastBackupMs);
  return Math.floor(diff / (24 * 60 * 60 * 1000));
}

