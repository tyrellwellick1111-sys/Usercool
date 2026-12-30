import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuthGate } from './components/AuthGate';
import { BackupReminderBanner } from './components/BackupReminderBanner';
import type { ChatComposerHandle } from './components/ChatComposer';
import { CommandView, type StreamingProgress } from './components/CommandView';
import type {
  AddLibraryDocResponse,
  LibrarySearchMatch,
  LibraryStatsSummary,
} from './components/LibraryView';
import { MobileNavBar } from './components/MobileNavBar';
import { OfflineBanner } from './components/OfflineBanner';
import type { QuickCaptureResult } from './components/QuickCaptureBar';
import { ReminderAlertBanner } from './components/ReminderAlertBanner';
import type { ActiveRoutineExecution } from './components/RoutinesView';
import type { GenerateStudyPackApiResponse } from './components/StudyView';
import { TopBar, type WorkspaceTab } from './components/TopBar';
import { useCloudSync } from './hooks/useCloudSync';
import { useVoiceEngine, type VoiceStatus } from './hooks/useVoiceEngine';
import { extractFallbackModelFromToolDetail } from './shared/providerUtils';

const AgentsView = lazy(() =>
  import('./components/AgentsView').then((m) => ({ default: m.AgentsView }))
);
const FocusView = lazy(() =>
  import('./components/FocusView').then((m) => ({ default: m.FocusView }))
);
const HealthView = lazy(() =>
  import('./components/HealthView').then((m) => ({ default: m.HealthView }))
);
const LibraryView = lazy(() =>
  import('./components/LibraryView').then((m) => ({ default: m.LibraryView }))
);
const MemoryView = lazy(() =>
  import('./components/MemoryView').then((m) => ({ default: m.MemoryView }))
);
const RoutinesView = lazy(() =>
  import('./components/RoutinesView').then((m) => ({ default: m.RoutinesView }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const StudyView = lazy(() =>
  import('./components/StudyView').then((m) => ({ default: m.StudyView }))
);
const TasksView = lazy(() =>
  import('./components/TasksView').then((m) => ({ default: m.TasksView }))
);
const WeeklySummaryModal = lazy(() =>
  import('./components/WeeklySummaryModal').then((m) => ({
    default: m.WeeklySummaryModal,
  }))
);
import {
  advanceFocusTick,
  buildPhaseStartSpeechText,
  createInitialFocusState,
  pauseFocusTimer,
  resetFocusTimer,
  skipFocusPhase,
  startFocusTimer,
  updateFocusConfig,
} from './shared/focusUtils';
import {
  findDueScheduledRoutines,
  getIstDateKey,
  matchRoutineByVoiceCommand,
  routineRequiresWriteConfirmation,
} from './shared/automationUtils';
import {
  formatUserFriendlyError,
  getDefaultAttachmentPrompt,
  isQuotaErrorMessage,
  normalizeResearchMode,
} from './shared/jarvisLogic';
import { isReplyCurrent } from './shared/conversationUtils';
import {
  evaluateVoiceAttachmentCommand,
  isPdfExportCommand,
} from './shared/pdfAndFileVoiceUtils';
import { parseLocalAppCommand } from './shared/localAppCommands';
import {
  getDefaultChatModeForAgent,
  getDefaultSessionTitleForAgent,
} from './shared/followUpAndAgentChatUtils';
import {
  buildExpiredFileNotice,
  isUploadedFileExpired,
  stripHeavyAttachmentState,
} from './shared/uploadUtils';
import {
  buildTodaySnapshot,
  buildWeeklySummaryReport,
  evaluateDueNudge,
  NUDGE_CATALOG,
} from './shared/proactiveUtils';
import {
  BACKUP_REMINDER_SNOOZED_UNTIL_KEY,
  getBackupReminderSnoozeUntil,
  parseBackupTimestampMs,
  shouldShowWeeklyBackupReminder,
  type RestoreBackupResult,
} from './shared/backupUtils';
import {
  createReminderAlertLoopState,
  evaluateReminderAlertTick,
  formatIstDueLabel,
  formatReminderConfirmationText,
  getEffectiveReminderIso,
  isReminderMissed,
  prepareClientReminderConfirmation,
  type ReminderAlertLoopState,
} from './shared/reminderUtils';
import type { QuickCaptureSavePayload } from './shared/quickCaptureUtils';
import { shouldAutoSpeakReply } from './shared/voiceUtils';
import type {
  ActiveInAppNudge,
  AgentConfig,
  AgentId,
  AgentToolExecution,
  AutomationRoutine,
  AutomationRunLog,
  AutomationStepLog,
  AutomationTriggerType,
  ChatMessage,
  ExecutionPlanStep,
  FileAttachment,
  FocusConfig,
  FocusTimerState,
  GroundingSource,
  HealthStatusSnapshot,
  LibraryChunk,
  LibraryCitation,
  LibraryDocKind,
  LibraryDocument,
  MemoryCategory,
  MemoryItem,
  MemorySearchResult,
  MemoryTier,
  NudgeKind,
  NudgeSettings,
  ReminderRepeat,
  ResearchMode,
  RoutingCategory,
  SecuritySettings,
  SensitiveDataMatch,
  StudyPack,
  TaskItem,
  TaskKind,
  TaskPriority,
  TurnTimingMetrics,
  VoiceSettings,
  ChatMode,
  WorkspaceState,
} from './shared/types';
import {
  clearAllLocalAttachments,
  hydrateAttachmentForRequest,
  hydrateInlineContentFromUploadId,
  releaseLocalAttachment,
} from './utils/attachmentStore';
import { deleteRemoteGeminiFile } from './utils/chunkedUploader';
import {
  playReminderChime,
  showBrowserReminderNotification,
  startBackgroundSafeInterval,
} from './utils/reminderAlert';

export default function App() {
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const authTokenRef = useRef<string | null>(null);
  const [authState, setAuthState] = useState<{
    checked: boolean;
    authenticated: boolean;
    setupRequired: boolean;
    source: 'env' | 'claimed' | 'none';
    lockoutRetryAfterSec: number;
  }>({
    checked: false,
    authenticated: false,
    setupRequired: false,
    source: 'none',
    lockoutRetryAfterSec: 0,
  });

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('command');
  const [selectedAgentId, setSelectedAgentId] = useState<AgentId | 'auto'>('auto');
  const [researchMode, setResearchMode] = useState<ResearchMode>(() => {
    if (typeof window === 'undefined') return 'quick';
    return normalizeResearchMode(localStorage.getItem('jarvis-research-mode'));
  });
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const [pendingComposerDraft, setPendingComposerDraft] = useState<string | null>(null);
  const [fileAttachment, setFileAttachment] = useState<FileAttachment | null>(null);
  const fileAttachmentRef = useRef(fileAttachment);
  fileAttachmentRef.current = fileAttachment;
  const [isSending, setIsSending] = useState(false);
  const [streamingState, setStreamingState] = useState<StreamingProgress | null>(null);
  const [isConsolidating, setIsConsolidating] = useState(false);
  const [consolidateNotice, setConsolidateNotice] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [lastFailedChat, setLastFailedChat] = useState<{
    prompt: string;
    fileAttachment: FileAttachment | null;
    researchMode: ResearchMode;
    fromMic: boolean;
    isQuotaError: boolean;
    offerGroqFallback?: boolean;
    groqConfigured?: boolean;
    offerOpenRouterFallback?: boolean;
    openRouterConfigured?: boolean;
    openRouterModel?: string;
    fallbackReasonKind?: string;
  } | null>(null);
  const lastFailedChatRef = useRef(lastFailedChat);
  lastFailedChatRef.current = lastFailedChat;
  const [privateMode, setPrivateMode] = useState(false);
  const [privateMessages, setPrivateMessages] = useState<ChatMessage[]>([]);
  const [libraryDocuments, setLibraryDocuments] = useState<LibraryDocument[]>([]);
  const [libraryStats, setLibraryStats] = useState<LibraryStatsSummary>({
    documentCount: 0,
    chunkCount: 0,
    totalBytes: 0,
    embeddedChunkCount: 0,
  });
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [timingHistory, setTimingHistory] = useState<TurnTimingMetrics[]>([]);
  const [clientLastError, setClientLastError] = useState<{
    message: string;
    context: string;
    timestamp: string;
  } | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeChatRequestIdRef = useRef<number>(0);
  const activeSessionIdRef = useRef<string>('');
  const privateModeRef = useRef<boolean>(false);
  privateModeRef.current = privateMode;
  const localCmdDepsRef = useRef<{
    exportBackup?: () => Promise<{ ok: boolean; error?: string }>;
    updateSecurity?: (patch: Partial<SecuritySettings>) => Promise<void>;
    togglePrivate?: (enabled: boolean) => void;
  }>({});
  const lastInputSourceRef = useRef<'typed' | 'mic'>('typed');
  const voiceApiRef = useRef<ReturnType<typeof useVoiceEngine> | null>(null);
  const appBootMsRef = useRef<number>(Date.now());
  const firedReminderKeysRef = useRef<Set<string>>(new Set());
  const activeAlertLoopRef = useRef<ReminderAlertLoopState | null>(null);
  const activeAlertTaskRef = useRef<TaskItem | null>(null);
  const tasksRef = useRef<TaskItem[]>([]);
  const voiceStatusRef = useRef<VoiceStatus>('idle');
  const voiceNameRef = useRef<VoiceSettings['voiceName']>('Puck');
  const [activeReminderAlert, setActiveReminderAlert] = useState<TaskItem | null>(null);
  const [alertRepeatCount, setAlertRepeatCount] = useState(1);
  const [alertPausedForMic, setAlertPausedForMic] = useState(false);
  const [pendingReminderDraft, setPendingReminderDraft] = useState<{
    title: string;
    remindAt: string;
    dueLabel: string;
    durationMs: number;
    isRelativeDuration: boolean;
    repeat: ReminderRepeat;
    confirmationText: string;
    originalPrompt: string;
    fromMic: boolean;
  } | null>(null);
  const [planPreviewRoutine, setPlanPreviewRoutine] =
    useState<AutomationRoutine | null>(null);
  const [planPreviewTrigger, setPlanPreviewTrigger] =
    useState<AutomationTriggerType>('button');
  const [activeRoutineExecution, setActiveRoutineExecution] =
    useState<ActiveRoutineExecution | null>(null);
  const routineAbortRef = useRef<AbortController | null>(null);
  const routineSpeechRunIdRef = useRef<string | null>(null);
  const triggeredScheduleKeysRef = useRef<Set<string>>(new Set());
  const [todayNowMs, setTodayNowMs] = useState(() => Date.now());
  const [activeNudge, setActiveNudge] = useState<ActiveInAppNudge | null>(null);
  const [weeklySummaryOpen, setWeeklySummaryOpen] = useState(false);
  const nudgeSessionTrackRef = useRef<{
    dateIst: string;
    firedKinds: Set<NudgeKind>;
    count: number;
  }>({
    dateIst: getIstDateKey(new Date()),
    firedKinds: new Set(),
    count: 0,
  });
  const [focusState, setFocusState] = useState<FocusTimerState>(() => {
    if (typeof window === 'undefined') return createInitialFocusState();
    try {
      const saved = localStorage.getItem('jarvis-focus-config');
      const parsed = saved ? (JSON.parse(saved) as Partial<FocusConfig>) : null;
      return createInitialFocusState(parsed);
    } catch {
      return createInitialFocusState();
    }
  });
  const focusStateRef = useRef<FocusTimerState>(focusState);
  focusStateRef.current = focusState;
  const [focusAlertCaption, setFocusAlertCaption] = useState<string | null>(null);
  const [studyPack, setStudyPack] = useState<StudyPack | null>(null);
  const [backupReminderSnoozedUntilMs, setBackupReminderSnoozedUntilMs] =
    useState<number | null>(() => {
      if (typeof window === 'undefined') return null;
      try {
        return parseBackupTimestampMs(
          localStorage.getItem(BACKUP_REMINDER_SNOOZED_UNTIL_KEY)
        );
      } catch {
        return null;
      }
    });
  const [backupReminderNowMs, setBackupReminderNowMs] = useState(() =>
    Date.now()
  );

  useEffect(() => {
    const id = window.setInterval(() => {
      setBackupReminderNowMs(Date.now());
    }, 5 * 60 * 1000);
    return () => window.clearInterval(id);
  }, []);

  const recordClientError = useCallback((message: string, context: string) => {
    setClientLastError({
      message,
      context,
      timestamp: new Date().toISOString(),
    });
  }, []);

  const [isDark, setIsDark] = useState(() => {
    if (typeof document === 'undefined') return true;
    const saved = localStorage.getItem('jarvis-theme');
    return saved ? saved === 'dark' : true;
  });

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
      localStorage.setItem('jarvis-theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('jarvis-theme', 'light');
    }
  }, [isDark]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('jarvis-research-mode', researchMode);
    }
  }, [researchMode]);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const headers = new Headers();
      if (authTokenRef.current) {
        headers.set('Authorization', `Bearer ${authTokenRef.current}`);
      }
      const res = await fetch('/api/auth/status', { headers });
      if (!res.ok) {
        throw new Error('Failed to check workspace authentication status.');
      }
      const data = (await res.json()) as {
        authenticated: boolean;
        setupRequired: boolean;
        source: 'env' | 'claimed' | 'none';
        retryAfterSec?: number;
      };
      setAuthState({
        checked: true,
        authenticated: Boolean(data.authenticated && authTokenRef.current),
        setupRequired: Boolean(data.setupRequired),
        source: data.source ?? 'none',
        lockoutRetryAfterSec:
          typeof data.retryAfterSec === 'number' && data.retryAfterSec > 0
            ? Math.ceil(data.retryAfterSec)
            : 0,
      });
      return data;
    } catch (err) {
      const offlineMsg =
        typeof navigator !== 'undefined' && !navigator.onLine
          ? 'You are offline — app shell loaded. Reconnect to unlock and sync your workspace.'
          : formatUserFriendlyError(err, 'network');
      setLoadError(offlineMsg);
      return null;
    }
  }, []);

  const handleUnauthorized = useCallback(() => {
    authTokenRef.current = null;
    abortControllerRef.current?.abort();
    setWorkspace(null);
    setLibraryDocuments([]);
    setLibraryStats({
      documentCount: 0,
      chunkCount: 0,
      totalBytes: 0,
      embeddedChunkCount: 0,
    });
    setActiveTab('command');
    setAuthState((prev) => ({
      ...prev,
      checked: true,
      authenticated: false,
    }));
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const authFetch = useCallback(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      if (authTokenRef.current) {
        headers.set('Authorization', `Bearer ${authTokenRef.current}`);
      }
      const res = await fetch(input, { ...init, headers });
      if (res.status === 401) {
        handleUnauthorized();
      }
      return res;
    },
    [handleUnauthorized]
  );

  const fetchLibrary = useCallback(async () => {
    setLibraryLoading(true);
    try {
      const res = await authFetch('/api/library');
      if (!res.ok) return;
      const data = (await res.json()) as {
        documents?: LibraryDocument[];
        stats?: LibraryStatsSummary;
      };
      if (Array.isArray(data.documents)) {
        setLibraryDocuments(data.documents);
      }
      if (data.stats) {
        setLibraryStats(data.stats);
      }
    } catch {
      // Non-fatal if offline or transient
    } finally {
      setLibraryLoading(false);
    }
  }, [authFetch]);

  const fetchWorkspace = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await authFetch('/api/workspace');
      if (res.status === 401) {
        return;
      }
      if (!res.ok) {
        throw new Error('Failed to connect to Project Jarvis backend.');
      }
      const data = (await res.json()) as {
        workspace: WorkspaceState;
        geminiConfigured?: boolean;
      };
      setWorkspace(data.workspace);
      setGeminiConfigured(Boolean(data.geminiConfigured));
      const activeSess =
        data.workspace.sessions.find(
          (s) => s.id === data.workspace.activeSessionId
        ) ?? data.workspace.sessions[0];
      if (activeSess) {
        setSelectedAgentId(activeSess.activeAgentId);
      }
      void fetchLibrary();
    } catch (err) {
      const offlineMsg =
        typeof navigator !== 'undefined' && !navigator.onLine
          ? 'You are offline — app shell loaded. Reconnect to load your workspace.'
          : formatUserFriendlyError(err, 'network');
      setLoadError(offlineMsg);
    } finally {
      setLoading(false);
    }
  }, [authFetch, fetchLibrary]);

  useEffect(() => {
    let active = true;
    const init = async () => {
      setLoading(true);
      const status = await refreshAuthStatus();
      if (!active) return;
      if (status?.authenticated && authTokenRef.current) {
        await fetchWorkspace();
      } else {
        setLoading(false);
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, [fetchWorkspace, refreshAuthStatus]);

  const activeSession = useMemo(() => {
    if (!workspace) return null;
    return (
      workspace.sessions.find((s) => s.id === workspace.activeSessionId) ??
      workspace.sessions[0] ??
      null
    );
  }, [workspace]);

  const defaultVoiceSettings: VoiceSettings = workspace?.voiceSettings ?? {
    ttsEnabled: false,
    ttsEngine: 'browser',
    voiceName: 'Puck',
    voiceStyle: 'friendly',
    voiceStyleUserSelected: false,
    browserVoiceName: '',
    browserVoiceLang: '',
    browserVoiceURI: '',
    recognitionLang: 'bilingual',
    autoSendVoice: true,
    handsFreeMode: false,
    speechRate: 1.0,
    speechPitch: 1.0,
  };

  const stopStreaming = useCallback(() => {
    activeChatRequestIdRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setStreamingState(null);
    setIsSending(false);
  }, []);

  const submitCommand = useCallback(
    async (
      overridePrompt?: string,
      options?: {
        fromMic?: boolean;
        attachmentOverride?: FileAttachment | null;
        researchModeOverride?: ResearchMode;
        providerOverride?: 'gemini' | 'groq' | 'openrouter';
      }
    ) => {
      if (!workspace || !activeSession || isSending) return;
      const isExplicitGroq = options?.providerOverride === 'groq';
      const isExplicitOpenRouter = options?.providerOverride === 'openrouter';
      const isNonGeminiOverride = isExplicitGroq || isExplicitOpenRouter;
      if (isExplicitOpenRouter && privateMode) {
        setChatError('Private Mode is ON: nothing is sent to OpenRouter.');
        return;
      }
      const text = (overridePrompt ?? composerRef.current?.getText() ?? '').trim();
      const cameFromMicHint = Boolean(
        options?.fromMic || (!overridePrompt && lastInputSourceRef.current === 'mic')
      );
      const voiceFileDecision =
        cameFromMicHint && text
          ? evaluateVoiceAttachmentCommand({
              prompt: text,
              hasAttachment: Boolean(fileAttachment),
              attachmentName: fileAttachment?.name,
              hasRecentAssistantReply: (privateMode ? privateMessages : activeSession.messages).some(
                (m) => m.role === 'assistant'
              ),
            })
          : { status: 'none' as const };

      if (voiceFileDecision.status === 'ask_clarify' && voiceFileDecision.question) {
        setChatError(null);
        setConsolidateNotice(voiceFileDecision.question);
        if (!overridePrompt) composerRef.current?.clear();
        void voiceApiRef.current?.speak(
          voiceFileDecision.question,
          workspace.voiceSettings.voiceName,
          { allowWhenSessionStopped: false, restartHandsFree: true }
        );
        return;
      }

      const attached = isNonGeminiOverride
        ? null
        : stripHeavyAttachmentState(
            options && 'attachmentOverride' in options
              ? options.attachmentOverride ?? null
              : overridePrompt
                ? voiceFileDecision.status === 'use_attachment'
                  ? fileAttachment
                  : null
                : fileAttachment
          );
      const activeResearchMode = options?.researchModeOverride ?? researchMode;
      if (!text && !attached) return;

      if (!attached && isPdfExportCommand(text)) {
        const msgPool = privateMode ? privateMessages : activeSession.messages;
        const lastAssistant = [...msgPool].reverse().find((m) => m.role === 'assistant');
        if (!lastAssistant) {
          setConsolidateNotice('PDF banane ke liye pehle koi assistant reply hona chahiye.');
          return;
        }
        const { downloadHindiTextPdf } = await import('./utils/hindiPdfGenerator');
        const pdfRes = await downloadHindiTextPdf({
          title: activeSession.title || 'Jarvis Export',
          content: lastAssistant.content,
        });
        if (pdfRes.ok) {
          setChatError(null);
          setConsolidateNotice(
            `PDF download started: ${pdfRes.filename} (${pdfRes.pageCount} page${pdfRes.pageCount === 1 ? '' : 's'}).`
          );
        } else {
          setChatError(pdfRes.error || 'Could not generate PDF.');
        }
        if (!overridePrompt) composerRef.current?.clear();
        return;
      }

      if (!attached) {
        const localCmd = parseLocalAppCommand(text);
        if (localCmd) {
          if (!overridePrompt) composerRef.current?.clear();
          setChatError(null);
          let report = '';
          if (localCmd.type === 'confirm_destructive') {
            report = localCmd.message;
          } else if (localCmd.type === 'navigate') {
            setActiveTab(localCmd.tab);
            report = `Opened ${localCmd.label}.`;
          } else if (localCmd.type === 'set_theme') {
            setIsDark(localCmd.dark);
            report = `Switched to ${localCmd.dark ? 'Dark' : 'Light'} mode.`;
          } else if (localCmd.type === 'set_lite_mode') {
            if (localCmdDepsRef.current.updateSecurity) {
              await localCmdDepsRef.current.updateSecurity({ liteMode: localCmd.enabled });
              report = `Lite mode turned ${localCmd.enabled ? 'ON' : 'OFF'}.`;
            } else {
              report = 'Could not update Lite mode right now.';
            }
          } else if (localCmd.type === 'set_private_mode') {
            if (localCmdDepsRef.current.togglePrivate) {
              localCmdDepsRef.current.togglePrivate(localCmd.enabled);
              report = `Private Mode turned ${localCmd.enabled ? 'ON' : 'OFF'}.`;
            }
          } else if (localCmd.type === 'download_backup') {
            if (localCmdDepsRef.current.exportBackup) {
              const res = await localCmdDepsRef.current.exportBackup();
              report = res.ok
                ? 'Backup download started (API keys and passcode excluded).'
                : `Backup failed: ${res.error || 'Unknown error.'}`;
            } else {
              report = 'Backup handler is not ready yet.';
            }
          }
          if (report) {
            setConsolidateNotice(report);
            if (cameFromMicHint || workspace.voiceSettings.ttsEnabled) {
              void voiceApiRef.current?.speak(
                report,
                workspace.voiceSettings.voiceName,
                {
                  allowWhenSessionStopped: !cameFromMicHint,
                  restartHandsFree: cameFromMicHint,
                }
              );
            }
          }
          return;
        }
      }

      const submitStartedAt = Date.now();
      const isPrivateTurn = privateMode;
      const requestSessionId = activeSession.id;
      const requestId = ++activeChatRequestIdRef.current;
      activeSessionIdRef.current = requestSessionId;
      const isCurrentTurn = () =>
        isReplyCurrent({
          requestId,
          activeRequestId: activeChatRequestIdRef.current,
          sessionId: requestSessionId,
          activeSessionId: activeSessionIdRef.current,
          isPrivateTurn,
          currentPrivateMode: privateModeRef.current,
        });

      const cameFromMic = Boolean(
        options?.fromMic || (!overridePrompt && lastInputSourceRef.current === 'mic')
      );
      if (!overridePrompt) {
        lastInputSourceRef.current = 'typed';
      }

      const displayPrompt =
        text || (attached ? getDefaultAttachmentPrompt(attached) : '');

      if (attached?.expiresAt && isUploadedFileExpired(attached.expiresAt)) {
        setChatError(buildExpiredFileNotice(attached.name));
        if (!overridePrompt) {
          if (attached.uploadId) releaseLocalAttachment(attached.uploadId);
          setFileAttachment(null);
        }
        return;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const offlineText =
          'You are offline. Reconnect to the internet to send messages or analyze attachments.';
        setChatError(offlineText);
        setLastFailedChat({
          prompt: displayPrompt,
          fileAttachment: attached,
          researchMode: activeResearchMode,
          fromMic: cameFromMic,
          isQuotaError: false,
        });
        return;
      }

      if (pendingReminderDraft && !attached) {
        const lowerAns = displayPrompt.toLowerCase();
        if (/^(?:yes|yeah|yep|confirm|save|ok|okay|haan|han|hanji|set\s*it|save\s*it)$/i.test(lowerAns)) {
          if (!overridePrompt) composerRef.current?.clear();
          await handleConfirmReminderDraftRef.current?.();
          return;
        }
        if (/^(?:no|nope|cancel|stop|nahi|mat\s*karo|discard)$/i.test(lowerAns)) {
          if (!overridePrompt) composerRef.current?.clear();
          setPendingReminderDraft(null);
          setConsolidateNotice('Reminder cancelled before saving.');
          return;
        }
      }

      if (
        !attached &&
        (selectedAgentId === 'auto' || selectedAgentId === 'planner')
      ) {
        const prep = prepareClientReminderConfirmation(displayPrompt, new Date());
        if (prep?.status === 'confirm') {
          if (isPrivateTurn) {
            setChatError('Private Mode is ON: reminders cannot be saved.');
            if (!overridePrompt) composerRef.current?.clear();
            return;
          }
          if (!overridePrompt) {
            composerRef.current?.clear();
          }
          setChatError(null);
          setConsolidateNotice(null);
          setPendingReminderDraft({
            ...prep,
            fromMic: cameFromMic,
          });
          if (cameFromMic || workspace.voiceSettings.ttsEnabled) {
            void voiceApiRef.current?.speak(
              `${prep.confirmationText}. Confirm to save?`,
              workspace.voiceSettings.voiceName,
              {
                allowWhenSessionStopped: !cameFromMic,
                restartHandsFree: cameFromMic,
              }
            );
          }
          return;
        }
      }

      if (!attached) {
        const matchedRoutine = matchRoutineByVoiceCommand(
          displayPrompt,
          workspace.routines ?? []
        );
        if (matchedRoutine) {
          if (!overridePrompt) composerRef.current?.clear();
          setChatError(null);
          setConsolidateNotice(
            `Plan ready for routine "${matchedRoutine.title}". Review and run when ready.`
          );
          setPlanPreviewRoutine(matchedRoutine);
          setPlanPreviewTrigger(cameFromMic ? 'voice' : 'button');
          setActiveTab('routines');
          return;
        }
      }

      setChatError(null);
      setLastFailedChat(null);
      setConsolidateNotice(null);
      if (!overridePrompt) {
        composerRef.current?.clear();
        setFileAttachment(null);
      }
      setIsSending(true);
      // Show "Thinking..." immediately upon send
      setStreamingState({
        agentName: 'Jarvis Core',
        routingReason: isExplicitOpenRouter
          ? `Asking OpenRouter (${workspace.securitySettings.openRouterModel || 'free model'}, text only)...`
          : isExplicitGroq
            ? isPrivateTurn
              ? 'Private Mode · Asking Groq (text only)...'
              : 'Asking Groq (current chat text only)...'
            : isPrivateTurn
              ? 'Private Mode · Thinking...'
              : 'Thinking...',
        provider: isExplicitOpenRouter
          ? 'openrouter'
          : isExplicitGroq
            ? 'groq'
            : undefined,
        ...(isExplicitOpenRouter && workspace.securitySettings.openRouterModel
          ? { modelUsed: workspace.securitySettings.openRouterModel }
          : {}),
        subtasks: [],
        toolsUsed: [],
        text: '',
      });

      const optimisticId = `optimistic-${Date.now()}`;
      const resolvedAgentId: AgentId =
        selectedAgentId === 'auto' ? 'orchestrator' : selectedAgentId;
      const optimisticMsg: ChatMessage = {
        id: optimisticId,
        role: 'user',
        content: displayPrompt,
        agentId: resolvedAgentId,
        agentName: 'You',
        ...(attached && !isPrivateTurn ? { attachmentName: attached.name } : {}),
        createdAt: new Date().toISOString(),
      };

      const ephemeralHistorySnapshot = isPrivateTurn
        ? privateMessages.slice(-10).map((m) => ({
            role: m.role,
            content: m.content,
          }))
        : [];

      if (isPrivateTurn) {
        setPrivateMessages((prev) => [...prev, optimisticMsg]);
      } else {
        setWorkspace((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            sessions: prev.sessions.map((s) =>
              s.id === activeSession.id
                ? { ...s, messages: [...s.messages, optimisticMsg] }
                : s
            ),
          };
        });
      }

      const activeVoiceApi = voiceApiRef.current;
      const autoSpeakThisTurn = shouldAutoSpeakReply({
        fromMic: cameFromMic,
        speakerEnabled: workspace.voiceSettings.ttsEnabled,
      });
      const useStreamingBrowserSpeech =
        autoSpeakThisTurn &&
        workspace.voiceSettings.ttsEngine !== 'gemini' &&
        Boolean(activeVoiceApi);

      let measuredSpeechStartMs: number | null = null;
      let latestTimingTimestamp: string | null = null;
      let streamingSpeechActive = false;

      const handleMeasuredSpeechStart = () => {
        if (measuredSpeechStartMs !== null) return;
        measuredSpeechStartMs = Date.now() - submitStartedAt;
        if (latestTimingTimestamp) {
          const ts = latestTimingTimestamp;
          const startedAtMs = measuredSpeechStartMs;
          setTimingHistory((prev) =>
            prev.map((item) =>
              item.timestamp === ts
                ? { ...item, speechStartMs: startedAtMs }
                : item
            )
          );
        }
      };

      if (useStreamingBrowserSpeech && activeVoiceApi) {
        streamingSpeechActive = activeVoiceApi.beginStreamingSpeech({
          allowWhenSessionStopped: !cameFromMic,
          restartHandsFree: cameFromMic,
          onSpeechStart: handleMeasuredSpeechStart,
        });
      }

      const restoreFailedInput = (
        errText: string,
        opts?: {
          isQuotaError?: boolean;
          allowRetry?: boolean;
          offerGroqFallback?: boolean;
          groqConfigured?: boolean;
          offerOpenRouterFallback?: boolean;
          openRouterConfigured?: boolean;
          openRouterModel?: string;
          fallbackReasonKind?: string;
        }
      ) => {
        if (!isCurrentTurn()) {
          return;
        }
        if (streamingSpeechActive) {
          activeVoiceApi?.stopSpeaking();
          streamingSpeechActive = false;
        }
        if (isPrivateTurn) {
          setPrivateMessages((prev) => prev.filter((m) => m.id !== optimisticId));
        } else {
          setWorkspace((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              sessions: prev.sessions.map((s) =>
                s.id === requestSessionId
                  ? {
                      ...s,
                      messages: s.messages.filter((m) => m.id !== optimisticId),
                    }
                  : s
              ),
            };
          });
        }
        if (errText) {
          setChatError(errText);
          recordClientError(errText, 'chat');
          if (opts?.allowRetry !== false) {
            setLastFailedChat({
              prompt: displayPrompt,
              fileAttachment: attached,
              researchMode: activeResearchMode,
              fromMic: cameFromMic,
              isQuotaError: Boolean(
                opts?.isQuotaError || isQuotaErrorMessage(errText)
              ),
              offerGroqFallback: Boolean(opts?.offerGroqFallback),
              groqConfigured: Boolean(opts?.groqConfigured),
              offerOpenRouterFallback: Boolean(
                !isPrivateTurn && opts?.offerOpenRouterFallback
              ),
              openRouterConfigured: Boolean(opts?.openRouterConfigured),
              openRouterModel: opts?.openRouterModel,
              fallbackReasonKind: opts?.fallbackReasonKind,
            });
          }
        }
        if (!overridePrompt) {
          composerRef.current?.setText(text);
          if (attached) setFileAttachment(attached);
        }
      };

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const hydratedAttachment =
          !isNonGeminiOverride && attached
            ? await hydrateAttachmentForRequest(attached)
            : null;
        const res = await authFetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            sessionId: activeSession.id,
            prompt: displayPrompt,
            preferredAgentId: selectedAgentId,
            researchMode: activeResearchMode,
            privateMode: isPrivateTurn,
            clientNowMs: Date.now(),
            ...(options?.providerOverride
              ? { provider: options.providerOverride }
              : {}),
            ...(isExplicitOpenRouter && workspace.securitySettings.openRouterModel
              ? { openRouterModel: workspace.securitySettings.openRouterModel }
              : {}),
            ...(isPrivateTurn ? { ephemeralHistory: ephemeralHistorySnapshot } : {}),
            ...(hydratedAttachment ? { fileAttachment: hydratedAttachment } : {}),
          }),
        });

        const contentType = res.headers.get('content-type') || '';
        if (!res.ok && !contentType.includes('text/event-stream')) {
          const data = (await res.json().catch(() => ({}))) as {
            error?: string;
            isQuotaError?: boolean;
            offerGroqFallback?: boolean;
            groqConfigured?: boolean;
            offerOpenRouterFallback?: boolean;
            openRouterConfigured?: boolean;
            openRouterModel?: string;
            fallbackReasonKind?: string;
          };
          restoreFailedInput(
            data.error || formatUserFriendlyError({ status: res.status }, 'chat'),
            {
              isQuotaError: Boolean(data.isQuotaError || res.status === 429),
              offerGroqFallback: Boolean(data.offerGroqFallback),
              groqConfigured: Boolean(data.groqConfigured),
              offerOpenRouterFallback: Boolean(data.offerOpenRouterFallback),
              openRouterConfigured: Boolean(data.openRouterConfigured),
              openRouterModel: data.openRouterModel,
              fallbackReasonKind: data.fallbackReasonKind,
            }
          );
          return;
        }

        if (!res.body) {
          restoreFailedInput('Streaming response unavailable. Please try again.');
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let completedDone = false;

        const handleSseBlock = (block: string) => {
          if (!isCurrentTurn()) return;
          const lines = block.split('\n');
          let eventName = 'message';
          const dataLines: string[] = [];

          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }

          if (dataLines.length === 0) return;
          const payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;

          if (eventName === 'start') {
            setStreamingState({
              agentName: String(payload.agentName || 'Jarvis Core'),
              routingCategory:
                typeof payload.routingCategory === 'string'
                  ? (payload.routingCategory as RoutingCategory)
                  : undefined,
              routingReason: String(
                payload.routingReason ||
                  (isPrivateTurn ? 'Private Mode · Fast response' : 'Thinking...')
              ),
              subtasks: Array.isArray(payload.subtasks)
                ? (payload.subtasks as string[])
                : [],
              planSteps: Array.isArray(payload.planSteps)
                ? (payload.planSteps as ExecutionPlanStep[])
                : undefined,
              modelUsed:
                typeof payload.modelUsed === 'string' ? payload.modelUsed : undefined,
              provider:
                typeof payload.provider === 'string'
                  ? (payload.provider as ChatMessage['provider'])
                  : isExplicitOpenRouter
                    ? 'openrouter'
                    : isExplicitGroq
                      ? 'groq'
                      : undefined,
              toolsUsed: [],
              text: '',
            });
          } else if (eventName === 'delta') {
            const deltaText = String(payload.text || '');
            if (streamingSpeechActive && deltaText) {
              activeVoiceApi?.pushStreamingSpeechDelta(deltaText);
            }
            setStreamingState((prev) =>
              prev
                ? { ...prev, text: prev.text + deltaText }
                : {
                    agentName: 'Jarvis Core',
                    routingReason: 'Streaming response',
                    subtasks: [],
                    toolsUsed: [],
                    text: deltaText,
                  }
            );
          } else if (eventName === 'tool') {
            const toolExec = payload as unknown as AgentToolExecution;
            const fallbackModel = extractFallbackModelFromToolDetail(
              toolExec.name,
              toolExec.detail
            );
            setStreamingState((prev) =>
              prev
                ? {
                    ...prev,
                    ...(toolExec.name === 'provider_fallback_groq'
                      ? { provider: 'groq' as const }
                      : toolExec.name === 'provider_fallback_openrouter'
                        ? { provider: 'openrouter' as const }
                        : {}),
                    ...(fallbackModel ? { modelUsed: fallbackModel } : {}),
                    toolsUsed: [...prev.toolsUsed, toolExec],
                  }
                : prev
            );
          } else if (eventName === 'done') {
            completedDone = true;
            if (attached?.uploadId) {
              releaseLocalAttachment(attached.uploadId);
            }
            const nextWorkspace = payload.workspace as WorkspaceState | undefined;
            const msg = payload.message as ChatMessage | undefined;
            const serverTiming = payload.timing as TurnTimingMetrics | undefined;
            const fileDeleteWarning =
              typeof payload.fileDeleteWarning === 'string'
                ? payload.fileDeleteWarning
                : undefined;

            if (isPrivateTurn) {
              if (msg) {
                setPrivateMessages((prev) => [...prev, msg]);
              }
            } else if (nextWorkspace) {
              setWorkspace(nextWorkspace);
            }
            if (fileDeleteWarning) {
              setChatError(fileDeleteWarning);
            }

            if (streamingSpeechActive) {
              activeVoiceApi?.finishStreamingSpeech();
              streamingSpeechActive = false;
            } else if (msg?.content && autoSpeakThisTurn && activeVoiceApi) {
              const targetWorkspace = nextWorkspace ?? workspace;
              const agentVoice = targetWorkspace.agents.find(
                (a) => a.id === msg.agentId
              )?.voiceName;
              handleMeasuredSpeechStart();
              void activeVoiceApi.speak(
                msg.content,
                agentVoice ?? targetWorkspace.voiceSettings.voiceName,
                cameFromMic
                  ? { allowWhenSessionStopped: false }
                  : { allowWhenSessionStopped: true, restartHandsFree: false }
              );
            }

            if (serverTiming) {
              latestTimingTimestamp = serverTiming.timestamp;
              const mergedTiming: TurnTimingMetrics = {
                ...serverTiming,
                speechStartMs: measuredSpeechStartMs,
              };
              setTimingHistory((prev) => [mergedTiming, ...prev].slice(0, 15));
            }
          } else if (eventName === 'error') {
            completedDone = true;
            restoreFailedInput(
              String(payload.error || 'Could not complete your request. Please try again.'),
              {
                isQuotaError: Boolean(
                  payload.isQuotaError || payload.status === 429
                ),
                offerGroqFallback: Boolean(payload.offerGroqFallback),
                groqConfigured: Boolean(payload.groqConfigured),
                offerOpenRouterFallback: Boolean(payload.offerOpenRouterFallback),
                openRouterConfigured: Boolean(payload.openRouterConfigured),
                openRouterModel:
                  typeof payload.openRouterModel === 'string'
                    ? payload.openRouterModel
                    : undefined,
                fallbackReasonKind:
                  typeof payload.fallbackReasonKind === 'string'
                    ? payload.fallbackReasonKind
                    : undefined,
              }
            );
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            if (part.trim()) {
              handleSseBlock(part);
            }
          }
        }

        if (buffer.trim()) {
          handleSseBlock(buffer);
        }

        if (!completedDone && isCurrentTurn()) {
          restoreFailedInput('Response stream ended early. Please try again.');
        }
      } catch (err) {
        if (!isCurrentTurn()) {
          if (streamingSpeechActive) {
            activeVoiceApi?.stopSpeaking();
            streamingSpeechActive = false;
          }
          return;
        }
        if ((err as { name?: string })?.name === 'AbortError') {
          restoreFailedInput('Response stopped by user.', { allowRetry: false });
        } else {
          restoreFailedInput(formatUserFriendlyError(err, 'chat'));
        }
      } finally {
        if (requestId === activeChatRequestIdRef.current) {
          abortControllerRef.current = null;
          setStreamingState(null);
          setIsSending(false);
        }
      }
    },
    [
      workspace,
      activeSession,
      isSending,
      fileAttachment,
      selectedAgentId,
      researchMode,
      privateMode,
      privateMessages,
      authFetch,
      recordClientError,
    ]
  );

  const handleRetryLastChat = useCallback(() => {
    if (!lastFailedChat || isSending) return;
    const retryDraft = lastFailedChat;
    setLastFailedChat(null);
    if ((composerRef.current?.getText() ?? '').trim() === retryDraft.prompt.trim()) {
      composerRef.current?.clear();
    }
    if (
      fileAttachment &&
      retryDraft.fileAttachment &&
      fileAttachment.name === retryDraft.fileAttachment.name
    ) {
      setFileAttachment(null);
    }
    void submitCommand(retryDraft.prompt, {
      fromMic: retryDraft.fromMic,
      attachmentOverride: retryDraft.fileAttachment,
      researchModeOverride: retryDraft.researchMode,
    });
  }, [fileAttachment, isSending, lastFailedChat, submitCommand]);

  const handleRetryWithGroq = useCallback(() => {
    if (!lastFailedChat || isSending) return;
    const retryDraft = lastFailedChat;
    setLastFailedChat(null);
    if ((composerRef.current?.getText() ?? '').trim() === retryDraft.prompt.trim()) {
      composerRef.current?.clear();
    }
    void submitCommand(retryDraft.prompt, {
      fromMic: retryDraft.fromMic,
      attachmentOverride: null,
      researchModeOverride: retryDraft.researchMode,
      providerOverride: 'groq',
    });
  }, [isSending, lastFailedChat, submitCommand]);

  const handleRetryWithOpenRouter = useCallback(() => {
    if (!lastFailedChat || isSending || privateMode) return;
    const retryDraft = lastFailedChat;
    setLastFailedChat(null);
    if ((composerRef.current?.getText() ?? '').trim() === retryDraft.prompt.trim()) {
      composerRef.current?.clear();
    }
    void submitCommand(retryDraft.prompt, {
      fromMic: retryDraft.fromMic,
      attachmentOverride: null,
      researchModeOverride: retryDraft.researchMode,
      providerOverride: 'openrouter',
    });
  }, [isSending, lastFailedChat, privateMode, submitCommand]);

  const voice = useVoiceEngine({
    voiceSettings: defaultVoiceSettings,
    fetchWithAuth: authFetch,
    onTranscriptReady: (transcript, autoSubmit) => {
      if (autoSubmit) {
        void submitCommand(transcript, { fromMic: true });
      } else {
        lastInputSourceRef.current = 'mic';
        composerRef.current?.appendText(transcript);
      }
    },
    onPendingSendCancelled: (cancelledText) => {
      lastInputSourceRef.current = 'mic';
      composerRef.current?.appendText(cancelledText);
    },
  });
  voiceApiRef.current = voice;
  voiceStatusRef.current = voice.status;
  tasksRef.current = workspace?.tasks ?? [];
  voiceNameRef.current = workspace?.voiceSettings.voiceName ?? 'Puck';
  const handleConfirmReminderDraftRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (voice.voiceError) {
      recordClientError(voice.voiceError, 'voice');
    }
  }, [voice.voiceError, recordClientError]);

  const handleLockWorkspace = useCallback(async () => {
    abortControllerRef.current?.abort();
    routineAbortRef.current?.abort();
    voice.stopVoiceSession();
    const pausedFocus = pauseFocusTimer(focusStateRef.current, Date.now());
    focusStateRef.current = pausedFocus;
    setFocusState(pausedFocus);
    setStudyPack(null);
    setFileAttachment(null);
    setLastFailedChat(null);
    clearAllLocalAttachments();
    const token = authTokenRef.current;
    authTokenRef.current = null;
    setWorkspace(null);
    setLibraryDocuments([]);
    setLibraryStats({
      documentCount: 0,
      chunkCount: 0,
      totalBytes: 0,
      embeddedChunkCount: 0,
    });
    setActiveTab('command');
    setChatError(null);
    setConsolidateNotice(null);
    setAuthState((prev) => ({
      checked: true,
      authenticated: false,
      setupRequired: false,
      source: prev.source === 'none' ? 'claimed' : prev.source,
      lockoutRetryAfterSec: 0,
    }));
    if (token) {
      try {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // Ignore network errors during local lock
      }
    }
    void refreshAuthStatus();
  }, [refreshAuthStatus, voice]);

  const handleNewSession = async (
    chatMode?: ChatMode,
    agentIdOverride?: AgentId | 'auto'
  ) => {
    stopStreaming();
    const targetAgent: AgentId | 'auto' =
      agentIdOverride ??
      (chatMode === 'coding'
        ? 'coding'
        : chatMode === 'research'
          ? 'research'
          : chatMode === 'general'
            ? 'auto'
            : selectedAgentId);
    const resolvedMode: ChatMode =
      chatMode ?? getDefaultChatModeForAgent(targetAgent);
    const agentMeta = workspace?.agents.find((a) => a.id === targetAgent);
    const defaultTitle = getDefaultSessionTitleForAgent(targetAgent, agentMeta?.name);

    if (privateModeRef.current) {
      setPrivateMessages([]);
      setSelectedAgentId(targetAgent);
      setConsolidateNotice(null);
      setActiveTab('command');
      return;
    }

    try {
      const res = await authFetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: defaultTitle,
          chatMode: resolvedMode,
          agentId: targetAgent,
        }),
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        activeSessionIdRef.current = data.workspace.activeSessionId;
        setWorkspace(data.workspace);
        setSelectedAgentId(targetAgent);
        setConsolidateNotice(null);
        setActiveTab('command');
      }
    } catch {
      setChatError('Could not create a new thread.');
    }
  };

  const handleSelectAgent = async (nextAgentId: AgentId | 'auto') => {
    if (nextAgentId === selectedAgentId) {
      setActiveTab('command');
      return;
    }
    await handleNewSession(getDefaultChatModeForAgent(nextAgentId), nextAgentId);
  };

  const handleSelectSession = async (id: string) => {
    if (id !== activeSessionIdRef.current) {
      stopStreaming();
    }
    try {
      const res = await authFetch(`/api/sessions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activate: true }),
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        activeSessionIdRef.current = data.workspace.activeSessionId;
        setWorkspace(data.workspace);
        setConsolidateNotice(null);
        const sess = data.workspace.sessions.find((s) => s.id === id);
        if (sess) setSelectedAgentId(sess.activeAgentId);
      }
    } catch {
      setChatError('Could not switch threads.');
    }
  };

  const handleDeleteSession = async (id: string) => {
    if (id === activeSessionIdRef.current) {
      stopStreaming();
    }
    try {
      const res = await authFetch(`/api/sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as {
        workspace?: WorkspaceState;
        fileDeleteWarnings?: string[];
      };
      if (res.ok && data.workspace) {
        activeSessionIdRef.current = data.workspace.activeSessionId;
        setWorkspace(data.workspace);
        if (Array.isArray(data.fileDeleteWarnings) && data.fileDeleteWarnings.length > 0) {
          setChatError(data.fileDeleteWarnings.join(' '));
        }
      }
    } catch {
      setChatError('Could not delete thread.');
    }
  };

  const handleConsolidateSession = async (id: string) => {
    if (isConsolidating) return;
    setIsConsolidating(true);
    setChatError(null);
    setConsolidateNotice(null);
    try {
      const res = await authFetch(
        `/api/sessions/${encodeURIComponent(id)}/consolidate`,
        { method: 'POST' }
      );
      const data = (await res.json()) as {
        addedMemories?: MemoryItem[];
        workspace?: WorkspaceState;
        error?: string;
      };
      if (!res.ok || !data.workspace) {
        setChatError(data.error || 'Could not distill memories from thread.');
        return;
      }
      setWorkspace(data.workspace);
      const count = data.addedMemories?.length ?? 0;
      setConsolidateNotice(
        count > 0
          ? `Distilled ${count} new memory ${count === 1 ? 'record' : 'records'} into your Persistent Memory Vault.`
          : 'No new distinct memories found to extract from this thread.'
      );
    } catch {
      setChatError('Network error consolidating thread context.');
    } finally {
      setIsConsolidating(false);
    }
  };

  const handleTogglePrivateMode = useCallback(() => {
    stopStreaming();
    setPrivateMode((prev) => {
      const next = !prev;
      privateModeRef.current = next;
      if (!next) {
        setPrivateMessages([]);
      }
      return next;
    });
    setChatError(null);
  }, [stopStreaming]);

  const handleDeleteAllHistory = async (): Promise<boolean> => {
    try {
      const res = await authFetch('/api/sessions', {
        method: 'DELETE',
      });
      const data = (await res.json()) as {
        workspace?: WorkspaceState;
        fileDeleteWarnings?: string[];
      };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        setPrivateMessages([]);
        setSelectedAgentId('auto');
        setConsolidateNotice(null);
        if (Array.isArray(data.fileDeleteWarnings) && data.fileDeleteWarnings.length > 0) {
          setChatError(data.fileDeleteWarnings.join(' '));
        }
        return true;
      }
      return false;
    } catch (err) {
      const msg = formatUserFriendlyError(err, 'network');
      setChatError(msg);
      recordClientError(msg, 'delete-history');
      return false;
    }
  };

  const handleResetVoiceSettings = async (): Promise<boolean> => {
    try {
      voice.stopVoiceSession();
      const res = await authFetch('/api/voice-settings/reset', {
        method: 'POST',
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        return true;
      }
      return false;
    } catch (err) {
      const msg = formatUserFriendlyError(err, 'network');
      setChatError(msg);
      recordClientError(msg, 'voice-reset');
      return false;
    }
  };

  const fetchHealthSnapshot = useCallback(async (): Promise<HealthStatusSnapshot | null> => {
    try {
      const res = await authFetch('/api/health');
      if (!res.ok) return null;
      return (await res.json()) as HealthStatusSnapshot;
    } catch {
      return null;
    }
  }, [authFetch]);

  const handleExportFullBackup = useCallback(async (): Promise<{
    ok: boolean;
    filename?: string;
    error?: string;
  }> => {
    try {
      const res = await authFetch('/api/backup/export', {
        headers: privateMode ? { 'X-Jarvis-Private': 'true' } : undefined,
      });
      const data = (await res.json().catch(() => ({}))) as {
        backup?: unknown;
        workspace?: WorkspaceState;
        error?: string;
      };
      if (!res.ok || !data.backup) {
        const msg =
          data.error || formatUserFriendlyError({ status: res.status }, 'network');
        recordClientError(msg, 'backup-export');
        return { ok: false, error: msg };
      }
      const dateTag = new Date().toISOString().slice(0, 10);
      const filename = `project-jarvis-backup-${dateTag}.json`;
      const blob = new Blob([JSON.stringify(data.backup, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      if (!privateMode) {
        if (data.workspace) {
          setWorkspace(data.workspace);
        }
        try {
          localStorage.removeItem(BACKUP_REMINDER_SNOOZED_UNTIL_KEY);
        } catch {
          // Ignore storage removal errors
        }
        setBackupReminderSnoozedUntilMs(null);
        setBackupReminderNowMs(Date.now());
      }

      return { ok: true, filename };
    } catch (err) {
      const msg = formatUserFriendlyError(err, 'network');
      recordClientError(msg, 'backup-export');
      return { ok: false, error: msg };
    }
  }, [authFetch, privateMode, recordClientError]);

  const handleSnoozeBackupReminder = useCallback(() => {
    const nowMs = Date.now();
    const until = getBackupReminderSnoozeUntil(nowMs);
    try {
      localStorage.setItem(BACKUP_REMINDER_SNOOZED_UNTIL_KEY, String(until));
    } catch {
      // Ignore storage write errors
    }
    setBackupReminderSnoozedUntilMs(until);
    setBackupReminderNowMs(nowMs);
  }, []);

  const handleRestoreFullBackup = useCallback(
    async (
      rawBackup: unknown,
      mode: 'merge' | 'replace'
    ): Promise<{
      ok: boolean;
      summary?: RestoreBackupResult;
      error?: string;
    }> => {
      if (privateMode) {
        return {
          ok: false,
          error: 'Private Mode is ON: workspace backups cannot be restored.',
        };
      }
      try {
        const res = await authFetch('/api/backup/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ backup: rawBackup, mode, privateMode }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          summary?: RestoreBackupResult;
          workspace?: WorkspaceState;
          error?: string;
        };
        if (res.ok && data.workspace) {
          setWorkspace(data.workspace);
          return { ok: true, summary: data.summary };
        }
        const msg = data.error || 'Could not restore backup file.';
        recordClientError(msg, 'backup-restore');
        return { ok: false, error: msg };
      } catch (err) {
        const msg = formatUserFriendlyError(err, 'network');
        recordClientError(msg, 'backup-restore');
        return { ok: false, error: msg };
      }
    },
    [authFetch, privateMode, recordClientError]
  );

  const cloudSync = useCloudSync({
    workspace,
    privateMode,
    onRestoreFullBackup: handleRestoreFullBackup,
  });

  const handleAddLibraryDocument = useCallback(
    async (payload: {
      kind: LibraryDocKind;
      title: string;
      uploadId?: string;
      textContent?: string;
      dataBase64?: string;
      fileUri?: string;
      geminiFileName?: string;
      expiresAt?: string;
      mimeType?: string;
      fileName?: string;
      sizeBytes?: number;
      tags?: string[];
      examCourse?: 'BA' | 'Veterinary AHDP';
      examYear?: string;
      examSubject?: string;
      examMaterialType?: 'syllabus' | 'notes' | 'question_paper';
      allowSensitive?: boolean;
    }): Promise<AddLibraryDocResponse> => {
      if (privateMode) {
        return {
          ok: false,
          error: 'Private Mode is ON: documents cannot be added to your Library.',
        };
      }
      try {
        const { uploadId, ...restPayload } = payload;
        let hydratedInline: { dataBase64?: string; textContent?: string } = {};
        if (
          uploadId &&
          !restPayload.fileUri &&
          !restPayload.dataBase64 &&
          !restPayload.textContent
        ) {
          hydratedInline = await hydrateInlineContentFromUploadId(uploadId);
        }
        const res = await authFetch('/api/library', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(privateMode ? { 'X-Jarvis-Private': 'true' } : {}),
          },
          body: JSON.stringify({ ...restPayload, ...hydratedInline, privateMode }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          document?: LibraryDocument;
          documents?: LibraryDocument[];
          stats?: LibraryStatsSummary;
          warning?: boolean;
          sensitiveMatches?: SensitiveDataMatch[];
          error?: string;
          remoteFileDeleteWarning?: string;
        };
        if (res.status === 422 && data.warning) {
          return {
            ok: false,
            warning: true,
            sensitiveMatches: data.sensitiveMatches ?? [],
            error: data.error,
          };
        }
        if (res.ok && data.document) {
          if (uploadId) releaseLocalAttachment(uploadId);
          if (Array.isArray(data.documents)) setLibraryDocuments(data.documents);
          if (data.stats) setLibraryStats(data.stats);
          return {
            ok: true,
            document: data.document,
            ...(data.remoteFileDeleteWarning
              ? { remoteFileDeleteWarning: data.remoteFileDeleteWarning }
              : {}),
          };
        }
        return {
          ok: false,
          error: data.error || 'Could not add document to Personal Library.',
          ...(data.remoteFileDeleteWarning
            ? { remoteFileDeleteWarning: data.remoteFileDeleteWarning }
            : {}),
        };
      } catch (err) {
        return { ok: false, error: formatUserFriendlyError(err, 'network') };
      }
    },
    [authFetch, privateMode]
  );

  const handleDeleteLibraryDocument = useCallback(
    async (id: string): Promise<{ ok: boolean; error?: string }> => {
      if (privateMode) {
        return {
          ok: false,
          error: 'Private Mode is ON: Library documents cannot be deleted.',
        };
      }
      try {
        const res = await authFetch(`/api/library/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            ...(privateMode ? { 'X-Jarvis-Private': 'true' } : {}),
          },
          body: JSON.stringify({ privateMode }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          documents?: LibraryDocument[];
          stats?: LibraryStatsSummary;
          error?: string;
        };
        if (res.ok) {
          if (Array.isArray(data.documents)) setLibraryDocuments(data.documents);
          if (data.stats) setLibraryStats(data.stats);
          return { ok: true };
        }
        return { ok: false, error: data.error || 'Could not delete document.' };
      } catch (err) {
        return { ok: false, error: formatUserFriendlyError(err, 'network') };
      }
    },
    [authFetch, privateMode]
  );

  const handleSearchLibrary = useCallback(
    async (
      query: string
    ): Promise<{
      ok: boolean;
      error?: string;
      usedEmbeddings?: boolean;
      citations?: LibraryCitation[];
      results?: LibrarySearchMatch[];
    }> => {
      try {
        const res = await authFetch('/api/library/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          usedEmbeddings?: boolean;
          citations?: LibraryCitation[];
          results?: LibrarySearchMatch[];
          error?: string;
        };
        if (res.ok) {
          return {
            ok: true,
            usedEmbeddings: Boolean(data.usedEmbeddings),
            citations: data.citations ?? [],
            results: data.results ?? [],
          };
        }
        return { ok: false, error: data.error || 'Could not search Library.' };
      } catch (err) {
        return { ok: false, error: formatUserFriendlyError(err, 'network') };
      }
    },
    [authFetch]
  );

  const handleFetchLibraryChunks = useCallback(
    async (
      docId: string
    ): Promise<Array<Omit<LibraryChunk, 'embedding'>> | null> => {
      try {
        const res = await authFetch(`/api/library/${encodeURIComponent(docId)}/chunks`);
        if (!res.ok) return null;
        const data = (await res.json()) as {
          chunks?: Array<Omit<LibraryChunk, 'embedding'>>;
        };
        return Array.isArray(data.chunks) ? data.chunks : [];
      } catch {
        return null;
      }
    },
    [authFetch]
  );

  const handleGenerateStudyPack = useCallback(
    async (payload: {
      topic: string;
      fileAttachment: FileAttachment | null;
      allowSensitive?: boolean;
    }): Promise<GenerateStudyPackApiResponse> => {
      try {
        const hydratedAttachment = payload.fileAttachment
          ? await hydrateAttachmentForRequest(payload.fileAttachment)
          : null;
        const res = await authFetch('/api/study/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            topic: payload.topic,
            fileAttachment: hydratedAttachment,
            ...(payload.allowSensitive ? { allowSensitive: true } : {}),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          studyPack?: StudyPack;
          fallbackUsed?: boolean;
          warning?: boolean;
          sensitiveMatches?: SensitiveDataMatch[];
          error?: string;
          remoteFileDeleteWarning?: string;
        };
        if (res.status === 422 && data.warning) {
          return {
            ok: false,
            warning: true,
            sensitiveMatches: data.sensitiveMatches ?? [],
            error: data.error,
          };
        }
        if (res.ok && data.studyPack) {
          return {
            ok: true,
            studyPack: data.studyPack,
            fallbackUsed: Boolean(data.fallbackUsed),
            ...(data.remoteFileDeleteWarning
              ? { remoteFileDeleteWarning: data.remoteFileDeleteWarning }
              : {}),
          };
        }
        return {
          ok: false,
          error:
            data.error ||
            formatUserFriendlyError({ status: res.status }, 'chat'),
        };
      } catch (err) {
        return {
          ok: false,
          error: formatUserFriendlyError(err, 'network'),
        };
      }
    },
    [authFetch]
  );

  const handleAttachFile = useCallback(
    (file: FileAttachment | null) => {
      const slim = stripHeavyAttachmentState(file);
      const prev = fileAttachmentRef.current;
      fileAttachmentRef.current = slim;
      setFileAttachment(slim);
      if (
        prev?.uploadId &&
        prev.uploadId !== slim?.uploadId &&
        prev.uploadId !== lastFailedChatRef.current?.fileAttachment?.uploadId
      ) {
        releaseLocalAttachment(prev.uploadId);
      }
      const isDifferentRemoteFile =
        Boolean(prev && (prev.fileUri || prev.geminiFileName)) &&
        (prev?.fileUri !== slim?.fileUri ||
          prev?.geminiFileName !== slim?.geminiFileName);
      const heldByFailedRetry =
        Boolean(lastFailedChatRef.current?.fileAttachment) &&
        lastFailedChatRef.current?.fileAttachment?.fileUri === prev?.fileUri &&
        lastFailedChatRef.current?.fileAttachment?.geminiFileName ===
          prev?.geminiFileName;
      if (prev && isDifferentRemoteFile && !heldByFailedRetry) {
        void deleteRemoteGeminiFile(authFetch, {
          geminiFileName: prev.geminiFileName,
          fileUri: prev.fileUri,
          name: prev.name,
        }).then((del) => {
          if (del.warning) setChatError(del.warning);
        });
      }
      if (slim) setChatError(null);
    },
    [authFetch]
  );

  const handleConsumeInitialComposerDraft = useCallback(() => {
    setPendingComposerDraft(null);
  }, []);

  const handleComposerInputCleared = useCallback(() => {
    lastInputSourceRef.current = 'typed';
  }, []);

  const handleAttachmentError = useCallback((msg: string) => {
    setChatError(msg);
  }, []);

  const handleUpdateVoiceSettings = async (patch: Partial<VoiceSettings>) => {
    try {
      const res = await authFetch('/api/voice-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
      }
    } catch (err) {
      const msg = formatUserFriendlyError(err, 'network');
      setChatError(msg);
      recordClientError(msg, 'voice-settings');
    }
  };

  const handleUpdateSecuritySettings = async (patch: Partial<SecuritySettings>) => {
    try {
      const res = await authFetch('/api/security-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
      }
    } catch {
      setChatError('Could not update security guardrails.');
    }
  };
  localCmdDepsRef.current = {
    exportBackup: handleExportFullBackup,
    updateSecurity: handleUpdateSecuritySettings,
    togglePrivate: (enabled: boolean) => {
      stopStreaming();
      privateModeRef.current = enabled;
      setPrivateMode(enabled);
      if (!enabled) {
        setPrivateMessages([]);
      }
      setChatError(null);
    },
  };

  const handleUpdateNudgeSettings = useCallback(
    async (
      patch: Partial<Pick<NudgeSettings, 'water' | 'break' | 'sleep' | 'speakAloud'>>
    ): Promise<void> => {
      if (privateMode) {
        setChatError('Private Mode is ON: gentle nudge settings cannot be modified.');
        return;
      }
      try {
        const res = await authFetch('/api/nudge-settings', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            ...(privateMode ? { 'X-Jarvis-Private': 'true' } : {}),
          },
          body: JSON.stringify({ ...patch, privateMode }),
        });
        const data = (await res.json()) as {
          workspace?: WorkspaceState;
          error?: string;
        };
        if (res.ok && data.workspace) {
          setWorkspace(data.workspace);
        } else if (data.error) {
          setChatError(data.error);
        }
      } catch {
        setChatError('Could not save gentle nudge settings.');
      }
    },
    [authFetch, privateMode]
  );

  const handleTurnOffNudgeKind = useCallback(
    async (kind: NudgeKind): Promise<void> => {
      setActiveNudge((curr) => (curr?.kind === kind ? null : curr));
      const existing = workspace?.nudgeSettings?.[kind] ?? {
        enabled: true,
        timeIst: NUDGE_CATALOG[kind].defaultTimeIst,
      };
      await handleUpdateNudgeSettings({
        [kind]: { ...existing, enabled: false },
      });
    },
    [workspace?.nudgeSettings, handleUpdateNudgeSettings]
  );

  const handleApproveAction = async (id: string) => {
    try {
      const res = await authFetch(`/api/approvals/${encodeURIComponent(id)}/approve`, {
        method: 'POST',
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
      }
    } catch {
      setChatError('Could not approve action.');
    }
  };

  const handleRejectAction = async (id: string) => {
    try {
      const res = await authFetch(`/api/approvals/${encodeURIComponent(id)}/reject`, {
        method: 'POST',
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
      }
    } catch {
      setChatError('Could not reject action.');
    }
  };

  const handleCreateMemory = async (payload: {
    title: string;
    content: string;
    tier: MemoryTier;
    category: MemoryCategory;
    importance: 1 | 2 | 3 | 4 | 5;
    pinned: boolean;
    tags: string[];
    allowSensitive?: boolean;
  }): Promise<boolean> => {
    if (privateMode) {
      setChatError('Private Mode is ON: memories cannot be saved.');
      return false;
    }
    try {
      const res = await authFetch('/api/memories', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(privateMode ? { 'X-Jarvis-Private': 'true' } : {}),
        },
        body: JSON.stringify({ ...payload, privateMode }),
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const handleUpdateMemory = async (
    id: string,
    payload: Partial<{
      title: string;
      content: string;
      tier: MemoryTier;
      category: MemoryCategory;
      importance: 1 | 2 | 3 | 4 | 5;
      pinned: boolean;
      tags: string[];
      allowSensitive?: boolean;
    }>
  ): Promise<boolean> => {
    if (privateMode) {
      setChatError('Private Mode is ON: memories cannot be modified.');
      return false;
    }
    try {
      const res = await authFetch(`/api/memories/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...(privateMode ? { 'X-Jarvis-Private': 'true' } : {}),
        },
        body: JSON.stringify({ ...payload, privateMode }),
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const handleImportMemories = async (
    items: unknown[]
  ): Promise<{
    ok: boolean;
    count: number;
    skippedSensitiveCount?: number;
    error?: string;
  }> => {
    if (privateMode) {
      return {
        ok: false,
        count: 0,
        error: 'Private Mode is ON: cannot import memories.',
      };
    }
    try {
      const res = await authFetch('/api/memories/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(privateMode ? { 'X-Jarvis-Private': 'true' } : {}),
        },
        body: JSON.stringify({ memories: items, privateMode }),
      });
      const data = (await res.json()) as {
        importedCount?: number;
        skippedSensitiveCount?: number;
        error?: string;
        workspace?: WorkspaceState;
      };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        return {
          ok: true,
          count: data.importedCount ?? 0,
          skippedSensitiveCount: data.skippedSensitiveCount ?? 0,
        };
      }
      return { ok: false, count: 0, error: data.error };
    } catch {
      return { ok: false, count: 0, error: 'Network error importing memories.' };
    }
  };

  const handleToggleMemoryPin = async (memory: MemoryItem) => {
    await handleUpdateMemory(memory.id, { pinned: !memory.pinned });
  };

  const handleDeleteMemory = async (id: string): Promise<boolean> => {
    try {
      const res = await authFetch(`/api/memories/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        return true;
      }
      return false;
    } catch {
      setChatError('Could not delete memory.');
      return false;
    }
  };

  const handleSearchMemories = useCallback(
    async (
      query: string,
      tier: 'all' | MemoryTier,
      category: 'all' | MemoryCategory = 'all'
    ): Promise<MemorySearchResult[] | null> => {
      try {
        const params = new URLSearchParams({
          q: query,
          tier,
          category,
          limit: '40',
        });
        const res = await authFetch(`/api/memories/search?${params.toString()}`);
        if (!res.ok) return null;
        const data = (await res.json()) as { results?: MemorySearchResult[] };
        return Array.isArray(data.results) ? data.results : null;
      } catch {
        return null;
      }
    },
    [authFetch]
  );

  const handleCreateTask = async (payload: {
    title: string;
    notes: string;
    priority: TaskPriority;
    dueLabel: string;
    kind?: TaskKind;
    remindAt?: string | null;
    repeat?: ReminderRepeat;
    allowSensitive?: boolean;
  }): Promise<boolean> => {
    if (privateMode) {
      setChatError('Private Mode is ON: tasks and reminders cannot be saved.');
      return false;
    }
    try {
      const res = await authFetch('/api/tasks', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(privateMode ? { 'X-Jarvis-Private': 'true' } : {}),
        },
        body: JSON.stringify({ ...payload, privateMode }),
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const handleUpdateTask = async (
    id: string,
    patch: {
      title?: string;
      notes?: string;
      priority?: TaskPriority;
      dueLabel?: string;
      status?: TaskItem['status'];
      kind?: TaskKind;
      remindAt?: string | null;
      repeat?: ReminderRepeat;
      allowSensitive?: boolean;
    }
  ): Promise<{ ok: boolean; error?: string }> => {
    if (privateMode) {
      return {
        ok: false,
        error: 'Private Mode is ON: tasks and reminders cannot be edited.',
      };
    }
    try {
      const res = await authFetch(`/api/tasks/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...patch, privateMode }),
      });
      const data = (await res.json()) as {
        workspace?: WorkspaceState;
        error?: string;
      };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        return { ok: true };
      }
      return { ok: false, error: data.error || 'Could not update item.' };
    } catch {
      return { ok: false, error: 'Network error updating item.' };
    }
  };

  const handleSnoozeTask = useCallback(
    async (id: string, minutes = 10): Promise<void> => {
      if (privateMode) {
        setChatError('Private Mode is ON: reminders cannot be snoozed.');
        return;
      }
      if (activeAlertTaskRef.current?.id === id) {
        voiceApiRef.current?.stopSpeaking();
        activeAlertLoopRef.current = null;
        activeAlertTaskRef.current = null;
        setActiveReminderAlert(null);
        setAlertPausedForMic(false);
      }
      try {
        const res = await authFetch(`/api/tasks/${encodeURIComponent(id)}/snooze`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ minutes, privateMode, clientNowMs: Date.now() }),
        });
        const data = (await res.json()) as { workspace?: WorkspaceState };
        if (res.ok && data.workspace) {
          setWorkspace(data.workspace);
          setActiveReminderAlert((curr) => (curr?.id === id ? null : curr));
        }
      } catch {
        setChatError('Could not snooze reminder.');
      }
    },
    [authFetch, privateMode]
  );

  const handleAcknowledgeReminder = useCallback(
    async (
      id: string,
      action: 'dismiss' | 'done',
      completeSeries = false
    ): Promise<void> => {
      if (activeAlertTaskRef.current?.id === id) {
        voiceApiRef.current?.stopSpeaking();
        activeAlertLoopRef.current = null;
        activeAlertTaskRef.current = null;
        setActiveReminderAlert(null);
        setAlertPausedForMic(false);
      }
      try {
        const res = await authFetch(`/api/tasks/${encodeURIComponent(id)}/acknowledge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, completeSeries }),
        });
        const data = (await res.json()) as { workspace?: WorkspaceState };
        if (res.ok && data.workspace) {
          setWorkspace(data.workspace);
          setActiveReminderAlert((curr) => (curr?.id === id ? null : curr));
        }
      } catch {
        setChatError('Could not update reminder.');
      }
    },
    [authFetch]
  );

  const handleConfirmReminderDraft = useCallback(async () => {
    if (!pendingReminderDraft || !workspace) return;
    const draft = pendingReminderDraft;
    setPendingReminderDraft(null);

    let finalRemindAt = draft.remindAt;
    let finalDueLabel = draft.dueLabel;
    let finalConfirmation = draft.confirmationText;

    if (
      draft.isRelativeDuration &&
      draft.durationMs > 0 &&
      new Date(draft.remindAt).getTime() - Date.now() < 2000
    ) {
      const freshNow = new Date();
      const freshTarget = new Date(freshNow.getTime() + draft.durationMs);
      finalRemindAt = freshTarget.toISOString();
      finalDueLabel = formatIstDueLabel(freshTarget, freshNow);
      finalConfirmation = formatReminderConfirmationText(
        freshTarget,
        freshNow,
        draft.durationMs
      );
    }

    const ok = await handleCreateTask({
      title: draft.title,
      notes: `Scheduled in IST (${finalDueLabel})`,
      priority: 'medium',
      dueLabel: finalDueLabel,
      kind: 'reminder',
      remindAt: finalRemindAt,
      repeat: draft.repeat,
    });

    if (ok) {
      setConsolidateNotice(`${finalConfirmation} — "${draft.title}"`);
      if (draft.fromMic || workspace.voiceSettings.ttsEnabled) {
        void voiceApiRef.current?.speak(
          `${finalConfirmation}`,
          workspace.voiceSettings.voiceName,
          {
            allowWhenSessionStopped: !draft.fromMic,
            restartHandsFree: draft.fromMic,
          }
        );
      }
    } else {
      setChatError('Could not save reminder. Please try again.');
    }
  }, [pendingReminderDraft, workspace, handleCreateTask]);

  handleConfirmReminderDraftRef.current = handleConfirmReminderDraft;

  const handleToggleTaskStatus = async (task: TaskItem) => {
    if (privateMode) {
      setChatError('Private Mode is ON: task status changes are not saved.');
      return;
    }
    if (
      task.status !== 'completed' &&
      task.kind === 'reminder' &&
      task.repeat &&
      task.repeat !== 'none'
    ) {
      await handleAcknowledgeReminder(task.id, 'done', false);
      return;
    }
    const nextStatus = task.status === 'completed' ? 'pending' : 'completed';
    try {
      const res = await authFetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus, privateMode }),
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        if (nextStatus === 'completed') {
          setActiveReminderAlert((curr) => (curr?.id === task.id ? null : curr));
        }
      }
    } catch {
      setChatError('Could not update task status.');
    }
  };

  const handleDeleteTask = async (
    id: string
  ): Promise<{ ok: boolean; status: 'verified' | 'failed'; detail: string }> => {
    try {
      const res = await authFetch(`/api/tasks/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as {
        workspace?: WorkspaceState;
        verified?: boolean;
        detail?: string;
        error?: string;
      };
      if (res.ok && data.workspace) {
        const stillExists = data.workspace.tasks.some((t) => t.id === id);
        setWorkspace(data.workspace);
        setActiveReminderAlert((curr) => (curr?.id === id ? null : curr));
        if (!stillExists && data.verified !== false) {
          return {
            ok: true,
            status: 'verified',
            detail: data.detail || `Verified task ${id} removed from workspace.`,
          };
        }
        return {
          ok: false,
          status: 'failed',
          detail: 'Task deletion could not be verified.',
        };
      }
      return {
        ok: false,
        status: 'failed',
        detail: data.error || 'No matching task found to delete.',
      };
    } catch {
      setChatError('Could not delete task.');
      return {
        ok: false,
        status: 'failed',
        detail: 'Network error deleting task.',
      };
    }
  };

  const handleDeleteTaskExact = async (
    identifier: string
  ): Promise<{ ok: boolean; status: 'verified' | 'failed'; detail: string }> => {
    try {
      const res = await authFetch('/api/tasks/delete-exact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier }),
      });
      const data = (await res.json()) as {
        deleted?: boolean;
        taskId?: string;
        title?: string;
        verified?: boolean;
        detail?: string;
        error?: string;
        workspace?: WorkspaceState;
      };
      if (res.ok && data.workspace && data.taskId) {
        const stillExists = data.workspace.tasks.some((t) => t.id === data.taskId);
        setWorkspace(data.workspace);
        if (!stillExists && data.verified) {
          return {
            ok: true,
            status: 'verified',
            detail:
              data.detail ||
              `Verified "${data.title || data.taskId}" (${data.taskId}) removed.`,
          };
        }
        return {
          ok: false,
          status: 'failed',
          detail: 'Task deletion could not be verified.',
        };
      }
      return {
        ok: false,
        status: 'failed',
        detail: data.error || 'No task matched that exact ID or exact title.',
      };
    } catch {
      return {
        ok: false,
        status: 'failed',
        detail: 'Network error executing exact task delete.',
      };
    }
  };

  // Real-time reminder firing loop (in-app alert + chime + voice TTS + browser notification)
  const missedReminders = useMemo(() => {
    if (!workspace?.tasks) return [];
    const now = new Date();
    return workspace.tasks.filter(
      (t) => Boolean(t.missed) || isReminderMissed(t, now)
    );
  }, [workspace?.tasks]);

  useEffect(() => {
    if (!authState.authenticated) return;

    const tickReminders = () => {
      const currentTasks = tasksRef.current;
      if (!currentTasks.length) return;
      const nowMs = Date.now();
      const micListening =
        voiceStatusRef.current === 'listening' ||
        voiceStatusRef.current === 'recording' ||
        voiceStatusRef.current === 'pending_send' ||
        voiceStatusRef.current === 'transcribing';

      // 1. Manage active full-screen repeating reminder alert (repeats every 10s for up to 5 min)
      if (activeAlertLoopRef.current && activeAlertTaskRef.current) {
        const activeId = activeAlertLoopRef.current.taskId;
        const liveTask = currentTasks.find((t) => t.id === activeId);
        const liveIso = liveTask ? getEffectiveReminderIso(liveTask) : null;
        const snoozedIntoFuture =
          Boolean(liveIso) && new Date(liveIso!).getTime() > nowMs + 1000;

        if (!liveTask || liveTask.status === 'completed' || snoozedIntoFuture) {
          activeAlertLoopRef.current = null;
          activeAlertTaskRef.current = null;
          setActiveReminderAlert(null);
          setAlertPausedForMic(false);
          return;
        }

        const step = evaluateReminderAlertTick(
          activeAlertLoopRef.current,
          nowMs,
          micListening
        );

        if (step.type === 'paused_for_mic') {
          activeAlertLoopRef.current = step.nextState;
          setAlertPausedForMic(true);
        } else if (step.type === 'repeat') {
          activeAlertLoopRef.current = step.nextState;
          setAlertRepeatCount(step.nextState.repeatCount);
          setAlertPausedForMic(false);
          playReminderChime();
          showBrowserReminderNotification(liveTask, step.nextState.repeatCount);
          void voiceApiRef.current?.speak(
            `Reminder: ${liveTask.title}`,
            voiceNameRef.current,
            {
              allowWhenSessionStopped: true,
              restartHandsFree: false,
            }
          );
        } else if (step.type === 'mark_missed') {
          activeAlertLoopRef.current = null;
          activeAlertTaskRef.current = null;
          setActiveReminderAlert(null);
          setAlertPausedForMic(false);
          voiceApiRef.current?.stopSpeaking();
          void authFetch(`/api/tasks/${encodeURIComponent(liveTask.id)}/miss`, {
            method: 'POST',
          })
            .then(async (res) => {
              if (res.ok) {
                const payload = (await res.json()) as {
                  workspace?: WorkspaceState;
                };
                if (payload.workspace) {
                  setWorkspace(payload.workspace);
                }
              }
            })
            .catch(() => {});
        }
        return;
      }

      // 2. Scan for next due pending reminder
      for (const task of currentTasks) {
        if (task.kind !== 'reminder' || task.status === 'completed') continue;
        if (task.triggeredAt || task.missed) continue;
        const effectiveIso = getEffectiveReminderIso(task);
        if (!effectiveIso) continue;
        const dueMs = new Date(effectiveIso).getTime();
        if (Number.isNaN(dueMs)) continue;

        if (dueMs <= nowMs && dueMs > appBootMsRef.current - 60_000) {
          const fireKey = `${task.id}:${effectiveIso}`;
          if (firedReminderKeysRef.current.has(fireKey)) continue;
          firedReminderKeysRef.current.add(fireKey);

          const initialLoop = createReminderAlertLoopState(task.id, nowMs);
          if (micListening) {
            initialLoop.pausedForMic = true;
          }
          activeAlertLoopRef.current = initialLoop;
          activeAlertTaskRef.current = task;
          setActiveReminderAlert(task);
          setAlertRepeatCount(1);
          setAlertPausedForMic(micListening);

          showBrowserReminderNotification(task, 1);
          if (!micListening) {
            playReminderChime();
            void voiceApiRef.current?.speak(
              `Reminder: ${task.title}`,
              voiceNameRef.current,
              {
                allowWhenSessionStopped: true,
                restartHandsFree: false,
              }
            );
          }
          break;
        }
      }
    };

    tickReminders();
    return startBackgroundSafeInterval(tickReminders, 1000);
  }, [authState.authenticated, authFetch]);

  const handleCreateNote = async (payload: {
    title: string;
    content: string;
    tags: string[];
    allowSensitive?: boolean;
  }): Promise<boolean> => {
    if (privateMode) {
      setChatError('Private Mode is ON: notes cannot be saved.');
      return false;
    }
    try {
      const res = await authFetch('/api/notes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(privateMode ? { 'X-Jarvis-Private': 'true' } : {}),
        },
        body: JSON.stringify({ ...payload, privateMode }),
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const handleQuickCaptureSave = useCallback(
    async (
      payload: Extract<QuickCaptureSavePayload, { ok: true }>
    ): Promise<QuickCaptureResult> => {
      if (privateMode) {
        return {
          ok: false,
          error: 'Private Mode is ON: Quick Capture cannot save notes, tasks, or reminders.',
        };
      }
      const endpoint = payload.kind === 'note' ? '/api/notes' : '/api/tasks';
      try {
        const res = await authFetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(privateMode ? { 'X-Jarvis-Private': 'true' } : {}),
          },
          body: JSON.stringify({ ...payload.body, privateMode }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          workspace?: WorkspaceState;
          error?: string;
          warning?: boolean;
        };
        if (res.status === 422 && data.warning) {
          return {
            ok: false,
            warning: true,
            error: data.error || 'Sensitive data detected. Please confirm before saving.',
          };
        }
        if (res.ok && data.workspace) {
          setWorkspace(data.workspace);
          return {
            ok: true,
            savedTitle: payload.body.title,
            savedKind: payload.kind,
          };
        }
        return {
          ok: false,
          error: data.error || 'Could not save quick capture. Please try again.',
        };
      } catch {
        return {
          ok: false,
          error: 'Network error while saving quick capture.',
        };
      }
    },
    [authFetch, privateMode]
  );

  const handleDeleteNote = async (id: string) => {
    try {
      const res = await authFetch(`/api/notes/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
      }
    } catch {
      setChatError('Could not delete note.');
    }
  };

  const handleUpdateAgent = async (
    id: AgentId,
    patch: Partial<
      Pick<
        AgentConfig,
        | 'enabled'
        | 'thinkingLevel'
        | 'enableSearchGrounding'
        | 'enableMemoryTools'
        | 'enableTaskTools'
        | 'voiceName'
      >
    >
  ) => {
    try {
      const res = await authFetch(`/api/agents/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as { workspace?: WorkspaceState };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
      }
    } catch {
      setChatError('Could not update agent configuration.');
    }
  };

  const handleSaveResearchToMemory = async (msg: ChatMessage) => {
    if (privateMode) {
      setChatError('Private Mode is ON: research cannot be saved to memory.');
      return;
    }
    const rawHeading =
      msg.searchQueries?.[0] ||
      msg.content
        .split('\n')
        .map((l) => l.replace(/^[#*\-\s]+/, '').trim())
        .find(Boolean) ||
      'Research Finding';
    const title = `Research: ${rawHeading}`.slice(0, 100);
    const sourcesSuffix =
      msg.sources && msg.sources.length > 0
        ? `\nSources: ${msg.sources
            .slice(0, 4)
            .map((s) => `${s.title} (${s.uri})`)
            .join('; ')}`
        : '';
    const content = `${msg.content.slice(0, 1000)}${sourcesSuffix}`.slice(0, 1450);

    const ok = await handleCreateMemory({
      title,
      content,
      tier: 'episodic',
      category: 'fact',
      importance: 4,
      pinned: false,
      tags: ['research', msg.researchMode ?? 'quick'],
    });
    if (ok) {
      setConsolidateNotice(`Saved "${title}" to your Memory Vault.`);
    } else {
      setChatError('Could not save research result to memory.');
    }
  };

  const handleSaveResearchToTask = async (msg: ChatMessage) => {
    if (privateMode) {
      setChatError('Private Mode is ON: research cannot be saved to tasks.');
      return;
    }
    const rawHeading =
      msg.searchQueries?.[0] ||
      msg.content
        .split('\n')
        .map((l) => l.replace(/^[#*\-\s]+/, '').trim())
        .find(Boolean) ||
      'Review research summary';
    const title = `Follow up: ${rawHeading}`.slice(0, 120);
    const sourceLinks =
      msg.sources && msg.sources.length > 0
        ? `\nSources: ${msg.sources
            .slice(0, 3)
            .map((s) => s.uri)
            .join(', ')}`
        : '';
    const notes = `${msg.content.slice(0, 500)}${sourceLinks}`.slice(0, 780);

    const ok = await handleCreateTask({
      title,
      notes,
      priority: 'medium',
      dueLabel: 'Today',
      kind: 'task',
    });
    if (ok) {
      setConsolidateNotice(`Saved "${title}" to your Tasks list.`);
    } else {
      setChatError('Could not save research result as a task.');
    }
  };

  const handleStopRoutine = useCallback(() => {
    const hadAbort = Boolean(routineAbortRef.current);
    routineAbortRef.current?.abort();
    routineAbortRef.current = null;
    voiceApiRef.current?.stopSpeaking();

    const speakingRunId = routineSpeechRunIdRef.current;
    routineSpeechRunIdRef.current = null;
    if (speakingRunId) {
      void authFetch(
        `/api/routines/runs/${encodeURIComponent(speakingRunId)}/speak-status`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: 'stopped',
            detail: 'Stopped by user.',
            privateMode,
          }),
        }
      )
        .then(async (r) => {
          const data = (await r.json().catch(() => ({}))) as {
            workspace?: WorkspaceState;
          };
          if (r.ok && data.workspace) {
            setWorkspace(data.workspace);
          }
        })
        .catch(() => {});
    }

    setActiveRoutineExecution((prev) =>
      prev
        ? {
            ...prev,
            running: false,
            error: prev.error || 'Routine stopped by user.',
          }
        : null
    );

    if (hadAbort && !privateMode) {
      setTimeout(() => {
        void authFetch('/api/routines')
          .then(async (res) => {
            if (!res.ok) return;
            const data = (await res.json()) as {
              routines?: AutomationRoutine[];
              automationRuns?: AutomationRunLog[];
            };
            if (data.routines || data.automationRuns) {
              setWorkspace((prev) =>
                prev
                  ? {
                      ...prev,
                      ...(data.routines ? { routines: data.routines } : {}),
                      ...(data.automationRuns
                        ? { automationRuns: data.automationRuns }
                        : {}),
                    }
                  : prev
              );
            }
          })
          .catch(() => {});
      }, 300);
    }
  }, [authFetch, privateMode]);

  const handleRunRoutine = useCallback(
    async (
      routine: AutomationRoutine,
      options: { trigger: AutomationTriggerType; confirmedWrites: boolean }
    ) => {
      if (!workspace || routineAbortRef.current) return;

      const controller = new AbortController();
      routineAbortRef.current = controller;
      setActiveRoutineExecution({
        routineId: routine.id,
        routineTitle: routine.title,
        trigger: options.trigger,
        running: true,
        steps: [],
      });

      try {
        const res = await authFetch(
          `/api/routines/${encodeURIComponent(routine.id)}/run`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'text/event-stream',
            },
            signal: controller.signal,
            body: JSON.stringify({
              trigger: options.trigger,
              confirmedWrites: options.confirmedWrites,
              privateMode,
              clientNowMs: Date.now(),
              stream: true,
            }),
          }
        );

        const contentType = res.headers.get('content-type') || '';
        if (!res.ok && !contentType.includes('text/event-stream')) {
          const data = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          setActiveRoutineExecution((prev) =>
            prev
              ? {
                  ...prev,
                  running: false,
                  error: data.error || 'Could not execute routine.',
                }
              : null
          );
          return;
        }

        if (!res.body) {
          setActiveRoutineExecution((prev) =>
            prev
              ? {
                  ...prev,
                  running: false,
                  error: 'Routine stream unavailable.',
                }
              : null
          );
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        const processBlock = (block: string) => {
          const lines = block.split('\n');
          let evt = 'message';
          const dataLines: string[] = [];
          for (const line of lines) {
            if (line.startsWith('event:')) {
              evt = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }
          if (dataLines.length === 0) return;
          const payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;

          if (evt === 'step') {
            const stepLog = payload as unknown as AutomationStepLog;
            setActiveRoutineExecution((prev) =>
              prev ? { ...prev, steps: [...prev.steps, stepLog] } : prev
            );
          } else if (evt === 'done') {
            const runLog = payload.runLog as AutomationRunLog;
            const sources = (payload.sources as GroundingSource[]) ?? [];
            const speakText =
              typeof payload.speakText === 'string' ? payload.speakText : null;
            const nextWorkspace = payload.workspace as WorkspaceState | undefined;

            if (nextWorkspace && !privateMode) {
              setWorkspace(nextWorkspace);
            }

            setPlanPreviewRoutine(null);
            setActiveRoutineExecution({
              routineId: routine.id,
              routineTitle: routine.title,
              trigger: options.trigger,
              running: false,
              steps: runLog.steps,
              finalRun: runLog,
              sources,
            });

            if (speakText && !controller.signal.aborted && voiceApiRef.current) {
              routineSpeechRunIdRef.current = runLog.id;
              void voiceApiRef.current
                .speak(speakText, workspace.voiceSettings.voiceName, {
                  allowWhenSessionStopped: true,
                  restartHandsFree: false,
                })
                .then(async () => {
                  if (routineSpeechRunIdRef.current !== runLog.id) return;
                  routineSpeechRunIdRef.current = null;
                  const latestErr = voiceApiRef.current?.voiceError;
                  const hasSpeechApi =
                    workspace.voiceSettings.ttsEngine === 'gemini' ||
                    (typeof window !== 'undefined' && 'speechSynthesis' in window);
                  const ok = hasSpeechApi && !latestErr;
                  const speakStatus = ok ? 'completed' : 'failed';
                  const detail = ok
                    ? 'Spoke routine briefing in selected voice.'
                    : latestErr || 'Browser voice playback is unavailable.';
                  setActiveRoutineExecution((prev) =>
                    prev && prev.finalRun?.id === runLog.id
                      ? {
                          ...prev,
                          steps: prev.steps.map((s) =>
                            s.kind === 'speak'
                              ? { ...s, status: speakStatus, detail }
                              : s
                          ),
                        }
                      : prev
                  );
                  if (!privateMode) {
                    const statusRes = await authFetch(
                      `/api/routines/runs/${encodeURIComponent(runLog.id)}/speak-status`,
                      {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          status: speakStatus,
                          detail,
                          privateMode,
                        }),
                      }
                    );
                    const statusData = (await statusRes
                      .json()
                      .catch(() => ({}))) as { workspace?: WorkspaceState };
                    if (statusRes.ok && statusData.workspace) {
                      setWorkspace(statusData.workspace);
                    }
                  }
                })
                .catch(() => {
                  if (routineSpeechRunIdRef.current === runLog.id) {
                    routineSpeechRunIdRef.current = null;
                  }
                });
            }
          } else if (evt === 'error') {
            setActiveRoutineExecution((prev) =>
              prev
                ? {
                    ...prev,
                    running: false,
                    error: String(payload.error || 'Routine execution failed.'),
                  }
                : null
            );
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            if (part.trim()) processBlock(part);
          }
        }
        if (buffer.trim()) {
          processBlock(buffer);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          setActiveRoutineExecution((prev) =>
            prev
              ? {
                  ...prev,
                  running: false,
                  error: 'Routine stopped by user.',
                }
              : null
          );
        } else {
          const msg = formatUserFriendlyError(err, 'network');
          recordClientError(msg, 'routine');
          setActiveRoutineExecution((prev) =>
            prev ? { ...prev, running: false, error: msg } : null
          );
        }
      } finally {
        if (routineAbortRef.current === controller) {
          routineAbortRef.current = null;
        }
        setActiveRoutineExecution((prev) =>
          prev && prev.running ? { ...prev, running: false } : prev
        );
      }
    },
    [authFetch, privateMode, recordClientError, workspace]
  );

  const handleCreateRoutine = async (payload: {
    plainText: string;
    title?: string;
    voiceTrigger?: string;
    scheduleEnabled?: boolean;
    scheduleTimeIst?: string;
  }): Promise<{ ok: boolean; error?: string }> => {
    if (privateMode) {
      return {
        ok: false,
        error: 'Private Mode is ON: routines cannot be saved.',
      };
    }
    try {
      const res = await authFetch('/api/routines', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(privateMode ? { 'X-Jarvis-Private': 'true' } : {}),
        },
        body: JSON.stringify({ ...payload, privateMode }),
      });
      const data = (await res.json()) as {
        workspace?: WorkspaceState;
        error?: string;
      };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        return { ok: true };
      }
      return { ok: false, error: data.error || 'Could not save routine.' };
    } catch (err) {
      return { ok: false, error: formatUserFriendlyError(err, 'network') };
    }
  };

  const handleUpdateRoutine = async (
    id: string,
    patch: Partial<{
      scheduleEnabled: boolean;
      scheduleTimeIst: string;
      voiceTrigger: string;
    }>
  ): Promise<{ ok: boolean; error?: string }> => {
    if (privateMode) {
      return {
        ok: false,
        error: 'Private Mode is ON: routines cannot be edited.',
      };
    }
    try {
      const res = await authFetch(`/api/routines/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...patch, privateMode }),
      });
      const data = (await res.json()) as {
        workspace?: WorkspaceState;
        error?: string;
      };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        return { ok: true };
      }
      return { ok: false, error: data.error || 'Could not update routine.' };
    } catch (err) {
      return { ok: false, error: formatUserFriendlyError(err, 'network') };
    }
  };

  const handleDeleteRoutine = async (
    id: string
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await authFetch(`/api/routines/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as {
        workspace?: WorkspaceState;
        error?: string;
      };
      if (res.ok && data.workspace) {
        setWorkspace(data.workspace);
        setPlanPreviewRoutine((curr) => (curr?.id === id ? null : curr));
        return { ok: true };
      }
      return { ok: false, error: data.error || 'Could not delete routine.' };
    } catch (err) {
      return { ok: false, error: formatUserFriendlyError(err, 'network') };
    }
  };

  useEffect(() => {
    if (!authState.authenticated || !workspace?.routines?.length) return;
    const checkSchedule = () => {
      const now = new Date();
      const due = findDueScheduledRoutines(workspace.routines ?? [], now);
      if (due.length === 0) return;
      const todayKey = getIstDateKey(now);
      for (const routine of due) {
        const key = `${routine.id}:${todayKey}`;
        if (triggeredScheduleKeysRef.current.has(key)) continue;
        triggeredScheduleKeysRef.current.add(key);
        setPlanPreviewRoutine(routine);
        setPlanPreviewTrigger('schedule');
        setActiveTab('routines');
        if (privateMode || !routineRequiresWriteConfirmation(routine.steps)) {
          void handleRunRoutine(routine, {
            trigger: 'schedule',
            confirmedWrites: false,
          });
        }
        break;
      }
    };
    checkSchedule();
    return startBackgroundSafeInterval(checkSchedule, 15_000);
  }, [authState.authenticated, workspace?.routines, privateMode, handleRunRoutine]);

  // In-app Gentle Nudges (water, break, sleep at night) + live Today clock tick (only when unlocked & open)
  useEffect(() => {
    if (!authState.authenticated || !workspace) return;

    const tickProactive = async () => {
      const now = new Date();
      setTodayNowMs(now.getTime());
      const todayKey = getIstDateKey(now);

      if (nudgeSessionTrackRef.current.dateIst !== todayKey) {
        nudgeSessionTrackRef.current = {
          dateIst: todayKey,
          firedKinds: new Set(),
          count: 0,
        };
      }

      const due = evaluateDueNudge({
        nudgeSettings: workspace.nudgeSettings,
        now,
        localFiredKindsToday: nudgeSessionTrackRef.current.firedKinds,
        localFiredCountToday: nudgeSessionTrackRef.current.count,
      });
      if (!due) return;

      nudgeSessionTrackRef.current.firedKinds.add(due.kind);
      nudgeSessionTrackRef.current.count = Math.max(
        nudgeSessionTrackRef.current.count + 1,
        due.countToday
      );
      setActiveNudge(due);

      if (
        workspace.nudgeSettings?.speakAloud &&
        !activeAlertTaskRef.current &&
        voiceStatusRef.current !== 'listening' &&
        voiceStatusRef.current !== 'recording'
      ) {
        void voiceApiRef.current?.speak(
          `${due.title}. ${due.message}`,
          voiceNameRef.current,
          { allowWhenSessionStopped: true, restartHandsFree: false }
        );
      }

      if (!privateMode) {
        try {
          const res = await authFetch('/api/nudge-settings/ack', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: due.kind, privateMode: false }),
          });
          const data = (await res.json()) as { workspace?: WorkspaceState };
          if (res.ok && data.workspace) {
            setWorkspace(data.workspace);
          }
        } catch {
          // Non-fatal: in-session count still prevents >3 nudges
        }
      }
    };

    void tickProactive();
    return startBackgroundSafeInterval(() => {
      void tickProactive();
    }, 20_000);
  }, [
    authState.authenticated,
    authFetch,
    privateMode,
    workspace?.nudgeSettings,
    Boolean(workspace),
  ]);

  const todaySnapshot = useMemo(
    () =>
      buildTodaySnapshot({
        tasks: workspace?.tasks ?? [],
        nudgeSettings: workspace?.nudgeSettings,
        now: new Date(todayNowMs),
        voiceStyle: workspace?.voiceSettings?.voiceStyle,
      }),
    [
      workspace?.tasks,
      workspace?.nudgeSettings,
      workspace?.voiceSettings?.voiceStyle,
      todayNowMs,
    ]
  );

  const weeklyReport = useMemo(
    () =>
      buildWeeklySummaryReport(
        {
          tasks: workspace?.tasks ?? [],
          automationRuns: workspace?.automationRuns ?? [],
        },
        new Date(todayNowMs)
      ),
    [workspace?.tasks, workspace?.automationRuns, todayNowMs]
  );

  const speakFocusAlert = useCallback((text: string | null) => {
    if (!text) return;
    setFocusAlertCaption(text);
    const micBusy =
      voiceStatusRef.current === 'listening' ||
      voiceStatusRef.current === 'recording' ||
      voiceStatusRef.current === 'pending_send' ||
      voiceStatusRef.current === 'transcribing';
    if (!micBusy && !activeAlertTaskRef.current) {
      void voiceApiRef.current?.speak(text, voiceNameRef.current, {
        allowWhenSessionStopped: true,
        restartHandsFree: false,
      });
    }
  }, []);

  useEffect(() => {
    if (focusState.status !== 'running') return;
    const onFocusTick = () => {
      const res = advanceFocusTick(focusStateRef.current, Date.now());
      if (res.nextState === focusStateRef.current && !res.completedPhase) return;
      focusStateRef.current = res.nextState;
      setFocusState(res.nextState);
      if (res.completedPhase) {
        playReminderChime();
        speakFocusAlert(
          res.spokenAlertText ||
            (res.completedPhase === 'focus'
              ? 'Focus session complete. Time for a break.'
              : 'Break complete. Ready to focus.')
        );
      }
    };
    return startBackgroundSafeInterval(onFocusTick, 500);
  }, [focusState.status, speakFocusAlert]);

  const handleFocusStart = useCallback(() => {
    const res = startFocusTimer(focusStateRef.current, Date.now());
    focusStateRef.current = res.nextState;
    setFocusState(res.nextState);
    if (res.spokenAlertText) {
      speakFocusAlert(res.spokenAlertText);
    }
  }, [speakFocusAlert]);

  const handleFocusPause = useCallback(() => {
    const next = pauseFocusTimer(focusStateRef.current, Date.now());
    focusStateRef.current = next;
    setFocusState(next);
  }, []);

  const handleFocusReset = useCallback(() => {
    const next = resetFocusTimer(focusStateRef.current);
    focusStateRef.current = next;
    setFocusState(next);
    setFocusAlertCaption(null);
  }, []);

  const handleFocusSkipPhase = useCallback(() => {
    const res = skipFocusPhase(focusStateRef.current, Date.now());
    focusStateRef.current = res.nextState;
    setFocusState(res.nextState);
    if (res.spokenAlertText) {
      speakFocusAlert(res.spokenAlertText);
    }
  }, [speakFocusAlert]);

  const handleFocusUpdateConfig = useCallback(
    (patch: Partial<FocusConfig>) => {
      const next = updateFocusConfig(focusStateRef.current, patch);
      focusStateRef.current = next;
      setFocusState(next);
      if (!privateMode && typeof window !== 'undefined') {
        try {
          localStorage.setItem('jarvis-focus-config', JSON.stringify(next.config));
        } catch {
          // ignore storage quota errors
        }
      }
    },
    [privateMode]
  );

  const handleFocusChangeLabel = useCallback(
    (label: string, linkedTaskId: string | null) => {
      const next: FocusTimerState = {
        ...focusStateRef.current,
        focusLabel: label,
        linkedTaskId,
      };
      focusStateRef.current = next;
      setFocusState(next);
    },
    []
  );

  if (loading && !authState.checked) {
    return (
      <div className="h-dvh flex flex-col bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
        <TopBar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          onNewSession={() => {}}
          isBusy
        />
        <main className="flex-1 flex items-center justify-center p-6">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Initializing Project Jarvis workspace...
          </p>
        </main>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="h-dvh flex flex-col bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
        <TopBar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          onNewSession={() => {}}
          isBusy
        />
        <OfflineBanner />
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] text-center space-y-4">
            <h1 className="font-display text-lg font-semibold">
              Workspace Unavailable
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {loadError}
            </p>
            <button
              type="button"
              onClick={() => {
                setLoadError(null);
                if (authState.authenticated && authTokenRef.current) {
                  void fetchWorkspace();
                } else {
                  void refreshAuthStatus();
                }
              }}
              className="min-h-[44px] px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium"
            >
              Retry Connection
            </button>
          </div>
        </main>
      </div>
    );
  }

  if (!authState.authenticated) {
    return (
      <AuthGate
        setupRequired={authState.setupRequired}
        source={authState.source}
        isDark={isDark}
        initialRetryAfterSec={authState.lockoutRetryAfterSec}
        onToggleTheme={() => setIsDark((d) => !d)}
        onAuthenticated={(token, source) => {
          authTokenRef.current = token;
          setAuthState({
            checked: true,
            authenticated: true,
            setupRequired: false,
            source,
            lockoutRetryAfterSec: 0,
          });
          void fetchWorkspace();
        }}
      />
    );
  }

  if (loading || !workspace || !activeSession) {
    return (
      <div className="h-dvh flex flex-col bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
        <TopBar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          onNewSession={() => {}}
          onLockWorkspace={() => void handleLockWorkspace()}
          isBusy
        />
        <OfflineBanner />
        <main className="flex-1 flex items-center justify-center p-6">
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Loading Project Jarvis workspace...
          </p>
        </main>
      </div>
    );
  }

  return (
    <div className="h-dvh flex flex-col bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 overflow-hidden">
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onNewSession={() => {
          if (privateMode) {
            setPrivateMessages([]);
            setActiveTab('command');
            return;
          }
          void handleNewSession();
        }}
        onLockWorkspace={() => void handleLockWorkspace()}
        privateMode={privateMode}
        onTogglePrivateMode={handleTogglePrivateMode}
      />
      <OfflineBanner />
      {!privateMode &&
        shouldShowWeeklyBackupReminder({
          lastBackupAt: workspace.lastBackupAt ?? null,
          snoozedUntilMs: backupReminderSnoozedUntilMs,
          nowMs: backupReminderNowMs,
        }) && (
          <BackupReminderBanner
            lastBackupAt={workspace.lastBackupAt ?? null}
            nowMs={backupReminderNowMs}
            onDownloadBackup={handleExportFullBackup}
            onSnooze={handleSnoozeBackupReminder}
          />
        )}

      <main className="flex-1 min-h-0 flex flex-col">
        <ReminderAlertBanner
          activeReminder={activeReminderAlert}
          alertRepeatCount={alertRepeatCount}
          alertPausedForMic={alertPausedForMic}
          missedReminders={missedReminders}
          onSnooze={(id, mins) => handleSnoozeTask(id, mins)}
          onComplete={(id) => handleAcknowledgeReminder(id, 'done')}
          onDismissMissed={(id) => handleAcknowledgeReminder(id, 'dismiss')}
        />

        {activeTab === 'command' && (
          <CommandView
            sessions={workspace.sessions}
            activeSession={activeSession}
            agents={workspace.agents}
            memories={workspace.memories}
            tasks={workspace.tasks}
            pendingActions={workspace.pendingActions ?? []}
            selectedAgentId={selectedAgentId}
            researchMode={researchMode}
            composerRef={composerRef}
            initialComposerDraft={pendingComposerDraft}
            onConsumeInitialComposerDraft={handleConsumeInitialComposerDraft}
            onComposerInputCleared={handleComposerInputCleared}
            fileAttachment={fileAttachment}
            isSending={isSending}
            streamingState={streamingState}
            isConsolidating={isConsolidating}
            consolidateNotice={consolidateNotice}
            chatError={chatError}
            canRetryChat={Boolean(lastFailedChat && chatError)}
            canUseGroqFallback={Boolean(lastFailedChat?.offerGroqFallback && chatError)}
            groqFallbackConfigured={Boolean(lastFailedChat?.groqConfigured)}
            canUseOpenRouterFallback={Boolean(
              lastFailedChat?.offerOpenRouterFallback && chatError && !privateMode
            )}
            openRouterFallbackConfigured={Boolean(lastFailedChat?.openRouterConfigured)}
            openRouterModel={
              lastFailedChat?.openRouterModel ??
              workspace.securitySettings.openRouterModel
            }
            voiceStatus={voice.status}
            listeningElapsedSec={voice.listeningElapsedSec}
            micPermission={voice.micPermission}
            ttsFallbackActive={voice.ttsFallbackActive}
            interimText={voice.interimText}
            pendingVoiceSend={voice.pendingVoiceSend}
            audioLevel={voice.audioLevel}
            voiceError={voice.voiceError}
            voiceWarning={voice.voiceWarning}
            voiceSettings={workspace.voiceSettings}
            isDark={isDark}
            privateMode={privateMode}
            privateMessages={privateMessages}
            onClearPrivateMessages={() => setPrivateMessages([])}
            onSelectSession={(id) => void handleSelectSession(id)}
            onNewSessionMode={(mode) =>
              void handleNewSession(
                mode,
                mode === 'coding'
                  ? 'coding'
                  : mode === 'research'
                    ? 'research'
                    : 'auto'
              )
            }
            onDeleteSession={(id) => void handleDeleteSession(id)}
            onConsolidateSession={(id) => void handleConsolidateSession(id)}
            onSelectAgent={(id) => void handleSelectAgent(id)}
            showFollowUps={workspace.securitySettings.showFollowUps !== false}
            onChangeResearchMode={setResearchMode}
            onAttachFile={handleAttachFile}
            onAttachmentError={handleAttachmentError}
            onSubmitPrompt={(override) => void submitCommand(override)}
            onRetryChat={handleRetryLastChat}
            onRetryWithGroq={handleRetryWithGroq}
            onRetryWithOpenRouter={handleRetryWithOpenRouter}
            onSaveResearchToMemory={(msg) => void handleSaveResearchToMemory(msg)}
            onSaveResearchToTask={(msg) => void handleSaveResearchToTask(msg)}
            onStopStreaming={stopStreaming}
            onApproveAction={handleApproveAction}
            onRejectAction={handleRejectAction}
            onStartDictation={() => void voice.startLiveDictation()}
            onStartAudioCapture={() => void voice.startRecordingFallback()}
            onCancelPendingVoiceSend={voice.cancelPendingVoiceSend}
            onStopVoiceSession={voice.stopVoiceSession}
            onStopListening={voice.stopListening}
            onStopListeningAndSend={voice.stopListeningAndSend}
            onSpeakMessage={(text, agentId) => {
              const agentVoice = workspace.agents.find(
                (a) => a.id === agentId
              )?.voiceName;
              void voice.speak(text, agentVoice ?? workspace.voiceSettings.voiceName, {
                allowWhenSessionStopped: true,
                restartHandsFree: false,
              });
            }}
            onPreviewVoice={() => voice.previewVoice()}
            onStopSpeaking={voice.stopSpeaking}
            onToggleVoiceSettings={(patch) => void handleUpdateVoiceSettings(patch)}
            onToggleTheme={() => setIsDark((d) => !d)}
            onToggleTaskStatus={(task) => void handleToggleTaskStatus(task)}
            onNavigateTab={setActiveTab}
            onDismissWarning={voice.clearVoiceWarning}
            onDismissError={() => {
              setChatError(null);
              const failedFile = lastFailedChat?.fileAttachment;
              const failedUploadId = failedFile?.uploadId;
              if (failedUploadId && failedUploadId !== fileAttachment?.uploadId) {
                releaseLocalAttachment(failedUploadId);
              }
              if (
                failedFile &&
                (failedFile.fileUri || failedFile.geminiFileName) &&
                (failedFile.fileUri !== fileAttachment?.fileUri ||
                  failedFile.geminiFileName !== fileAttachment?.geminiFileName)
              ) {
                void deleteRemoteGeminiFile(authFetch, {
                  geminiFileName: failedFile.geminiFileName,
                  fileUri: failedFile.fileUri,
                  name: failedFile.name,
                }).then((del) => {
                  if (del.warning) setChatError(del.warning);
                });
              }
              setLastFailedChat(null);
              voice.clearVoiceError();
            }}
            pendingReminderDraft={pendingReminderDraft}
            onConfirmReminderDraft={() => void handleConfirmReminderDraft()}
            onCancelReminderDraft={() => {
              setPendingReminderDraft(null);
              setConsolidateNotice('Reminder cancelled before saving.');
            }}
            todaySnapshot={todaySnapshot}
            nudgeSettings={workspace.nudgeSettings}
            activeNudge={activeNudge}
            onSnoozeReminder={handleSnoozeTask}
            onAcknowledgeReminder={handleAcknowledgeReminder}
            onUpdateNudgeSettings={handleUpdateNudgeSettings}
            onDismissNudge={() => setActiveNudge(null)}
            onTurnOffNudgeKind={handleTurnOffNudgeKind}
            onOpenWeeklySummary={() => setWeeklySummaryOpen(true)}
            onQuickCapture={handleQuickCaptureSave}
            onUpdateMemoryContent={(id, content) =>
              handleUpdateMemory(id, { content })
            }
            onDeleteMemoryItem={(id) => handleDeleteMemory(id)}
            onConfirmMemorySuggestion={(sug) => {
              const clampedImp = (Math.min(5, Math.max(1, Math.round(sug.importance))) as 1 | 2 | 3 | 4 | 5);
              if (sug.existingId) {
                return handleUpdateMemory(sug.existingId, {
                  title: sug.title,
                  content: sug.content,
                  tier: sug.tier,
                  category: sug.category,
                  importance: clampedImp,
                  pinned: sug.pinned,
                  tags: sug.tags,
                  allowSensitive: sug.reason === 'sensitive',
                });
              }
              return handleCreateMemory({
                title: sug.title,
                content: sug.content,
                tier: sug.tier,
                category: sug.category,
                importance: clampedImp,
                pinned: sug.pinned,
                tags: sug.tags,
                allowSensitive: sug.reason === 'sensitive',
              });
            }}
            authFetch={authFetch}
          />
        )}

        <Suspense
          fallback={
            <div className="flex items-center justify-center py-16 text-sm text-slate-500 dark:text-slate-400">
              Loading view…
            </div>
          }
        >
        {activeTab === 'focus' && (
          <FocusView
            focusState={focusState}
            tasks={workspace.tasks}
            privateMode={privateMode}
            lastAlertCaption={focusAlertCaption}
            onStart={handleFocusStart}
            onPause={handleFocusPause}
            onReset={handleFocusReset}
            onSkipPhase={handleFocusSkipPhase}
            onUpdateConfig={handleFocusUpdateConfig}
            onChangeLabel={handleFocusChangeLabel}
            onMarkLinkedTaskDone={(task) => void handleToggleTaskStatus(task)}
            onTestSpokenAlert={() => {
              const sample = buildPhaseStartSpeechText(
                focusState.phase,
                focusState.config,
                focusState.focusLabel
              );
              speakFocusAlert(sample);
            }}
          />
        )}

        {activeTab === 'study' && (
          <StudyView
            studyPack={studyPack}
            privateMode={privateMode}
            authFetch={authFetch}
            onGenerateStudyPack={handleGenerateStudyPack}
            onSetStudyPack={setStudyPack}
            onSaveToLibrary={(payload) => handleAddLibraryDocument(payload)}
            onOpenExamPrep={() => {
              void handleSelectAgent('exam_prep');
              setActiveTab('command');
            }}
            onSaveToNotes={(payload) => handleCreateNote(payload)}
            onSaveToMemory={(payload) => handleCreateMemory(payload)}
          />
        )}

        {activeTab === 'memory' && (
          <MemoryView
            memories={workspace.memories}
            privateMode={privateMode}
            onCreateMemory={handleCreateMemory}
            onUpdateMemory={handleUpdateMemory}
            onImportMemories={handleImportMemories}
            onTogglePin={handleToggleMemoryPin}
            onDeleteMemory={async (id) => {
              await handleDeleteMemory(id);
            }}
            onSearchMemories={handleSearchMemories}
          />
        )}

        {activeTab === 'library' && (
          <LibraryView
            documents={libraryDocuments}
            stats={libraryStats}
            privateMode={privateMode}
            loading={libraryLoading}
            authFetch={authFetch}
            onAddDocument={handleAddLibraryDocument}
            onDeleteDocument={handleDeleteLibraryDocument}
            onSearchLibrary={handleSearchLibrary}
            onFetchChunks={handleFetchLibraryChunks}
            onAskInChat={(starter, agentId) => {
              if (agentId) {
                void handleSelectAgent(agentId);
              }
              setPendingComposerDraft(starter);
              setActiveTab('command');
            }}
          />
        )}

        {activeTab === 'agents' && (
          <AgentsView
            agents={workspace.agents}
            agentRuns={workspace.agentRuns ?? []}
            onUpdateAgent={handleUpdateAgent}
            onLaunchAgent={(id) => {
              void handleSelectAgent(id);
            }}
          />
        )}

        {activeTab === 'tasks' && (
          <TasksView
            tasks={workspace.tasks}
            notes={workspace.notes ?? []}
            privateMode={privateMode}
            onCreateTask={handleCreateTask}
            onUpdateTask={handleUpdateTask}
            onSnoozeTask={handleSnoozeTask}
            onToggleTaskStatus={handleToggleTaskStatus}
            onDeleteTask={handleDeleteTask}
            onDeleteTaskExact={handleDeleteTaskExact}
            onCreateNote={handleCreateNote}
            onDeleteNote={handleDeleteNote}
            fetchWithAuth={authFetch}
          />
        )}

        {activeTab === 'routines' && (
          <RoutinesView
            routines={workspace.routines ?? []}
            automationRuns={workspace.automationRuns ?? []}
            privateMode={privateMode}
            planPreviewRoutine={planPreviewRoutine}
            planPreviewTrigger={planPreviewTrigger}
            activeExecution={activeRoutineExecution}
            onSelectPlanPreview={(routine, trigger = 'button') => {
              setPlanPreviewRoutine(routine);
              setPlanPreviewTrigger(trigger);
            }}
            onClosePlanPreview={() => setPlanPreviewRoutine(null)}
            onRunRoutine={handleRunRoutine}
            onStopRoutine={handleStopRoutine}
            onCreateRoutine={handleCreateRoutine}
            onUpdateRoutine={handleUpdateRoutine}
            onDeleteRoutine={handleDeleteRoutine}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            workspace={workspace}
            geminiConfigured={geminiConfigured}
            availableVoices={voice.availableVoices}
            isSpeaking={voice.status === 'speaking'}
            voiceWarning={voice.voiceWarning}
            isDark={isDark}
            privateMode={privateMode}
            timingHistory={timingHistory}
            onToggleTheme={() => setIsDark((d) => !d)}
            onTogglePrivateMode={handleTogglePrivateMode}
            onDeleteAllHistory={handleDeleteAllHistory}
            onResetVoiceSettings={handleResetVoiceSettings}
            onUpdateVoiceSettings={handleUpdateVoiceSettings}
            onPreviewVoice={() => voice.previewVoice()}
            onPreviewSpecificVoice={(v) => voice.previewSpecificVoice(v)}
            onStopSpeaking={voice.stopSpeaking}
            onUpdateSecuritySettings={handleUpdateSecuritySettings}
            onUpdateNudgeSettings={handleUpdateNudgeSettings}
            onApproveAction={handleApproveAction}
            onRejectAction={handleRejectAction}
            onExportFullBackup={handleExportFullBackup}
            onRestoreFullBackup={handleRestoreFullBackup}
            cloudSync={cloudSync}
            authFetch={authFetch}
          />
        )}

        {activeTab === 'health' && (() => {
          const nowForHealth = new Date();
          const allReminders = workspace.tasks.filter((t) => t.kind === 'reminder');
          const pendingRemindersCount = allReminders.filter(
            (r) => r.status !== 'completed'
          ).length;
          const missedRemindersCount = allReminders.filter(
            (r) =>
              r.status !== 'completed' &&
              (Boolean(r.missed) || isReminderMissed(r, nowForHealth))
          ).length;
          return (
            <HealthView
              memoryCount={workspace.memories.length}
              pinnedMemoryCount={workspace.memories.filter((m) => m.pinned).length}
              remindersCount={allReminders.length}
              pendingRemindersCount={pendingRemindersCount}
              missedRemindersCount={missedRemindersCount}
              lastBackupAt={workspace.lastBackupAt ?? null}
              voiceStatus={voice.status}
              micPermission={voice.micPermission}
              availableVoicesCount={voice.availableVoices.length}
              voiceSettings={workspace.voiceSettings}
              privateMode={privateMode}
              clientLastError={clientLastError}
              fetchHealth={fetchHealthSnapshot}
              onExportBackup={handleExportFullBackup}
              onOpenBackupSettings={() => setActiveTab('settings')}
            />
          );
        })()}
        </Suspense>
      </main>

      <MobileNavBar activeTab={activeTab} onSelectTab={setActiveTab} />

      {weeklySummaryOpen && (
        <Suspense fallback={null}>
          <WeeklySummaryModal
            open={weeklySummaryOpen}
            report={weeklyReport}
            onClose={() => setWeeklySummaryOpen(false)}
            onSpeakSummary={(text) => {
              void voice.speak(text, workspace.voiceSettings.voiceName, {
                allowWhenSessionStopped: true,
                restartHandsFree: false,
              });
            }}
            onSendSummaryToChat={() => {
              setWeeklySummaryOpen(false);
              setActiveTab('command');
              void submitCommand('Give me my weekly summary');
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
