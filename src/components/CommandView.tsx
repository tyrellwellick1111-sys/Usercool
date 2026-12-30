import {
  BookmarkPlus,
  Check,
  Copy,
  ExternalLink,
  FileDown,
  HelpCircle,
  ListPlus,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import type { MicPermissionState, VoiceStatus } from '../hooks/useVoiceEngine';
import type {
  ActiveInAppNudge,
  AgentConfig,
  AgentId,
  AgentToolExecution,
  ChatMessage,
  ChatMode,
  ConversationSession,
  ExecutionPlanStep,
  FileAttachment,
  MemoryItem,
  NudgeKind,
  NudgeSettings,
  PendingAction,
  PendingMemorySuggestion,
  ResearchMode,
  RoutingCategory,
  TaskItem,
  TodaySummarySnapshot,
  ToolVerificationStatus,
  VoiceSettings,
} from '../shared/types';
import { EXAM_PREP_MODES } from '../shared/examPrepUtils';
import { routingCategoryFromAgentId } from '../shared/jarvisLogic';
import {
  formatRemainingFileLifetime,
  isUploadedFileExpired,
} from '../shared/uploadUtils';
import type { QuickCaptureSavePayload } from '../shared/quickCaptureUtils';
import type { AuthFetchFn } from '../utils/chunkedUploader';
import { ChatComposer, type ChatComposerHandle } from './ChatComposer';
import { MessageContent } from './MessageContent';
import { QuickCaptureBar, type QuickCaptureResult } from './QuickCaptureBar';
import { TodayPanel } from './TodayPanel';
import { VoiceOrbBar } from './VoiceOrbBar';
import { formatElapsedListeningTime } from '../shared/conversationUtils';
import { filterSessionsForAgent } from '../shared/followUpAndAgentChatUtils';
import { formatProviderBadgeLabel } from '../shared/providerUtils';

const CHAT_WINDOW_SIZE = 40;

export interface StreamingProgress {
  agentName: string;
  routingCategory?: RoutingCategory;
  routingReason: string;
  subtasks: string[];
  planSteps?: ExecutionPlanStep[];
  modelUsed?: string;
  provider?: ChatMessage['provider'];
  toolsUsed: AgentToolExecution[];
  text: string;
}

export interface PendingReminderDraftView {
  title: string;
  confirmationText: string;
  repeat: string;
}

function verificationBadgeClasses(status?: ToolVerificationStatus): string {
  switch (status) {
    case 'failed':
      return 'border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400';
    case 'queued':
      return 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300';
    case 'skipped':
      return 'border-slate-400/40 bg-slate-500/10 text-slate-600 dark:text-slate-300';
    default:
      return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
  }
}

interface CommandViewProps {
  sessions: ConversationSession[];
  activeSession: ConversationSession;
  agents: AgentConfig[];
  memories: MemoryItem[];
  tasks: TaskItem[];
  pendingActions: PendingAction[];
  selectedAgentId: AgentId | 'auto';
  researchMode: ResearchMode;
  composerRef: RefObject<ChatComposerHandle | null>;
  initialComposerDraft?: string | null;
  onConsumeInitialComposerDraft?: () => void;
  onComposerInputCleared?: () => void;
  fileAttachment: FileAttachment | null;
  isSending: boolean;
  streamingState: StreamingProgress | null;
  isConsolidating: boolean;
  consolidateNotice: string | null;
  chatError: string | null;
  canRetryChat?: boolean;
  canUseGroqFallback?: boolean;
  groqFallbackConfigured?: boolean;
  canUseOpenRouterFallback?: boolean;
  openRouterFallbackConfigured?: boolean;
  openRouterModel?: string;
  voiceStatus: VoiceStatus;
  listeningElapsedSec?: number;
  micPermission: MicPermissionState;
  ttsFallbackActive: boolean;
  interimText: string;
  pendingVoiceSend: string | null;
  audioLevel: number;
  voiceError: string | null;
  voiceWarning: string | null;
  voiceSettings: VoiceSettings;
  isDark: boolean;
  privateMode?: boolean;
  privateMessages?: ChatMessage[];
  onClearPrivateMessages?: () => void;
  onSelectSession: (id: string) => void;
  onNewSessionMode?: (mode: ChatMode) => void;
  onDeleteSession: (id: string) => void;
  onConsolidateSession: (id: string) => void;
  onSelectAgent: (id: AgentId | 'auto') => void;
  showFollowUps?: boolean;
  onChangeResearchMode: (mode: ResearchMode) => void;
  onAttachFile: (file: FileAttachment | null) => void;
  onAttachmentError: (msg: string) => void;
  onSubmitPrompt: (overridePrompt?: string) => void;
  onRetryChat?: () => void;
  onRetryWithGroq?: () => void;
  onRetryWithOpenRouter?: () => void;
  onSaveResearchToMemory?: (msg: ChatMessage) => void;
  onSaveResearchToTask?: (msg: ChatMessage) => void;
  onStopStreaming: () => void;
  onApproveAction: (id: string) => Promise<void>;
  onRejectAction: (id: string) => Promise<void>;
  onStartDictation: () => void;
  onStartAudioCapture: () => void;
  onCancelPendingVoiceSend: () => void;
  onStopVoiceSession: () => void;
  onStopListening: () => void;
  onStopListeningAndSend?: () => void;
  onSpeakMessage: (text: string, agentId: AgentId) => void;
  onPreviewVoice: () => void;
  onStopSpeaking: () => void;
  onToggleVoiceSettings: (patch: Partial<VoiceSettings>) => void;
  onToggleTheme: () => void;
  onToggleTaskStatus: (task: TaskItem) => void;
  onNavigateTab: (
    tab: 'study' | 'memory' | 'library' | 'tasks' | 'agents' | 'settings' | 'health'
  ) => void;
  onDismissWarning: () => void;
  onDismissError: () => void;
  pendingReminderDraft?: PendingReminderDraftView | null;
  onConfirmReminderDraft?: () => void;
  onCancelReminderDraft?: () => void;
  todaySnapshot: TodaySummarySnapshot;
  nudgeSettings?: NudgeSettings;
  activeNudge?: ActiveInAppNudge | null;
  onSnoozeReminder?: (id: string, minutes?: number) => Promise<void>;
  onAcknowledgeReminder?: (
    id: string,
    action: 'dismiss' | 'done',
    completeSeries?: boolean
  ) => Promise<void>;
  onUpdateNudgeSettings?: (
    patch: Partial<Pick<NudgeSettings, 'water' | 'break' | 'sleep' | 'speakAloud'>>
  ) => Promise<void>;
  onDismissNudge?: () => void;
  onTurnOffNudgeKind?: (kind: NudgeKind) => Promise<void>;
  onOpenWeeklySummary: () => void;
  onQuickCapture?: (
    payload: Extract<QuickCaptureSavePayload, { ok: true }>
  ) => Promise<QuickCaptureResult>;
  onUpdateMemoryContent?: (id: string, content: string) => Promise<boolean>;
  onDeleteMemoryItem?: (id: string) => Promise<boolean>;
  onConfirmMemorySuggestion?: (suggestion: PendingMemorySuggestion) => Promise<boolean>;
  authFetch: AuthFetchFn;
}

const STARTER_PROMPTS = [
  'Brief me on my open tasks and pinned memories',
  'Remember that I use Samsung DeX at 6 PM daily',
  'Plan a 3-step morning focus sprint for today',
  'Calculate round(sqrt(144) * 5) and save a quick note',
];


function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function CommandView({
  sessions,
  activeSession,
  agents,
  memories,
  tasks,
  pendingActions,
  selectedAgentId,
  researchMode,
  composerRef,
  initialComposerDraft = null,
  onConsumeInitialComposerDraft,
  onComposerInputCleared,
  fileAttachment,
  isSending,
  streamingState,
  isConsolidating,
  consolidateNotice,
  chatError,
  canRetryChat = false,
  canUseGroqFallback = false,
  groqFallbackConfigured = false,
  canUseOpenRouterFallback = false,
  openRouterFallbackConfigured = false,
  openRouterModel,
  voiceStatus,
  listeningElapsedSec = 0,
  micPermission,
  ttsFallbackActive,
  interimText,
  pendingVoiceSend,
  audioLevel,
  voiceError,
  voiceWarning,
  voiceSettings,
  isDark,
  privateMode = false,
  privateMessages = [],
  onClearPrivateMessages,
  onSelectSession,
  onNewSessionMode,
  onDeleteSession,
  onConsolidateSession,
  onSelectAgent,
  showFollowUps = true,
  onChangeResearchMode,
  onAttachFile,
  onAttachmentError,
  onSubmitPrompt,
  onRetryChat,
  onRetryWithGroq,
  onRetryWithOpenRouter,
  onSaveResearchToMemory,
  onSaveResearchToTask,
  onStopStreaming,
  onApproveAction,
  onRejectAction,
  onStartDictation,
  onStartAudioCapture,
  onCancelPendingVoiceSend,
  onStopVoiceSession,
  onStopListening,
  onStopListeningAndSend,
  onSpeakMessage,
  onPreviewVoice,
  onStopSpeaking,
  onToggleVoiceSettings,
  onToggleTheme,
  onToggleTaskStatus,
  onNavigateTab,
  onDismissWarning,
  onDismissError,
  pendingReminderDraft = null,
  onConfirmReminderDraft,
  onCancelReminderDraft,
  todaySnapshot,
  nudgeSettings,
  activeNudge = null,
  onSnoozeReminder,
  onAcknowledgeReminder,
  onUpdateNudgeSettings,
  onDismissNudge,
  onTurnOffNudgeKind,
  onOpenWeeklySummary,
  onQuickCapture,
  onUpdateMemoryContent,
  onDeleteMemoryItem,
  onConfirmMemorySuggestion,
  authFetch,
}: CommandViewProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pdfTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevMessageCountRef = useRef<number>(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [resolvingActionId, setResolvingActionId] = useState<string | null>(null);
  const [expandedWhyIds, setExpandedWhyIds] = useState<Record<string, boolean>>({});
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editingMemoryText, setEditingMemoryText] = useState('');
  const [deletedMemoryIds, setDeletedMemoryIds] = useState<Record<string, boolean>>({});
  const [resolvedSuggestions, setResolvedSuggestions] = useState<Record<string, 'saved' | 'skipped'>>({});
  const [sessionModeFilter, setSessionModeFilter] = useState<'all' | ChatMode>('all');
  const [pdfStatusId, setPdfStatusId] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState<number>(CHAT_WINDOW_SIZE);

  useEffect(() => {
    setVisibleLimit(CHAT_WINDOW_SIZE);
  }, [activeSession.id, privateMode]);

  useEffect(() => {
    setSessionModeFilter('all');
  }, [selectedAgentId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (pdfTimerRef.current) clearTimeout(pdfTimerRef.current);
    };
  }, []);

  const visibleMessages = privateMode ? privateMessages : activeSession.messages;
  const hiddenMessageCount = Math.max(0, visibleMessages.length - visibleLimit);
  const renderedMessages = useMemo(
    () =>
      hiddenMessageCount > 0
        ? visibleMessages.slice(hiddenMessageCount)
        : visibleMessages,
    [visibleMessages, hiddenMessageCount]
  );

  const agentSessions = useMemo(
    () => filterSessionsForAgent(sessions, selectedAgentId),
    [sessions, selectedAgentId]
  );

  const filteredSessions = useMemo(() => {
    if (sessionModeFilter === 'all') return agentSessions;
    return agentSessions.filter((s) => (s.chatMode ?? 'general') === sessionModeFilter);
  }, [agentSessions, sessionModeFilter]);

  useEffect(() => {
    const countChanged = visibleMessages.length !== prevMessageCountRef.current;
    prevMessageCountRef.current = visibleMessages.length;
    bottomRef.current?.scrollIntoView({
      behavior: countChanged ? 'smooth' : 'auto',
      block: 'end',
    });
  }, [visibleMessages.length, isSending, streamingState?.text]);

  const pinnedMemories = useMemo(
    () => memories.filter((m) => m.pinned).slice(0, 4),
    [memories]
  );
  const openTasks = useMemo(
    () => tasks.filter((t) => t.status !== 'completed').slice(0, 5),
    [tasks]
  );
  const enabledAgents = useMemo(
    () => agents.filter((a) => a.enabled),
    [agents]
  );

  const actionById = useMemo(() => {
    const map = new Map<string, PendingAction>();
    for (const act of pendingActions) {
      map.set(act.id, act);
    }
    return map;
  }, [pendingActions]);

  const unattachedPending = useMemo(() => {
    const referenced = new Set<string>();
    for (const msg of activeSession.messages) {
      for (const id of msg.pendingActionIds ?? []) {
        referenced.add(id);
      }
    }
    return pendingActions.filter(
      (act) => act.status === 'pending' && !referenced.has(act.id)
    );
  }, [activeSession.messages, pendingActions]);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1500);
    } catch {
      // Ignore clipboard failures in restricted frames
    }
  };

  const handleActionDecision = async (id: string, decision: 'approve' | 'reject') => {
    setResolvingActionId(id);
    if (decision === 'approve') {
      await onApproveAction(id);
    } else {
      await onRejectAction(id);
    }
    setResolvingActionId(null);
  };

  const renderApprovalCard = (act: PendingAction) => (
    <div
      key={act.id}
      className="mt-3 p-3.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs space-y-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
          <ShieldCheck className="w-4 h-4 text-amber-500 shrink-0" aria-hidden="true" />
          <span>Permission Required: {act.title}</span>
        </span>
        <span className="font-mono capitalize text-slate-600 dark:text-slate-300">
          Status: {act.status}
        </span>
      </div>
      <div className="font-mono text-slate-600 dark:text-slate-300">
        Target: {act.target}
      </div>
      <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
        {act.summary}
      </p>
      {act.status === 'pending' && (
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            disabled={resolvingActionId === act.id}
            onClick={() => void handleActionDecision(act.id, 'approve')}
            className="min-h-[36px] px-3.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium inline-flex items-center gap-1.5"
          >
            <Check className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Approve</span>
          </button>
          <button
            type="button"
            disabled={resolvingActionId === act.id}
            onClick={() => void handleActionDecision(act.id, 'reject')}
            className="min-h-[36px] px-3.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0E131D] text-slate-700 dark:text-slate-200 hover:text-red-600 font-medium inline-flex items-center gap-1.5"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Reject</span>
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col xl:flex-row">
      {/* Main Command Workspace */}
      <section
        aria-label="Command stream"
        className="flex-1 min-w-0 min-h-0 flex flex-col"
      >
        <VoiceOrbBar
          status={voiceStatus}
          listeningElapsedSec={listeningElapsedSec}
          isSending={isSending}
          voiceError={voiceError}
          micPermission={micPermission}
          ttsFallbackActive={ttsFallbackActive}
          audioLevel={audioLevel}
          voiceSettings={voiceSettings}
          isDark={isDark}
          onToggleTheme={onToggleTheme}
          onUpdateVoiceSettings={onToggleVoiceSettings}
          onPreviewVoice={onPreviewVoice}
          onStopSpeaking={onStopSpeaking}
          onStopVoiceSession={onStopVoiceSession}
        />

        {/* Thread & Agent Routing Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 md:px-4 py-2 border-b border-slate-200 dark:border-slate-800/80 bg-white dark:bg-[#0B0F17]">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <label htmlFor="session-select" className="sr-only">
              Active Conversation Thread
            </label>
            <select
              id="session-select"
              value={activeSession.id}
              onChange={(e) => onSelectSession(e.target.value)}
              className="min-h-[38px] max-w-[140px] sm:max-w-[190px] px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#121822] text-xs font-medium text-slate-800 dark:text-slate-200 truncate focus-visible:outline-2 focus-visible:outline-blue-500"
            >
              {(filteredSessions.some((s) => s.id === activeSession.id)
                ? filteredSessions
                : [activeSession, ...filteredSessions]
              ).map((s) => {
                const modeTag =
                  s.chatMode === 'coding'
                    ? '[Code] '
                    : s.chatMode === 'research'
                      ? '[Research] '
                      : '';
                return (
                  <option key={s.id} value={s.id}>
                    {modeTag}
                    {s.title}
                  </option>
                );
              })}
            </select>

            <div
              role="group"
              aria-label="Filter chats by mode"
              className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-100 dark:bg-[#121822] border border-slate-200 dark:border-slate-800"
            >
              {(['all', 'general', 'coding', 'research'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={sessionModeFilter === mode}
                  onClick={() => setSessionModeFilter(mode)}
                  className={`min-h-[30px] px-2 rounded-md text-[11px] font-medium capitalize transition-colors whitespace-nowrap ${
                    sessionModeFilter === mode
                      ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>

            {onNewSessionMode && (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onNewSessionMode('coding')}
                  className="min-h-[34px] px-2 rounded-lg border border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:border-blue-500/50 hover:text-blue-600 dark:hover:text-blue-400 whitespace-nowrap"
                >
                  + Coding
                </button>
                <button
                  type="button"
                  onClick={() => onNewSessionMode('research')}
                  className="min-h-[34px] px-2 rounded-lg border border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:border-blue-500/50 hover:text-blue-600 dark:hover:text-blue-400 whitespace-nowrap"
                >
                  + Research
                </button>
                <button
                  type="button"
                  onClick={() => onNewSessionMode('general')}
                  className="min-h-[34px] px-2 rounded-lg border border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:border-blue-500/50 hover:text-blue-600 dark:hover:text-blue-400 whitespace-nowrap"
                >
                  + General
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => onConsolidateSession(activeSession.id)}
              disabled={privateMode || isConsolidating || activeSession.messages.length < 2}
              title={
                privateMode
                  ? 'Disabled in Private Mode'
                  : 'Distill thread insights into Memory Vault'
              }
              aria-label="Distill thread insights into Memory Vault"
              className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400 disabled:opacity-40 inline-flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
            >
              <BookmarkPlus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden md:inline">
                {isConsolidating ? 'Saving...' : 'Save Context'}
              </span>
            </button>

            {sessions.length > 1 && (
              <button
                type="button"
                onClick={() => onDeleteSession(activeSession.id)}
                aria-label={`Delete thread ${activeSession.title}`}
                className="min-h-[38px] min-w-[38px] rounded-lg border border-slate-200 dark:border-slate-800 text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 inline-flex items-center justify-center transition-colors"
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 max-w-full">
            <div
              data-testid="research-mode-toggle"
              role="group"
              aria-label="Web research search mode"
              className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#121822] border border-slate-200 dark:border-slate-800 shrink-0"
            >
              <span className="inline-flex items-center gap-1 px-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <Search className="w-3 h-3" aria-hidden="true" />
                <span className="hidden sm:inline">Research:</span>
              </span>
              <button
                type="button"
                aria-pressed={researchMode === 'quick'}
                onClick={() => onChangeResearchMode('quick')}
                title="Quick mode: fast single search"
                className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  researchMode === 'quick'
                    ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Quick
              </button>
              <button
                type="button"
                aria-pressed={researchMode === 'deep'}
                onClick={() => onChangeResearchMode('deep')}
                title="Deep mode: breaks questions into 2 to 4 searches and compares sources"
                className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                  researchMode === 'deep'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Deep
              </button>
            </div>

            <div
              className="flex flex-wrap sm:flex-nowrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#121822] border border-slate-200 dark:border-slate-800 overflow-x-auto max-w-full"
              role="group"
              aria-label="Modular agent selector"
            >
              <button
                type="button"
                onClick={() => onSelectAgent('auto')}
                className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  selectedAgentId === 'auto'
                    ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Auto-Router
              </button>
              {enabledAgents.map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => onSelectAgent(agent.id)}
                  className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    selectedAgentId === agent.id
                      ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {agent.name}
                </button>
              ))}
            </div>
          </div>

          {selectedAgentId === 'exam_prep' && (
            <div
              data-testid="exam-prep-mode-bar"
              className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-200/70 dark:border-slate-800/70"
            >
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-1">
                BA / AHDP Modes:
              </span>
              {EXAM_PREP_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  title={m.label}
                  onClick={() => {
                    composerRef.current?.setText(m.starter);
                    composerRef.current?.focus();
                  }}
                  className="min-h-[30px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#121822] hover:border-blue-500/60 text-[11px] font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap"
                >
                  {m.shortLabel}
                </button>
              ))}
              <button
                type="button"
                onClick={() => onNavigateTab('library')}
                className="min-h-[30px] px-2.5 py-1 rounded-lg border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-[11px] font-medium text-blue-700 dark:text-blue-300 whitespace-nowrap ml-auto"
              >
                Upload Material
              </button>
              <button
                type="button"
                onClick={() => onNavigateTab('study')}
                className="min-h-[30px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] hover:border-blue-500/60 text-[11px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap"
              >
                Open Study
              </button>
            </div>
          )}
        </div>

        {/* Scrollable Conversation Stream */}
        <div
          data-testid="message-stream"
          className="flex-1 min-h-0 overflow-y-auto px-4 md:px-6 py-5 space-y-6"
        >
          <div className="max-w-3xl mx-auto space-y-6">
            <TodayPanel
              snapshot={todaySnapshot}
              nudgeSettings={nudgeSettings}
              activeNudge={activeNudge}
              privateMode={privateMode}
              onToggleTaskStatus={onToggleTaskStatus}
              onSnoozeReminder={onSnoozeReminder}
              onAcknowledgeReminder={onAcknowledgeReminder}
              onUpdateNudgeSettings={onUpdateNudgeSettings}
              onDismissNudge={onDismissNudge}
              onTurnOffNudgeKind={onTurnOffNudgeKind}
              onOpenWeeklySummary={onOpenWeeklySummary}
              onNavigateTasks={() => onNavigateTab('tasks')}
            />

            {onQuickCapture && (
              <QuickCaptureBar
                privateMode={privateMode}
                onSaveCapture={onQuickCapture}
              />
            )}

            {privateMode && (
              <div
                data-testid="private-mode-banner"
                className="px-3.5 py-2.5 rounded-xl border border-purple-500/40 bg-purple-500/10 text-xs text-purple-800 dark:text-purple-200 flex flex-wrap items-center justify-between gap-2"
              >
                <span>
                  <strong>Private Mode ON</strong> — Nothing from this chat or voice input will be saved to memory, tasks, notes, or history.
                </span>
                {privateMessages.length > 0 && onClearPrivateMessages && (
                  <button
                    type="button"
                    onClick={onClearPrivateMessages}
                    className="font-medium underline shrink-0"
                  >
                    Clear Private Chat
                  </button>
                )}
              </div>
            )}

            {consolidateNotice && (
              <div className="px-3.5 py-2.5 rounded-xl border border-blue-500/30 bg-blue-500/10 text-xs text-blue-700 dark:text-blue-300">
                {consolidateNotice}
              </div>
            )}

            {!privateMode && unattachedPending.length > 0 && (
              <div className="space-y-2">
                {unattachedPending.map(renderApprovalCard)}
              </div>
            )}

            {hiddenMessageCount > 0 && (
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((prev) => prev + CHAT_WINDOW_SIZE)}
                  className="px-3.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                >
                  Load earlier messages ({hiddenMessageCount} older)
                </button>
              </div>
            )}

            {renderedMessages.map((msg) => {
              const linkedActions = (msg.pendingActionIds ?? [])
                .map((id) => actionById.get(id))
                .filter((a): a is PendingAction => Boolean(a));

              return (
                <article
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 mb-1.5 px-1">
                    <span className="font-medium text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {msg.role === 'user' ? 'You' : msg.agentName}
                    </span>
                    {msg.role === 'assistant' && (
                      <>
                        <span
                          data-testid="message-agent-label"
                          className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700/80 text-[11px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap"
                        >
                          {msg.routingCategory ??
                            routingCategoryFromAgentId(msg.agentId, msg.routingReason)}
                        </span>
                        {(() => {
                          const providerLabel = formatProviderBadgeLabel(
                            msg.provider,
                            msg.modelUsed
                          );
                          return (
                            <>
                              <span
                                data-testid="message-provider-label"
                                title={
                                  msg.modelUsed
                                    ? `Answered by ${providerLabel} (${msg.modelUsed})`
                                    : `Answered by ${providerLabel}`
                                }
                                className={`px-1.5 py-0.5 rounded border text-[11px] font-medium whitespace-nowrap ${
                                  providerLabel === 'Groq'
                                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                    : providerLabel === 'OpenRouter'
                                      ? 'border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                                      : providerLabel === 'Local'
                                        ? 'border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                        : 'border-blue-500/35 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                                }`}
                              >
                                {providerLabel}
                              </span>
                              {msg.modelUsed && (
                                <span
                                  data-testid="message-model-label"
                                  title={`Model: ${msg.modelUsed}`}
                                  className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-800/70 font-mono text-[11px] text-slate-600 dark:text-slate-300 truncate max-w-[220px] sm:max-w-[340px]"
                                >
                                  {msg.modelUsed}
                                </span>
                              )}
                            </>
                          );
                        })()}
                      </>
                    )}
                    {msg.routingReason && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{msg.routingReason}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums whitespace-nowrap">
                      {formatTime(msg.createdAt)}
                    </span>
                  </div>

                  <div
                    className={`min-w-0 max-w-[92%] md:max-w-[85%] rounded-2xl px-4 py-3.5 text-[15px] leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-blue-600 text-white'
                        : 'bg-white dark:bg-[#121822] border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100'
                    }`}
                  >
                    {msg.attachmentName && (
                      <div className="mb-2 text-xs font-mono opacity-85 flex flex-wrap items-center gap-2">
                        <span>Attached file: {msg.attachmentName}</span>
                        {msg.uploadedFileRef?.expiresAt && (
                          <span
                            className={
                              isUploadedFileExpired(msg.uploadedFileRef.expiresAt)
                                ? 'px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 dark:text-amber-300 font-sans font-medium'
                                : 'opacity-75'
                            }
                          >
                            {isUploadedFileExpired(msg.uploadedFileRef.expiresAt)
                              ? '· Expired after 48h — re-upload to continue'
                              : `· ${formatRemainingFileLifetime(msg.uploadedFileRef.expiresAt)}`}
                          </span>
                        )}
                      </div>
                    )}

                    <MessageContent
                      content={msg.content}
                      isUser={msg.role === 'user'}
                    />

                    {(msg.planSteps?.length || msg.subtasks?.length) ? (
                      <details className="mt-3 pt-2.5 border-t border-slate-200 dark:border-slate-800 text-xs">
                        <summary className="cursor-pointer font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200">
                          Orchestrator Plan ({(msg.planSteps ?? msg.subtasks ?? []).length} steps)
                        </summary>
                        <ol className="mt-2 list-decimal list-inside space-y-1 text-slate-600 dark:text-slate-300">
                          {msg.planSteps && msg.planSteps.length > 0
                            ? msg.planSteps.map((stepObj, i) => (
                                <li key={`${stepObj.step}-${i}`}>
                                  <span>{stepObj.step}</span>{' '}
                                  <span className="font-mono text-[11px] text-blue-600 dark:text-blue-400">
                                    [{stepObj.agentId}]
                                  </span>
                                </li>
                              ))
                            : msg.subtasks?.map((step, i) => (
                                <li key={`${step}-${i}`}>{step}</li>
                              ))}
                        </ol>
                      </details>
                    ) : null}

                    {msg.toolsUsed && msg.toolsUsed.length > 0 && (
                      <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                        <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                          Executed Actions
                        </div>
                        {msg.toolsUsed.map((tool, i) => {
                          const statusLabel = (tool.status ?? (tool.verified === false ? 'failed' : 'verified')).toUpperCase();
                          return (
                            <div
                              key={`${tool.name}-${i}`}
                              className="text-xs font-mono text-slate-700 dark:text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-0.5"
                            >
                              <span
                                className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold tracking-wide ${verificationBadgeClasses(tool.status)}`}
                              >
                                {statusLabel}
                              </span>
                              <span>{tool.summary}</span>
                              {tool.agentId && tool.agentId !== msg.agentId && (
                                <span className="text-[11px] text-blue-600 dark:text-blue-400">
                                  ({tool.agentId})
                                </span>
                              )}
                              {tool.detail && (
                                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                  · {tool.detail}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {linkedActions.map(renderApprovalCard)}

                    {((msg.searchQueries && msg.searchQueries.length > 0) ||
                      (msg.sources && msg.sources.length > 0)) && (
                      <div
                        data-testid="research-sources-box"
                        className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                          <span>
                            {msg.researchMode === 'deep'
                              ? 'Deep Research Sources'
                              : 'Verified Web Sources'}
                          </span>
                          {msg.searchQueries && msg.searchQueries.length > 0 && (
                            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {msg.searchQueries.length}{' '}
                              {msg.searchQueries.length === 1 ? 'search' : 'searches'}
                            </span>
                          )}
                        </div>

                        {msg.searchQueries && msg.searchQueries.length > 0 && (
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 space-y-0.5">
                            {msg.searchQueries.map((q, idx) => (
                              <div key={`${q}-${idx}`} className="truncate">
                                • Search {idx + 1}: {q}
                              </div>
                            ))}
                          </div>
                        )}

                        {msg.sources && msg.sources.length > 0 && (
                          <ul className="space-y-1.5">
                            {msg.sources
                              .filter((s) => isSafeExternalUrl(s.uri))
                              .map((src) => (
                                <li key={src.uri} className="text-xs">
                                  <a
                                    href={src.uri}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-blue-600 dark:text-blue-400 hover:underline inline-flex items-start gap-1.5 max-w-full"
                                  >
                                    <ExternalLink
                                      className="w-3.5 h-3.5 mt-0.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                    <span className="min-w-0">
                                      <span className="block font-medium truncate">
                                        {src.title}
                                      </span>
                                      <span className="block font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                        {src.uri}
                                      </span>
                                    </span>
                                  </a>
                                </li>
                              ))}
                          </ul>
                        )}
                      </div>
                    )}

                    {msg.libraryCitations && msg.libraryCitations.length > 0 && (
                      <div
                        data-testid="library-citations-box"
                        className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                          <span>Personal Library Sources</span>
                          <button
                            type="button"
                            onClick={() => onNavigateTab('library')}
                            className="font-mono text-[11px] text-blue-600 dark:text-blue-400 hover:underline"
                          >
                            {msg.libraryCitations.length}{' '}
                            {msg.libraryCitations.length === 1 ? 'section' : 'sections'} · Open Library
                          </button>
                        </div>

                        <ul className="space-y-1.5">
                          {msg.libraryCitations.map((cit) => (
                            <li
                              key={`${cit.documentId}-${cit.chunkIndex}`}
                              className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0E131D] text-xs space-y-0.5"
                            >
                              <div className="font-medium text-slate-800 dark:text-slate-200">
                                File: {cit.documentTitle} · Section: {cit.sectionTitle}
                              </div>
                              <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2">
                                {cit.snippet}
                              </p>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {msg.savedMemoryEvents && msg.savedMemoryEvents.length > 0 && (
                      <div
                        data-testid="saved-memory-banner"
                        className="mt-3 pt-2.5 border-t border-slate-200 dark:border-slate-800 space-y-2"
                      >
                        {msg.savedMemoryEvents.map((ev) => {
                          const liveMem = memories.find((m) => m.id === ev.id);
                          const isRemoved = deletedMemoryIds[ev.id] || !liveMem;
                          const isEditing = editingMemoryId === ev.id;
                          return (
                            <div
                              key={`${ev.id}-${ev.action}`}
                              className="p-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/8 text-xs space-y-1.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                                  {isRemoved
                                    ? `Removed from memory: ${ev.title}`
                                    : ev.action === 'updated'
                                      ? `Updated memory: ${ev.title}`
                                      : `Saved to memory: ${ev.title}`}
                                </span>
                                {!isRemoved && !isEditing && (
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {onUpdateMemoryContent && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingMemoryId(ev.id);
                                          setEditingMemoryText(liveMem?.content ?? ev.content);
                                        }}
                                        className="min-h-[26px] px-2 rounded-md border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15 font-medium"
                                      >
                                        Edit
                                      </button>
                                    )}
                                    {onDeleteMemoryItem && (
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const ok = await onDeleteMemoryItem(ev.id);
                                          if (ok) {
                                            setDeletedMemoryIds((prev) => ({
                                              ...prev,
                                              [ev.id]: true,
                                            }));
                                          }
                                        }}
                                        className="min-h-[26px] px-2 rounded-md border border-red-500/35 text-red-700 dark:text-red-300 hover:bg-red-500/10 font-medium"
                                      >
                                        Delete
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                              {!isRemoved && !isEditing && (
                                <p className="text-slate-700 dark:text-slate-300">
                                  {liveMem?.content ?? ev.content}
                                </p>
                              )}
                              {!isRemoved && isEditing && onUpdateMemoryContent && (
                                <div className="flex flex-wrap items-center gap-2">
                                  <input
                                    type="text"
                                    value={editingMemoryText}
                                    onChange={(e) => setEditingMemoryText(e.target.value)}
                                    aria-label={`Edit memory ${ev.title}`}
                                    className="flex-1 min-w-[180px] min-h-[30px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100"
                                  />
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const trimmed = editingMemoryText.trim();
                                      if (!trimmed) return;
                                      const ok = await onUpdateMemoryContent(ev.id, trimmed);
                                      if (ok) setEditingMemoryId(null);
                                    }}
                                    className="min-h-[30px] px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                                  >
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingMemoryId(null)}
                                    className="min-h-[30px] px-2 rounded-lg border border-slate-300 dark:border-slate-700"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {msg.pendingMemorySuggestions &&
                      msg.pendingMemorySuggestions.length > 0 && (
                        <div
                          data-testid="memory-suggestion-banner"
                          className="mt-3 pt-2.5 border-t border-slate-200 dark:border-slate-800 space-y-2"
                        >
                          {msg.pendingMemorySuggestions.map((sug, idx) => {
                            const key = `${msg.id}-${idx}`;
                            const state = resolvedSuggestions[key];
                            if (state === 'skipped') return null;
                            return (
                              <div
                                key={key}
                                className="p-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs flex flex-wrap items-center justify-between gap-2"
                              >
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="font-semibold text-amber-800 dark:text-amber-200">
                                    {state === 'saved'
                                      ? `Saved to memory: ${sug.title}`
                                      : sug.reason === 'sensitive'
                                        ? `Save sensitive detail to memory? (${sug.title})`
                                        : `Save this to memory? (${sug.title})`}
                                  </div>
                                  <p className="text-slate-700 dark:text-slate-300 truncate">
                                    {sug.content}
                                  </p>
                                </div>
                                {!state && onConfirmMemorySuggestion && (
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const ok = await onConfirmMemorySuggestion(sug);
                                        if (ok) {
                                          setResolvedSuggestions((prev) => ({
                                            ...prev,
                                            [key]: 'saved',
                                          }));
                                        }
                                      }}
                                      className="min-h-[28px] px-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium"
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setResolvedSuggestions((prev) => ({
                                          ...prev,
                                          [key]: 'skipped',
                                        }))
                                      }
                                      className="min-h-[28px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700"
                                    >
                                      Skip
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                    {msg.role === 'assistant' && (
                      <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/70 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                          <span className="truncate">
                            {msg.recalledMemoryIds && msg.recalledMemoryIds.length > 0
                              ? `Context: ${msg.recalledMemoryIds.length} persistent memories`
                              : 'Context: Active session'}
                          </span>
                          {msg.delegatedAgents && msg.delegatedAgents.length > 0 && (
                            <span className="font-mono text-[11px] text-blue-600 dark:text-blue-400">
                              · Delegated: {msg.delegatedAgents.join(', ')}
                            </span>
                          )}
                          {msg.modelUsed && (
                            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              · Model: {msg.modelUsed}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1 shrink-0">
                          {(msg.agentId === 'research' ||
                            Boolean(msg.researchMode) ||
                            Boolean(msg.sources && msg.sources.length > 0)) && (
                            <>
                              <button
                                type="button"
                                disabled={privateMode}
                                onClick={() => onSaveResearchToMemory?.(msg)}
                                title={
                                  privateMode
                                    ? 'Disabled in Private Mode'
                                    : 'Save this research result to Memory Vault'
                                }
                                className="min-h-[32px] px-2.5 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                              >
                                <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Save to Memory</span>
                              </button>
                              <button
                                type="button"
                                disabled={privateMode}
                                onClick={() => onSaveResearchToTask?.(msg)}
                                title={
                                  privateMode
                                    ? 'Disabled in Private Mode'
                                    : 'Save this research result as a Task'
                                }
                                className="min-h-[32px] px-2.5 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                              >
                                <ListPlus className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Save as Task</span>
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            data-testid="why-trace-btn"
                            aria-expanded={Boolean(expandedWhyIds[msg.id])}
                            onClick={() =>
                              setExpandedWhyIds((prev) => ({
                                ...prev,
                                [msg.id]: !prev[msg.id],
                              }))
                            }
                            className={`min-h-[32px] px-2.5 py-1 rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                              expandedWhyIds[msg.id]
                                ? 'bg-blue-500/10 text-blue-700 dark:text-blue-300'
                                : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Why did you do that?</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleCopy(msg.id, msg.content)}
                            aria-label={`Copy response from ${msg.agentName}`}
                            className="min-h-[32px] px-2.5 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                          >
                            {copiedId === msg.id ? (
                              <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                            <span>{copiedId === msg.id ? 'Copied' : 'Copy'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => onSpeakMessage(msg.content, msg.agentId)}
                            aria-label={`Read aloud response from ${msg.agentName}`}
                            className="min-h-[32px] px-2.5 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                          >
                            <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Listen</span>
                          </button>

                          <button
                            type="button"
                            onClick={async () => {
                              setPdfStatusId(msg.id);
                              const { downloadHindiTextPdf } = await import(
                                '../utils/hindiPdfGenerator'
                              );
                              await downloadHindiTextPdf({
                                title: activeSession.title || `Jarvis-${msg.agentName}`,
                                content: msg.content,
                                subtitle: `${msg.agentName} · ${new Date(msg.createdAt).toLocaleString('en-IN')}`,
                              });
                              if (pdfTimerRef.current) clearTimeout(pdfTimerRef.current);
                              pdfTimerRef.current = setTimeout(() => {
                                setPdfStatusId((curr) => (curr === msg.id ? null : curr));
                              }, 1800);
                            }}
                            aria-label={`Download PDF of response from ${msg.agentName}`}
                            className="min-h-[32px] px-2.5 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                          >
                            <FileDown className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{pdfStatusId === msg.id ? 'Saved' : 'PDF'}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {msg.role === 'assistant' && expandedWhyIds[msg.id] && (
                      <div
                        data-testid="why-trace-panel"
                        className="mt-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] text-xs space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                          <span className="font-semibold text-slate-800 dark:text-slate-100">
                            Real Execution Trace ·{' '}
                            {msg.whyTrace?.routingCategory ??
                              msg.routingCategory ??
                              routingCategoryFromAgentId(msg.agentId, msg.routingReason)}
                          </span>
                          {msg.whyTrace ? (
                            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {msg.whyTrace.geminiCallCount}{' '}
                              {msg.whyTrace.geminiCallCount === 1
                                ? 'Gemini call'
                                : 'Gemini calls'}{' '}
                              · {msg.whyTrace.durationMs}ms
                            </span>
                          ) : (
                            <span className="font-mono text-slate-500 dark:text-slate-400">
                              Recorded trace metadata
                            </span>
                          )}
                        </div>

                        {msg.whyTrace ? (
                          <ol className="space-y-1.5 list-decimal list-inside">
                            {msg.whyTrace.steps.map((step, idx) => (
                              <li
                                key={`${step.stage}-${idx}`}
                                className="text-slate-700 dark:text-slate-200 leading-relaxed"
                              >
                                <span className="font-semibold">{step.title}:</span>{' '}
                                <span className="text-slate-600 dark:text-slate-300">
                                  {step.detail}
                                </span>
                              </li>
                            ))}
                          </ol>
                        ) : (
                          <ol className="space-y-1.5 list-decimal list-inside">
                            <li className="text-slate-700 dark:text-slate-200">
                              <span className="font-semibold">
                                Routed to {msg.agentName}:
                              </span>{' '}
                              <span className="text-slate-600 dark:text-slate-300">
                                {msg.routingReason || 'Direct session response.'}
                              </span>
                            </li>
                            <li className="text-slate-700 dark:text-slate-200">
                              <span className="font-semibold">Memory Lookup:</span>{' '}
                              <span className="text-slate-600 dark:text-slate-300">
                                {msg.recalledMemoryIds?.length
                                  ? `Recalled ${msg.recalledMemoryIds.length} persistent memories.`
                                  : 'No persistent memories matched or required.'}
                              </span>
                            </li>
                            <li className="text-slate-700 dark:text-slate-200">
                              <span className="font-semibold">Provider:</span>{' '}
                              <span className="text-slate-600 dark:text-slate-300">
                                {formatProviderBadgeLabel(msg.provider, msg.modelUsed)}
                              </span>
                            </li>
                            {msg.modelUsed && (
                              <li className="text-slate-700 dark:text-slate-200">
                                <span className="font-semibold">Model:</span>{' '}
                                <span className="text-slate-600 dark:text-slate-300">
                                  {msg.modelUsed}
                                </span>
                              </li>
                            )}
                          </ol>
                        )}
                      </div>
                    )}
                  </div>

                  {showFollowUps &&
                    msg.role === 'assistant' &&
                    !isSending &&
                    msg.id === visibleMessages[visibleMessages.length - 1]?.id &&
                    msg.followUps &&
                    msg.followUps.length > 0 && (
                      <div
                        data-testid="follow-up-suggestions"
                        className="mt-2 flex flex-wrap items-center gap-1.5 max-w-[92%] md:max-w-[85%]"
                      >
                        <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-0.5">
                          Follow up:
                        </span>
                        {msg.followUps.slice(0, 3).map((suggestion) => (
                          <button
                            key={suggestion}
                            type="button"
                            data-testid="follow-up-chip"
                            onClick={() => onSubmitPrompt(suggestion)}
                            className="min-h-[34px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#121822] hover:border-blue-500/60 hover:text-blue-600 dark:hover:text-blue-400 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors text-left"
                          >
                            {suggestion}
                          </button>
                        ))}
                      </div>
                    )}
                </article>
              );
            })}

            {visibleMessages.length <= 1 && !isSending && (
              <div className="pt-2">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2.5">
                  Quick Prompts
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {STARTER_PROMPTS.map((starter) => (
                    <button
                      key={starter}
                      type="button"
                      onClick={() => onSubmitPrompt(starter)}
                      className="min-h-[48px] text-left px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] hover:border-blue-500/60 dark:hover:border-blue-500/60 text-sm text-slate-700 dark:text-slate-200 transition-colors"
                    >
                      {starter}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {isSending && (
              <div aria-live="polite" className="flex flex-col items-start">
                <div className="flex items-center justify-between gap-3 w-full max-w-[85%] mb-1.5 px-1 text-xs text-slate-500 dark:text-slate-400">
                  <span className="flex flex-wrap items-center gap-1.5">
                    {streamingState ? (
                      <>
                        <span className="font-medium text-slate-700 dark:text-slate-300">
                          {streamingState.agentName}
                        </span>
                        {streamingState.routingCategory && (
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200">
                            {streamingState.routingCategory}
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-blue-500/10 border border-blue-500/30 text-[11px] font-medium text-blue-700 dark:text-blue-300">
                          {formatProviderBadgeLabel(
                            streamingState.provider,
                            streamingState.modelUsed
                          )}
                        </span>
                        {streamingState.modelUsed && (
                          <span className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 font-mono text-[11px] text-slate-600 dark:text-slate-300 truncate max-w-[200px] sm:max-w-[300px]">
                            {streamingState.modelUsed}
                          </span>
                        )}
                        <span>· {streamingState.routingReason}</span>
                      </>
                    ) : (
                      'Routing request and inspecting persistent memory...'
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={onStopStreaming}
                    aria-label="Stop response streaming"
                    className="text-red-600 dark:text-red-400 font-medium inline-flex items-center gap-1 hover:underline shrink-0"
                  >
                    <Square className="w-3 h-3" aria-hidden="true" />
                    <span>Stop</span>
                  </button>
                </div>

                <div className="w-full max-w-[92%] md:max-w-[85%] rounded-2xl px-4 py-3.5 bg-white dark:bg-[#121822] border border-blue-500/40 text-slate-800 dark:text-slate-100 space-y-3">
                  {(streamingState?.planSteps?.length || streamingState?.subtasks?.length) ? (
                    <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
                      <div className="font-medium">
                        Active Orchestrator Plan
                        {streamingState.modelUsed ? ` · ${streamingState.modelUsed}` : ''}
                      </div>
                      <ol className="list-decimal list-inside space-y-0.5">
                        {streamingState.planSteps && streamingState.planSteps.length > 0
                          ? streamingState.planSteps.map((s, i) => (
                              <li key={`${s.step}-${i}`}>
                                <span>{s.step}</span>{' '}
                                <span className="font-mono text-[11px] text-blue-600 dark:text-blue-400">
                                  [{s.agentId}]
                                </span>
                              </li>
                            ))
                          : streamingState.subtasks.map((step, i) => (
                              <li key={`${step}-${i}`}>{step}</li>
                            ))}
                      </ol>
                    </div>
                  ) : null}

                  {streamingState?.toolsUsed && streamingState.toolsUsed.length > 0 && (
                    <div className="text-xs font-mono text-blue-700 dark:text-blue-300 space-y-1">
                      {streamingState.toolsUsed.map((t, i) => (
                        <div key={`${t.name}-${i}`} className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${verificationBadgeClasses(t.status)}`}
                          >
                            {(t.status ?? 'verified').toUpperCase()}
                          </span>
                          <span>{t.summary}</span>
                          {t.agentId && (
                            <span className="text-[11px] opacity-80">[{t.agentId}]</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {streamingState?.text ? (
                    <MessageContent content={streamingState.text} isUser={false} />
                  ) : (
                    <div
                      data-testid="thinking-indicator"
                      className="flex items-center gap-2 text-sm font-medium text-blue-600 dark:text-blue-400"
                    >
                      <span
                        aria-hidden="true"
                        className="w-2 h-2 rounded-full bg-blue-500 animate-pulse"
                      />
                      <span>Thinking...</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </div>

        {/* Error, Warning, Pending Reminder Confirmation, Pending Send Cancel Window, & Live Dictation Banners */}
        {(chatError ||
          voiceError ||
          voiceWarning ||
          interimText ||
          pendingVoiceSend ||
          pendingReminderDraft ||
          voiceStatus === 'listening' ||
          voiceStatus === 'recording') && (
          <div className="px-4 md:px-6 pb-2">
            <div className="max-w-3xl mx-auto space-y-2">
              {pendingReminderDraft && (
                <div
                  data-testid="pending-reminder-confirmation"
                  role="status"
                  className="px-4 py-3 rounded-xl border border-blue-500/45 bg-blue-500/10 text-xs text-slate-900 dark:text-slate-100 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold text-blue-700 dark:text-blue-300">
                      {pendingReminderDraft.confirmationText}
                    </div>
                    <div className="text-slate-600 dark:text-slate-300 truncate">
                      Title: <span className="font-medium">{pendingReminderDraft.title}</span>
                      {pendingReminderDraft.repeat !== 'none' &&
                        ` · Repeat: ${pendingReminderDraft.repeat}`}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onConfirmReminderDraft?.()}
                      className="min-h-[34px] px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold"
                    >
                      Confirm & Save
                    </button>
                    <button
                      type="button"
                      onClick={() => onCancelReminderDraft?.()}
                      className="min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {(voiceStatus === 'listening' ||
                voiceStatus === 'recording' ||
                interimText) && (
                <div
                  data-testid="live-transcript"
                  aria-live="polite"
                  className="px-3.5 py-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs text-amber-900 dark:text-amber-100 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0"
                    />
                    <span className="font-semibold shrink-0 tabular-nums">
                      Listening · {formatElapsedListeningTime(listeningElapsedSec)}
                    </span>
                    <span className="truncate">
                      {interimText
                        ? `Heard: ${interimText}`
                        : voiceStatus === 'recording'
                          ? 'Recording audio clip...'
                          : 'Speak now (Hindi or English)...'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onStopListeningAndSend && (
                      <button
                        type="button"
                        onClick={onStopListeningAndSend}
                        disabled={voiceStatus === 'listening' && !interimText.trim()}
                        aria-label="Stop listening and send"
                        className="min-h-[30px] px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-medium inline-flex items-center gap-1 shrink-0"
                      >
                        <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                        <span>Stop &amp; Send</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onStopVoiceSession}
                      aria-label="Cancel listening"
                      className="min-h-[30px] px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium inline-flex items-center gap-1 shrink-0"
                    >
                      <span>Cancel</span>
                    </button>
                  </div>
                </div>
              )}

              {pendingVoiceSend && (
                <div
                  data-testid="voice-sending-banner"
                  role="status"
                  aria-live="assertive"
                  className="px-3.5 py-2.5 rounded-xl border border-indigo-500/40 bg-indigo-500/10 text-xs text-indigo-900 dark:text-indigo-100 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="w-2 h-2 rounded-full bg-indigo-500 animate-pulse shrink-0"
                    />
                    <span className="font-semibold shrink-0">Sending...</span>
                    <span className="truncate">“{pendingVoiceSend}”</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={onCancelPendingVoiceSend}
                      aria-label="Cancel voice send"
                      className="min-h-[32px] px-3 py-1 rounded-lg bg-white dark:bg-[#121822] border border-indigo-400/50 hover:border-red-500 text-indigo-800 dark:text-indigo-200 hover:text-red-600 dark:hover:text-red-400 font-semibold transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={onStopVoiceSession}
                      aria-label="Stop voice"
                      className="min-h-[32px] px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium"
                    >
                      Stop
                    </button>
                  </div>
                </div>
              )}

              {voiceWarning && (
                <div
                  data-testid="voice-warning-banner"
                  role="status"
                  className="px-3.5 py-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-3"
                >
                  <span>{voiceWarning}</span>
                  <button
                    type="button"
                    onClick={onDismissWarning}
                    className="font-medium underline shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {(chatError || voiceError) && (
                <div
                  role="alert"
                  className="px-3.5 py-2.5 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-3"
                >
                  <span className="min-w-0 flex-1">{chatError || voiceError}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    {chatError && canUseGroqFallback && onRetryWithGroq && (
                      <button
                        type="button"
                        data-testid="chat-groq-fallback-button"
                        onClick={onRetryWithGroq}
                        disabled={isSending}
                        title={
                          groqFallbackConfigured
                            ? 'Ask Groq using only the current chat text (no saved memories, files, or live search)'
                            : 'Groq fallback needs GROQ_API_KEY configured on the server'
                        }
                        className="min-h-[32px] px-3 py-1 rounded-md border border-emerald-600/40 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold inline-flex items-center gap-1.5 transition-colors"
                      >
                        <span>
                          {privateMode ? 'Try with Groq (text only)' : 'Try with Groq'}
                        </span>
                      </button>
                    )}
                    {chatError &&
                      !privateMode &&
                      canUseOpenRouterFallback &&
                      onRetryWithOpenRouter && (
                        <button
                          type="button"
                          data-testid="chat-openrouter-fallback-button"
                          onClick={onRetryWithOpenRouter}
                          disabled={isSending}
                          title={
                            openRouterFallbackConfigured
                              ? `Ask OpenRouter (${openRouterModel || ':free model'}) using only the current chat text (no saved memories, files, or Private Mode)`
                              : 'OpenRouter fallback needs OPENROUTER_API_KEY configured on the server'
                          }
                          className="min-h-[32px] px-3 py-1 rounded-md border border-violet-600/40 bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white font-semibold inline-flex items-center gap-1.5 transition-colors"
                        >
                          <span>Try with OpenRouter</span>
                        </button>
                      )}
                    {chatError && canRetryChat && onRetryChat && (
                      <button
                        type="button"
                        data-testid="chat-retry-button"
                        onClick={onRetryChat}
                        disabled={isSending}
                        className="min-h-[32px] px-3 py-1 rounded-md bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-semibold inline-flex items-center gap-1.5 transition-colors"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={onDismissError}
                      className="min-h-[32px] px-2 font-medium underline shrink-0"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Bottom Docked Command Composer (Isolated state so typing never re-renders message feed/App) */}
        <ChatComposer
          ref={composerRef}
          initialDraft={initialComposerDraft}
          onConsumeInitialDraft={onConsumeInitialComposerDraft}
          fileAttachment={fileAttachment}
          isSending={isSending}
          voiceStatus={voiceStatus}
          authFetch={authFetch}
          onAttachFile={onAttachFile}
          onAttachmentError={onAttachmentError}
          onInputClearedByUser={onComposerInputCleared}
          onSubmitPrompt={() => onSubmitPrompt()}
          onStartDictation={onStartDictation}
          onStartAudioCapture={onStartAudioCapture}
          onStopSpeaking={onStopSpeaking}
          onStopListening={onStopListening}
          onStopVoiceSession={onStopVoiceSession}
        />
      </section>

      {/* Right Contextual Memory & Tasks Rail (Desktop & Galaxy Tab S9 Landscape) */}
      <aside
        aria-label="Live memory and tasks summary"
        className="hidden xl:flex xl:w-80 2xl:w-96 shrink-0 border-l border-slate-200 dark:border-slate-800/90 bg-slate-50/70 dark:bg-[#0D121B] flex-col overflow-y-auto p-5 space-y-6"
      >
        <div>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Pinned Core Memory
            </h2>
            <button
              type="button"
              onClick={() => onNavigateTab('memory')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              Open Vault
            </button>
          </div>
          {pinnedMemories.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Pin important memories to keep them active across all agents.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-[#121822]">
              {pinnedMemories.map((mem) => (
                <div key={mem.id} className="p-3.5 space-y-1">
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {mem.title}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2 leading-relaxed">
                    {mem.content}
                  </p>
                  <div className="text-[11px] text-slate-500 dark:text-slate-500 font-mono tabular-nums">
                    {mem.tier} · {mem.category} · {mem.accessCount}{' '}
                    {mem.accessCount === 1 ? 'recall' : 'recalls'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Open Tasks
            </h2>
            <button
              type="button"
              onClick={() => onNavigateTab('tasks')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              Manage All
            </button>
          </div>
          {openTasks.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No pending tasks. Ask the Task Planner agent to create one.
            </p>
          ) : (
            <div className="space-y-2">
              {openTasks.map((task) => (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => onToggleTaskStatus(task)}
                  className="w-full min-h-[44px] text-left p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] hover:border-blue-500/50 flex items-start gap-2.5 transition-colors"
                >
                  <span
                    aria-hidden="true"
                    className="mt-0.5 w-4 h-4 rounded border border-slate-300 dark:border-slate-600 flex items-center justify-center shrink-0"
                  >
                    {task.status === 'completed' && (
                      <Check className="w-3 h-3 text-blue-500" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium text-slate-800 dark:text-slate-200 leading-snug">
                      {task.title}
                    </span>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {task.priority} priority · {task.dueLabel}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Active Agents
            </h2>
            <button
              type="button"
              onClick={() => onNavigateTab('agents')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              Configure
            </button>
          </div>
          <div className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
            {enabledAgents.length} of {agents.length} modular agents enabled
          </div>
        </div>
      </aside>
    </div>
  );
}
