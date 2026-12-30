import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_AGENTS } from '../src/shared/agents.ts';
import {
  clampSpeechPitch,
  clampSpeechRate,
  clampVoiceSilenceWaitSec,
  normalizeVoiceStyle,
  VOICE_SILENCE_WAIT_DEFAULT_SEC,
} from '../src/shared/voiceUtils.ts';
import { reconcileMissedReminders } from '../src/shared/reminderUtils.ts';
import {
  createDefaultDailyBriefingRoutine,
  DAILY_BRIEFING_ROUTINE_ID,
} from '../src/shared/automationUtils.ts';
import {
  DEFAULT_NUDGE_SETTINGS,
  normalizeNudgeSettings,
} from '../src/shared/proactiveUtils.ts';
import {
  DEFAULT_OPENROUTER_FREE_MODEL,
  normalizeOpenRouterFreeModelId,
} from '../src/shared/providerUtils.ts';
import { sanitizePersistedUploadedFileRef } from '../src/shared/uploadUtils.ts';
import type {
  AgentConfig,
  AgentId,
  AutomationRoutine,
  AutomationRunLog,
  ChatMessage,
  ConversationSession,
  MemoryItem,
  NoteItem,
  PendingAction,
  SecuritySettings,
  TaskItem,
  VoiceSettings,
  WorkspaceState,
} from '../src/shared/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'jarvis-store.json');

if (!STORE_PATH.startsWith(DATA_DIR + path.sep)) {
  throw new Error('Invalid store path configuration.');
}

function createInitialWorkspaceState(): WorkspaceState {
  const now = new Date().toISOString();
  const initialSessionId = 'session-primary';

  const memories: MemoryItem[] = [
    {
      id: 'mem-tab-s9',
      title: 'Primary Device: Samsung Galaxy Tab S9',
      content:
        'User operates Project Jarvis primarily in the web browser on a Samsung Galaxy Tab S9 (11-inch AMOLED, touch & S Pen capable). Keep responses scannable, concise, and tablet-friendly.',
      tier: 'core',
      category: 'device',
      tags: ['galaxy-tab-s9', 'tablet', 'browser'],
      importance: 5,
      pinned: true,
      accessCount: 1,
      sourceAgent: 'curator',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'mem-voice-pref',
      title: 'Voice Briefing Cadence',
      content:
        'Prefer direct, natural spoken summaries free of unnecessary markdown clutter when voice output is enabled.',
      tier: 'procedural',
      category: 'preference',
      tags: ['voice', 'tts', 'style'],
      importance: 4,
      pinned: true,
      accessCount: 1,
      sourceAgent: 'curator',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'mem-free-tier',
      title: 'Free-Tier Runtime Architecture',
      content:
        'Workspace runs on free-tier Gemini 4 Hydrogen, Gemini 3.8 Flash Lite TTS, browser Web Speech API, and local Node.js persistent vault.',
      tier: 'core',
      category: 'project',
      tags: ['architecture', 'free-tier', 'gemini'],
      importance: 3,
      pinned: false,
      accessCount: 1,
      sourceAgent: 'orchestrator',
      createdAt: now,
      updatedAt: now,
    },
  ];

  const tasks: TaskItem[] = [
    {
      id: 'task-voice-cal',
      title: 'Test voice command & neural TTS briefing',
      notes: 'Try tapping the microphone button to dictate a command or ask Jarvis to remember a preference.',
      priority: 'medium',
      status: 'pending',
      dueLabel: 'Today',
      agentId: 'planner',
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'task-memory-audit',
      title: 'Pin key personal or project facts in Memory Vault',
      notes: 'Pinned core memories are always surfaced to modular agents during conversations.',
      priority: 'low',
      status: 'pending',
      dueLabel: 'This Week',
      agentId: 'curator',
      createdAt: now,
      updatedAt: now,
    },
  ];

  const notes: NoteItem[] = [
    {
      id: 'note-welcome',
      title: 'Galaxy Tab S9 Quick Workspace Guide',
      content:
        'Use Command for streaming multi-agent chats, Tasks & Notes for structured tracking, Memory Vault for long-term facts, and Settings for usage metrics and approval guardrails.',
      tags: ['guide', 'tablet'],
      sourceAgent: 'writer',
      createdAt: now,
      updatedAt: now,
    },
  ];

  const welcomeMessage: ChatMessage = {
    id: 'msg-welcome',
    role: 'assistant',
    content:
      'Project Jarvis is online. Your streaming AI orchestrator, specialist agents, voice controls, calculator & notes tools, and persistent Memory Vault are ready. External actions always request your permission first.',
    agentId: 'orchestrator',
    agentName: 'Jarvis Core',
    routingReason: 'System initialization',
    recalledMemoryIds: ['mem-tab-s9', 'mem-voice-pref'],
    createdAt: now,
  };

  const sessions: ConversationSession[] = [
    {
      id: initialSessionId,
      title: 'Primary Briefing',
      activeAgentId: 'auto',
      messages: [welcomeMessage],
      createdAt: now,
      updatedAt: now,
    },
  ];

  const voiceSettings: VoiceSettings = {
    ttsEnabled: false,
    ttsEngine: 'browser',
    ttsEngineUserSelected: false,
    voiceName: 'Puck',
    voiceStyle: 'friendly',
    voiceStyleUserSelected: false,
    browserVoiceName: '',
    browserVoiceLang: '',
    browserVoiceURI: '',
    recognitionLang: 'bilingual',
    autoSendVoice: true,
    autoSendVoiceUserSelected: false,
    silenceWaitSec: VOICE_SILENCE_WAIT_DEFAULT_SEC,
    handsFreeMode: false,
    speechRate: 1.0,
    speechPitch: 1.0,
  };

  const securitySettings: SecuritySettings = {
    requireExternalApproval: true,
    requireMemoryApproval: false,
    allowWebGrounding: true,
    liteMode: false,
    autoGroqFallback: false,
    openRouterModel: DEFAULT_OPENROUTER_FREE_MODEL,
  };

  return {
    memories,
    tasks,
    notes,
    pendingActions: [],
    agents: DEFAULT_AGENTS.map((a) => ({ ...a })),
    sessions,
    activeSessionId: initialSessionId,
    voiceSettings,
    securitySettings,
    nudgeSettings: { ...DEFAULT_NUDGE_SETTINGS },
    agentRuns: [],
    routines: [createDefaultDailyBriefingRoutine(now)],
    automationRuns: [],
    lastBackupAt: null,
  };
}

function mergeAgentsList(savedAgents?: AgentConfig[]): AgentConfig[] {
  if (!Array.isArray(savedAgents) || savedAgents.length === 0) {
    return DEFAULT_AGENTS.map((a) => ({ ...a }));
  }
  const byId = new Map(savedAgents.map((a) => [a.id, a]));
  return DEFAULT_AGENTS.map((def) => {
    const existing = byId.get(def.id);
    if (!existing) return { ...def };
    return {
      ...def,
      ...existing,
      model:
        existing.model === 'gemini-4-hydrogen' ||
        existing.model === 'gemini-3.5-flash-lite'
          ? existing.model
          : def.model,
      name: def.name,
      role: def.role,
      description: def.description,
    };
  });
}

let writeQueue: Promise<void> = Promise.resolve();
let cachedState: WorkspaceState | null = null;
let cachedAdminAuthHash: string | null = null;

const MAX_MEMORIES = 500;
const MAX_TASKS = 300;
const MAX_NOTES = 300;
const MAX_SESSIONS = 50;
const MAX_PENDING_ACTIONS = 100;
const MAX_AGENT_RUNS = 40;
const MAX_ROUTINES = 40;
const MAX_AUTOMATION_RUNS = 50;

interface PersistedStorePayload extends WorkspaceState {
  adminAuthHash?: string | null;
}

function mergeRoutinesList(
  savedRoutines?: AutomationRoutine[],
  nowIso: string = new Date().toISOString()
): AutomationRoutine[] {
  const defaultBriefing = createDefaultDailyBriefingRoutine(nowIso);
  if (!Array.isArray(savedRoutines) || savedRoutines.length === 0) {
    return [defaultBriefing];
  }
  const hasBuiltIn = savedRoutines.some((r) => r.id === DAILY_BRIEFING_ROUTINE_ID);
  return hasBuiltIn ? savedRoutines : [defaultBriefing, ...savedRoutines];
}

function stripRawAttachmentProps(record: unknown): void {
  if (!record || typeof record !== 'object') return;
  const obj = record as Record<string, unknown>;
  delete obj.dataBase64;
  delete obj.textContent;
  delete obj.fileAttachment;
  delete obj.pdfBase64;
  delete obj.thumbnailUrl;
}

export function sanitizeWorkspaceAttachmentData(state: WorkspaceState): void {
  if (Array.isArray(state.sessions)) {
    for (const session of state.sessions) {
      if (!Array.isArray(session.messages)) continue;
      for (const msg of session.messages) {
        stripRawAttachmentProps(msg);
        if (msg.uploadedFileRef) {
          const cleanRef = sanitizePersistedUploadedFileRef(msg.uploadedFileRef);
          if (cleanRef) {
            msg.uploadedFileRef = cleanRef;
          } else {
            delete msg.uploadedFileRef;
          }
        }
      }
    }
  }
  if (Array.isArray(state.pendingActions)) {
    for (const act of state.pendingActions) {
      stripRawAttachmentProps(act);
      if (act.payload && typeof act.payload === 'object') {
        stripRawAttachmentProps(act.payload);
      }
    }
  }
  if (Array.isArray(state.agentRuns)) {
    for (const run of state.agentRuns) {
      stripRawAttachmentProps(run);
    }
  }
}

function enforceBounds(state: WorkspaceState): void {
  sanitizeWorkspaceAttachmentData(state);
  if (state.memories.length > MAX_MEMORIES) {
    state.memories = state.memories.slice(0, MAX_MEMORIES);
  }
  if (state.tasks.length > MAX_TASKS) {
    state.tasks = state.tasks.slice(0, MAX_TASKS);
  }
  if (state.notes.length > MAX_NOTES) {
    state.notes = state.notes.slice(0, MAX_NOTES);
  }
  if (state.sessions.length > MAX_SESSIONS) {
    state.sessions = state.sessions.slice(0, MAX_SESSIONS);
  }
  if (state.pendingActions.length > MAX_PENDING_ACTIONS) {
    state.pendingActions = state.pendingActions.slice(0, MAX_PENDING_ACTIONS);
  }
  if (state.agentRuns.length > MAX_AGENT_RUNS) {
    state.agentRuns = state.agentRuns.slice(0, MAX_AGENT_RUNS);
  }
  if (Array.isArray(state.routines) && state.routines.length > MAX_ROUTINES) {
    state.routines = state.routines.slice(0, MAX_ROUTINES);
  }
  if (
    Array.isArray(state.automationRuns) &&
    state.automationRuns.length > MAX_AUTOMATION_RUNS
  ) {
    state.automationRuns = state.automationRuns.slice(0, MAX_AUTOMATION_RUNS);
  }
}

async function persistToDisk(
  state: WorkspaceState,
  adminAuthHash: string | null
): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmpPath = path.resolve(
    DATA_DIR,
    `jarvis-store.${crypto.randomUUID()}.tmp`
  );
  if (!tmpPath.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Invalid temporary store path.');
  }
  const payload: PersistedStorePayload = {
    ...state,
    ...(adminAuthHash ? { adminAuthHash } : {}),
  };
  await fs.writeFile(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  await fs.rename(tmpPath, STORE_PATH);
}

export async function readWorkspace(): Promise<WorkspaceState> {
  if (cachedState) {
    reconcileMissedReminders(cachedState.tasks, new Date());
    return structuredClone(cachedState);
  }
  try {
    const raw = await fs.readFile(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedStorePayload>;
    const defaults = createInitialWorkspaceState();
    cachedAdminAuthHash =
      typeof parsed.adminAuthHash === 'string' && parsed.adminAuthHash.startsWith('scrypt$')
        ? parsed.adminAuthHash
        : null;

    const state: WorkspaceState = {
      memories: Array.isArray(parsed.memories) ? parsed.memories : defaults.memories,
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : defaults.tasks,
      notes: Array.isArray(parsed.notes) ? parsed.notes : defaults.notes,
      pendingActions: Array.isArray(parsed.pendingActions)
        ? parsed.pendingActions
        : [],
      agents: mergeAgentsList(parsed.agents),
      sessions:
        Array.isArray(parsed.sessions) && parsed.sessions.length > 0
          ? parsed.sessions
          : defaults.sessions,
      activeSessionId:
        typeof parsed.activeSessionId === 'string' && parsed.activeSessionId
          ? parsed.activeSessionId
          : defaults.activeSessionId,
      voiceSettings: parsed.voiceSettings
        ? (() => {
            const rawStyle = parsed.voiceSettings.voiceStyle;
            const style =
              parsed.voiceSettings.voiceStyleUserSelected ||
              rawStyle === 'tyler' ||
              rawStyle === 'professional' ||
              rawStyle === 'friendly'
                ? normalizeVoiceStyle(rawStyle)
                : 'friendly';
            return {
              ...defaults.voiceSettings,
              ...parsed.voiceSettings,
              voiceStyle: style,
              voiceStyleUserSelected: Boolean(
                parsed.voiceSettings.voiceStyleUserSelected ||
                  rawStyle === 'tyler' ||
                  rawStyle === 'professional'
              ),
              ttsEngine: parsed.voiceSettings.ttsEngineUserSelected
                ? parsed.voiceSettings.ttsEngine ?? 'browser'
                : 'browser',
              autoSendVoice: parsed.voiceSettings.autoSendVoiceUserSelected
                ? Boolean(parsed.voiceSettings.autoSendVoice)
                : true,
              silenceWaitSec: clampVoiceSilenceWaitSec(
                parsed.voiceSettings.silenceWaitSec,
                VOICE_SILENCE_WAIT_DEFAULT_SEC
              ),
              speechPitch: clampSpeechPitch(
                parsed.voiceSettings.speechPitch,
                style === 'tyler' ? 0.7 : 1.0
              ),
              speechRate: clampSpeechRate(
                parsed.voiceSettings.speechRate,
                style === 'tyler' ? 0.9 : 1.0
              ),
            };
          })()
        : defaults.voiceSettings,
      securitySettings: parsed.securitySettings
        ? {
            ...defaults.securitySettings,
            ...parsed.securitySettings,
            requireExternalApproval: true,
            liteMode: Boolean(parsed.securitySettings.liteMode),
            autoGroqFallback: Boolean(parsed.securitySettings.autoGroqFallback),
            openRouterModel: normalizeOpenRouterFreeModelId(
              parsed.securitySettings.openRouterModel
            ),
          }
        : defaults.securitySettings,
      nudgeSettings: normalizeNudgeSettings(parsed.nudgeSettings),
      agentRuns: Array.isArray(parsed.agentRuns) ? parsed.agentRuns : [],
      routines: mergeRoutinesList(parsed.routines),
      automationRuns: Array.isArray(parsed.automationRuns)
        ? (parsed.automationRuns as AutomationRunLog[])
        : [],
      lastBackupAt:
        typeof parsed.lastBackupAt === 'string' ? parsed.lastBackupAt : null,
    };
    reconcileMissedReminders(state.tasks, new Date());
    enforceBounds(state);
    cachedState = state;
    return structuredClone(state);
  } catch {
    const initial = createInitialWorkspaceState();
    cachedAdminAuthHash = null;
    cachedState = initial;
    await persistToDisk(initial, null);
    return structuredClone(initial);
  }
}

export async function getAdminAuthHash(): Promise<string | null> {
  await readWorkspace();
  return cachedAdminAuthHash;
}

export async function claimAdminAuthHash(hash: string): Promise<boolean> {
  let claimed = false;
  const next = writeQueue.then(async () => {
    const current = await readWorkspace();
    if (cachedAdminAuthHash) {
      claimed = false;
      return;
    }
    cachedAdminAuthHash = hash;
    await persistToDisk(current, cachedAdminAuthHash);
    claimed = true;
  });
  writeQueue = next.catch(() => {});
  await next;
  return claimed;
}

export async function updateWorkspace<T>(
  mutator: (draft: WorkspaceState) => Promise<T> | T
): Promise<{ state: WorkspaceState; result: T }> {
  let outcome!: { state: WorkspaceState; result: T };
  const next = writeQueue.then(async () => {
    const current = await readWorkspace();
    const result = await mutator(current);
    enforceBounds(current);
    cachedState = current;
    await persistToDisk(current, cachedAdminAuthHash);
    outcome = { state: structuredClone(current), result };
  });
  writeQueue = next.catch(() => {});
  await next;
  return outcome;
}

export function createId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

export function mergeAgentStats(
  agents: AgentConfig[],
  agentId: AgentId
): AgentConfig[] {
  const now = new Date().toISOString();
  return agents.map((agent) =>
    agent.id === agentId
      ? { ...agent, runCount: agent.runCount + 1, lastRunAt: now }
      : agent
  );
}
