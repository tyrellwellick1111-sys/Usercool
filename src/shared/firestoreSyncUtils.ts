import { buildFullBackupPayload, JARVIS_BACKUP_FORMAT, JARVIS_BACKUP_VERSION, type JarvisFullBackupPayload } from './backupUtils.ts';
import { DEFAULT_NUDGE_SETTINGS, normalizeNudgeSettings } from './proactiveUtils.ts';
import { DEFAULT_VOICE_SETTINGS } from './voiceUtils.ts';
import { normalizeOpenRouterFreeModelId } from './providerUtils.ts';
import type {
  AutomationRoutine,
  ChatMessage,
  ConversationSession,
  MemoryItem,
  NoteItem,
  NudgeSettings,
  SecuritySettings,
  TaskItem,
  VoiceSettings,
  WorkspaceState,
} from './types.ts';

const SECRET_KEY_RE =
  /^(?:adminAuthHash|apiKey|api_key|geminiApiKey|groqApiKey|openRouterApiKey|openrouterApiKey|anthropicApiKey|xaiApiKey|passcode|password|secret|sessionToken|token|bearer)$/i;

export const FIRESTORE_MAX_MEMORIES = 500;
export const FIRESTORE_MAX_TASKS = 300;
export const FIRESTORE_MAX_NOTES = 300;
export const FIRESTORE_MAX_ROUTINES = 40;
export const FIRESTORE_MAX_SESSIONS = 30;
export const FIRESTORE_MAX_MESSAGES_PER_SESSION = 60;
export const FIRESTORE_MAX_TAGS = 20;

export function stripSecretsDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripSecretsDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k)) continue;
      if (v === undefined) continue;
      out[k] = stripSecretsDeep(v);
    }
    return out as T;
  }
  return value;
}

export function sanitizeDocId(rawId: string, fallbackPrefix = 'item'): string {
  const cleaned = String(rawId ?? '')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 128);
  if (cleaned.length >= 1) return cleaned;
  return `${fallbackPrefix}-${Date.now().toString(36)}`;
}

function clampString(raw: unknown, maxLen: number, fallback = ''): string {
  const str = typeof raw === 'string' ? raw : fallback;
  return str.length > maxLen ? str.slice(0, maxLen) : str;
}

function sanitizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
    .slice(0, FIRESTORE_MAX_TAGS)
    .map((t) => t.trim().slice(0, 64));
}

export function canSyncToCloud(params: {
  privateMode: boolean;
  userUid: string | null | undefined;
  emailVerified: boolean | null | undefined;
}): boolean {
  if (params.privateMode) return false;
  if (!params.userUid || typeof params.userUid !== 'string') return false;
  if (!params.emailVerified) return false;
  return true;
}

export function sanitizeMemoryForCloud(mem: MemoryItem, ownerId: string) {
  const validTiers = ['core', 'episodic', 'procedural', 'working'] as const;
  const validCats = ['preference', 'fact', 'project', 'device', 'workflow'] as const;
  const tier = validTiers.includes(mem.tier) ? mem.tier : 'episodic';
  const category = validCats.includes(mem.category) ? mem.category : 'fact';
  const importance = Math.min(5, Math.max(1, Math.round(Number(mem.importance) || 3)));
  const accessCount = Math.min(
    1_000_000,
    Math.max(0, Math.round(Number(mem.accessCount) || 0))
  );

  return {
    id: sanitizeDocId(mem.id, 'mem'),
    data: {
      ownerId,
      title: clampString(mem.title?.trim(), 200, 'Untitled Memory'),
      content: clampString(mem.content?.trim(), 8000, ' '),
      tier,
      category,
      tags: sanitizeTags(mem.tags),
      importance,
      pinned: Boolean(mem.pinned),
      accessCount,
      sourceAgent: clampString(mem.sourceAgent, 40, 'user'),
    },
  };
}

export function sanitizeTaskForCloud(task: TaskItem, ownerId: string) {
  const validPriorities = ['low', 'medium', 'high'] as const;
  const validStatuses = ['pending', 'in_progress', 'completed'] as const;
  const validRepeats = ['none', 'daily', 'weekly'] as const;

  const priority = validPriorities.includes(task.priority) ? task.priority : 'medium';
  const status = validStatuses.includes(task.status) ? task.status : 'pending';
  const repeat = task.repeat && validRepeats.includes(task.repeat) ? task.repeat : 'none';
  const kind = task.kind === 'reminder' ? 'reminder' : 'task';

  return {
    id: sanitizeDocId(task.id, 'task'),
    data: {
      ownerId,
      title: clampString(task.title?.trim(), 240, 'Untitled Task'),
      notes: clampString(task.notes ?? '', 4000, ''),
      priority,
      status,
      dueLabel: clampString(task.dueLabel ?? '', 120, ''),
      kind,
      remindAt: task.remindAt ? clampString(task.remindAt, 64) : null,
      repeat,
      snoozedUntil: task.snoozedUntil ? clampString(task.snoozedUntil, 64) : null,
      triggeredAt: task.triggeredAt ? clampString(task.triggeredAt, 64) : null,
      missed: Boolean(task.missed),
      agentId: clampString(task.agentId, 40, 'user'),
    },
  };
}

export function sanitizeNoteForCloud(note: NoteItem, ownerId: string) {
  return {
    id: sanitizeDocId(note.id, 'note'),
    data: {
      ownerId,
      title: clampString(note.title?.trim(), 200, 'Untitled Note'),
      content: clampString(note.content ?? '', 20000, ''),
      tags: sanitizeTags(note.tags),
      sourceAgent: clampString(note.sourceAgent, 40, 'user'),
    },
  };
}

export function sanitizeRoutineForCloud(routine: AutomationRoutine, ownerId: string) {
  const safeSteps = Array.isArray(routine.steps)
    ? routine.steps.slice(0, 12).map((s) =>
        stripSecretsDeep({
          id: clampString(s.id, 64, 'step'),
          kind: clampString(s.kind, 48, 'summarize'),
          label: clampString(s.label, 200, ''),
          ...(s.params ? { params: stripSecretsDeep(s.params) } : {}),
        })
      )
    : [];

  return {
    id: sanitizeDocId(routine.id, 'routine'),
    data: {
      ownerId,
      title: clampString(routine.title?.trim(), 200, 'Untitled Routine'),
      description: clampString(routine.description ?? '', 1000, ''),
      plainText: clampString(routine.plainText ?? '', 2000, ''),
      steps: safeSteps,
      voiceTrigger: clampString(routine.voiceTrigger ?? '', 200, ''),
      scheduleEnabled: Boolean(routine.scheduleEnabled),
      scheduleTimeIst: clampString(routine.scheduleTimeIst ?? '09:00', 16, '09:00'),
      builtIn: Boolean(routine.builtIn),
      lastScheduledRunDateIst: routine.lastScheduledRunDateIst
        ? clampString(routine.lastScheduledRunDateIst, 32)
        : null,
    },
  };
}

function sanitizeMessageForCloud(msg: ChatMessage): Record<string, unknown> {
  return stripSecretsDeep({
    id: clampString(msg.id, 64, 'msg'),
    role: msg.role === 'assistant' ? 'assistant' : 'user',
    content: clampString(msg.content ?? '', 8000, ''),
    agentId: clampString(msg.agentId, 40, 'orchestrator'),
    agentName: clampString(msg.agentName, 80, 'Jarvis'),
    createdAt: clampString(msg.createdAt, 64, new Date().toISOString()),
    ...(msg.modelUsed ? { modelUsed: clampString(msg.modelUsed, 80) } : {}),
    ...(msg.provider ? { provider: clampString(msg.provider, 24) } : {}),
    ...(msg.attachmentName ? { attachmentName: clampString(msg.attachmentName, 160) } : {}),
  });
}

export function sanitizeSessionForCloud(session: ConversationSession, ownerId: string) {
  const safeMessages = Array.isArray(session.messages)
    ? session.messages
        .slice(-FIRESTORE_MAX_MESSAGES_PER_SESSION)
        .map((m) => sanitizeMessageForCloud(m))
    : [];

  return {
    id: sanitizeDocId(session.id, 'session'),
    data: {
      ownerId,
      title: clampString(session.title?.trim(), 200, 'Conversation'),
      messages: safeMessages,
    },
  };
}

export function sanitizeSettingsForCloud(workspace: WorkspaceState, ownerId: string) {
  const voiceSettings: VoiceSettings = stripSecretsDeep({
    ...DEFAULT_VOICE_SETTINGS,
    ...(workspace.voiceSettings ?? {}),
  });
  const securitySettings: SecuritySettings = {
    requireExternalApproval: true,
    requireMemoryApproval: Boolean(workspace.securitySettings?.requireMemoryApproval),
    allowWebGrounding: workspace.securitySettings?.allowWebGrounding !== false,
    liteMode: Boolean(workspace.securitySettings?.liteMode),
    autoGroqFallback: Boolean(workspace.securitySettings?.autoGroqFallback),
    openRouterModel: normalizeOpenRouterFreeModelId(
      workspace.securitySettings?.openRouterModel
    ),
  };
  const nudgeSettings: NudgeSettings = normalizeNudgeSettings(
    workspace.nudgeSettings ?? DEFAULT_NUDGE_SETTINGS
  );

  return {
    ownerId,
    voiceSettings,
    securitySettings,
    nudgeSettings,
    lastBackupAt: workspace.lastBackupAt ? clampString(workspace.lastBackupAt, 64) : null,
  };
}

export interface CloudWorkspaceData {
  memories: MemoryItem[];
  tasks: TaskItem[];
  notes: NoteItem[];
  routines: AutomationRoutine[];
  sessions: ConversationSession[];
  settings: {
    voiceSettings?: VoiceSettings;
    securitySettings?: SecuritySettings;
    nudgeSettings?: NudgeSettings;
    lastBackupAt?: string | null;
  } | null;
}

function mergeById<T extends { id: string; updatedAt?: string }>(
  localItems: T[],
  cloudItems: T[]
): T[] {
  const map = new Map<string, T>();
  for (const item of localItems) {
    map.set(item.id, item);
  }
  for (const cloudItem of cloudItems) {
    const existing = map.get(cloudItem.id);
    if (!existing) {
      map.set(cloudItem.id, cloudItem);
      continue;
    }
    const existingMs = existing.updatedAt ? Date.parse(existing.updatedAt) : 0;
    const cloudMs = cloudItem.updatedAt ? Date.parse(cloudItem.updatedAt) : 0;
    if (cloudMs >= existingMs) {
      map.set(cloudItem.id, cloudItem);
    }
  }
  return Array.from(map.values());
}

export function mergeCloudAndLocalWorkspace(
  localWs: WorkspaceState,
  cloud: CloudWorkspaceData
): WorkspaceState {
  const memories = mergeById(localWs.memories ?? [], cloud.memories ?? []);
  const tasks = mergeById(localWs.tasks ?? [], cloud.tasks ?? []);
  const notes = mergeById(localWs.notes ?? [], cloud.notes ?? []);
  const routines = mergeById(localWs.routines ?? [], cloud.routines ?? []);

  const localBackupMs = localWs.lastBackupAt ? Date.parse(localWs.lastBackupAt) : 0;
  const cloudBackupMs = cloud.settings?.lastBackupAt
    ? Date.parse(cloud.settings.lastBackupAt)
    : 0;
  const lastBackupAt =
    cloudBackupMs > localBackupMs
      ? cloud.settings?.lastBackupAt ?? localWs.lastBackupAt ?? null
      : localWs.lastBackupAt ?? cloud.settings?.lastBackupAt ?? null;

  return {
    ...localWs,
    memories,
    tasks,
    notes,
    routines,
    lastBackupAt,
  };
}

export function buildCloudBackupPayload(
  localWs: WorkspaceState,
  cloud: CloudWorkspaceData,
  exportedAt: string = new Date().toISOString()
): JarvisFullBackupPayload {
  const merged = mergeCloudAndLocalWorkspace(localWs, cloud);
  const payload = buildFullBackupPayload(merged, exportedAt);
  return {
    ...payload,
    format: JARVIS_BACKUP_FORMAT,
    version: JARVIS_BACKUP_VERSION,
  };
}
