import {
  Check,
  Clock,
  Download,
  EyeOff,
  HardDrive,
  Lock,
  Moon,
  Play,
  RefreshCw,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Square,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { CloudSyncCard } from './CloudSyncCard';
import { PWAInstallControl } from './PWAInstallControl';
import type { CloudSyncState } from '../hooks/useCloudSync';
import type { RestoreBackupResult } from '../shared/backupUtils';
import type { AuthFetchFn } from '../utils/chunkedUploader';
import {
  DEFAULT_OPENROUTER_FREE_MODEL,
  isStrictFreeOpenRouterModel,
} from '../shared/providerUtils';
import { computeWorkspaceStats } from '../shared/jarvisLogic';
import {
  clampSpeechPitch,
  clampSpeechRate,
  clampVoiceSilenceWaitSec,
  classifyVoiceGender,
  filterHindiAndEnglishVoices,
  getVoiceStyleDefaults,
  hasMaleHindiVoice,
  isHindiVoice,
  MISSING_MALE_HINDI_VOICE_MESSAGE,
  normalizeVoiceStyle,
  pickSpeechSynthesisVoice,
  VOICE_SILENCE_WAIT_DEFAULT_SEC,
  VOICE_SILENCE_WAIT_MAX_SEC,
  VOICE_SILENCE_WAIT_MIN_SEC,
} from '../shared/voiceUtils';
import {
  formatIstTime24To12,
  MAX_DAILY_NUDGES,
  NUDGE_CATALOG,
  NUDGE_KINDS,
  normalizeNudgeSettings,
} from '../shared/proactiveUtils';
import type {
  NudgeKind,
  NudgeSettings,
  OpenRouterFreeModel,
  PendingAction,
  SecuritySettings,
  TurnTimingMetrics,
  VoiceSettings,
  VoiceStyle,
  WorkspaceState,
} from '../shared/types';

interface SettingsViewProps {
  workspace: WorkspaceState;
  geminiConfigured: boolean;
  availableVoices?: SpeechSynthesisVoice[];
  isSpeaking?: boolean;
  voiceWarning?: string | null;
  isDark: boolean;
  privateMode?: boolean;
  timingHistory?: TurnTimingMetrics[];
  onToggleTheme: () => void;
  onTogglePrivateMode?: () => void;
  onDeleteAllHistory?: () => Promise<boolean>;
  onResetVoiceSettings?: () => Promise<boolean>;
  onUpdateVoiceSettings: (patch: Partial<VoiceSettings>) => Promise<void>;
  onPreviewVoice?: () => void;
  onPreviewSpecificVoice?: (voice: SpeechSynthesisVoice) => void;
  onStopSpeaking?: () => void;
  onUpdateSecuritySettings: (patch: Partial<SecuritySettings>) => Promise<void>;
  onUpdateNudgeSettings?: (
    patch: Partial<Pick<NudgeSettings, 'water' | 'break' | 'sleep' | 'speakAloud'>>
  ) => Promise<void>;
  onApproveAction: (id: string) => Promise<void>;
  onRejectAction: (id: string) => Promise<void>;
  onExportFullBackup?: () => Promise<{
    ok: boolean;
    filename?: string;
    error?: string;
  }>;
  onRestoreFullBackup?: (
    rawBackup: unknown,
    mode: 'merge' | 'replace'
  ) => Promise<{
    ok: boolean;
    summary?: RestoreBackupResult;
    error?: string;
  }>;
  cloudSync?: CloudSyncState;
  authFetch?: AuthFetchFn;
}

export function SettingsView({
  workspace,
  geminiConfigured,
  availableVoices = [],
  isSpeaking = false,
  voiceWarning = null,
  isDark,
  privateMode = false,
  timingHistory = [],
  onToggleTheme,
  onTogglePrivateMode,
  onDeleteAllHistory,
  onResetVoiceSettings,
  onUpdateVoiceSettings,
  onPreviewVoice,
  onPreviewSpecificVoice,
  onStopSpeaking,
  onUpdateSecuritySettings,
  onUpdateNudgeSettings,
  onApproveAction,
  onRejectAction,
  onExportFullBackup,
  onRestoreFullBackup,
  cloudSync,
  authFetch,
}: SettingsViewProps) {
  const [confirmDeleteHistory, setConfirmDeleteHistory] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const [openRouterModels, setOpenRouterModels] = useState<OpenRouterFreeModel[]>([]);
  const [openRouterConfigured, setOpenRouterConfigured] = useState(false);
  const [openRouterLoading, setOpenRouterLoading] = useState(false);
  const [openRouterError, setOpenRouterError] = useState<string | null>(null);
  const [openRouterFetchedAt, setOpenRouterFetchedAt] = useState<string | null>(null);
  const [showDebugTiming, setShowDebugTiming] = useState(false);
  const [voiceListFilter, setVoiceListFilter] = useState<'all' | 'hi' | 'en'>('all');
  const [resettingVoice, setResettingVoice] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [backupStatus, setBackupStatus] = useState<{
    kind: 'ok' | 'error';
    message: string;
  } | null>(null);
  const [migrationChecks, setMigrationChecks] = useState<Record<string, boolean>>({});
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const loadOpenRouterFreeModels = useCallback(
    async (forceRefresh = false) => {
      if (!authFetch) return;
      setOpenRouterLoading(true);
      setOpenRouterError(null);
      try {
        const res = await authFetch(
          `/api/providers/openrouter/models${forceRefresh ? '?refresh=1' : ''}`
        );
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          configured?: boolean;
          models?: OpenRouterFreeModel[];
          fetchedAt?: string | null;
          error?: string;
        };
        if (typeof data.configured === 'boolean') {
          setOpenRouterConfigured(data.configured);
        }
        const safeFreeModels = Array.isArray(data.models)
          ? data.models.filter((m) => isStrictFreeOpenRouterModel(m.id, m.pricing))
          : [];
        setOpenRouterModels(safeFreeModels);
        setOpenRouterFetchedAt(data.fetchedAt ?? null);
        if (data.error) {
          setOpenRouterError(data.error);
        } else if (!res.ok) {
          setOpenRouterError('Could not load OpenRouter :free model list.');
        }
      } catch {
        setOpenRouterError('Network error loading OpenRouter :free models.');
      } finally {
        setOpenRouterLoading(false);
      }
    },
    [authFetch]
  );

  useEffect(() => {
    void loadOpenRouterFreeModels(false);
  }, [loadOpenRouterFreeModels]);
  const stats = computeWorkspaceStats(
    workspace.memories,
    workspace.tasks,
    workspace.agents,
    workspace.notes ?? [],
    workspace.pendingActions ?? [],
    workspace.sessions,
    workspace.agentRuns ?? []
  );

  const pendingApprovals: PendingAction[] = (workspace.pendingActions ?? []).filter(
    (a) => a.status === 'pending'
  );

  const { securitySettings, voiceSettings } = workspace;
  const quickStyle = normalizeVoiceStyle(voiceSettings.voiceStyle);
  const quickRate = clampSpeechRate(
    voiceSettings.speechRate,
    quickStyle === 'tyler' ? 0.9 : 1.0
  );
  const quickVoices = filterHindiAndEnglishVoices(availableVoices);

  const handleRestoreFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onRestoreFullBackup) return;
    if (privateMode) {
      setBackupStatus({
        kind: 'error',
        message: 'Private Mode is ON: workspace backups cannot be restored.',
      });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setBackupStatus({
        kind: 'error',
        message: 'Backup file exceeds the 2 MB limit.',
      });
      return;
    }
    setBackupBusy(true);
    setBackupStatus(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const result = await onRestoreFullBackup(parsed, restoreMode);
      if (!result.ok || !result.summary) {
        setBackupStatus({
          kind: 'error',
          message: result.error || 'Could not restore backup file.',
        });
      } else {
        const s = result.summary;
        const skippedNote =
          s.skippedSensitiveCount > 0
            ? ` Skipped ${s.skippedSensitiveCount} item(s) blocked by the sensitive data guard.`
            : '';
        setBackupStatus({
          kind: 'ok',
          message: `Backup restored (${restoreMode}): ${s.memoriesAdded} memories, ${s.tasksAdded} tasks/reminders, ${s.notesAdded} notes, ${s.routinesAdded} custom routines${
            s.settingsRestored ? ', and settings' : ''
          }.${skippedNote}`,
        });
      }
    } catch {
      setBackupStatus({
        kind: 'error',
        message: 'Could not read that file. Make sure it is a valid JSON backup from Project Jarvis.',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <section
      aria-label="Settings, Security, and Usage"
      className="flex-1 min-h-0 overflow-y-auto px-4 md:px-8 py-6"
    >
      <div className="max-w-5xl mx-auto space-y-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">
              System Settings & Usage
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Inspect real workspace usage metrics, security approval guardrails, voice options, and quick usage tips.
            </p>
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-2 transition-colors"
          >
            {isDark ? (
              <>
                <Sun className="w-4 h-4 text-amber-400" aria-hidden="true" />
                <span>Switch to Light Mode</span>
              </>
            ) : (
              <>
                <Moon className="w-4 h-4 text-blue-600" aria-hidden="true" />
                <span>Switch to Dark Mode</span>
              </>
            )}
          </button>
        </div>

        {/* Quick Settings: Persona, Voice, Speed, Auto-send, Hands-free, Private Mode */}
        <section
          aria-label="Quick Settings"
          data-testid="quick-settings-card"
          className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                Quick Settings
              </h2>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Persona, voice, speed, auto-send, hands-free &amp; Private Mode
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="quick-persona"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Persona
              </label>
              <select
                id="quick-persona"
                value={quickStyle}
                onChange={(e) => {
                  const nextStyle = e.target.value as VoiceStyle;
                  const preset = getVoiceStyleDefaults(nextStyle);
                  void onUpdateVoiceSettings({
                    voiceStyle: preset.voiceStyle,
                    speechPitch: preset.speechPitch,
                    speechRate: preset.speechRate,
                    voiceName: preset.geminiVoiceName,
                  });
                }}
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="friendly">Friendly (Default — Close Friend)</option>
                <option value="professional">Professional (Clean, Formal)</option>
                <option value="tyler">Tyler (Calm, Deep, Blunt)</option>
                <option value="default">Standard (Neutral)</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="quick-voice"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Voice
              </label>
              <select
                id="quick-voice"
                value={(voiceSettings.browserVoiceName ?? '').trim()}
                onChange={(e) => {
                  const nextName = e.target.value;
                  if (!nextName) {
                    void onUpdateVoiceSettings({
                      browserVoiceName: '',
                      browserVoiceLang: '',
                      browserVoiceURI: '',
                    });
                    return;
                  }
                  const chosen = availableVoices.find((v) => v.name === nextName);
                  void onUpdateVoiceSettings({
                    browserVoiceName: nextName,
                    browserVoiceLang: chosen?.lang ?? '',
                    browserVoiceURI: chosen?.voiceURI || nextName,
                  });
                }}
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="">Auto (matches persona &amp; language)</option>
                {quickVoices.map((voice) => (
                  <option key={`quick-${voice.name}-${voice.lang}`} value={voice.name}>
                    {voice.name} ({voice.lang})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <label
                  htmlFor="quick-speed"
                  className="font-medium text-slate-700 dark:text-slate-300"
                >
                  Speaking Speed
                </label>
                <span className="font-mono tabular-nums text-slate-900 dark:text-white">
                  {quickRate.toFixed(2)}x
                </span>
              </div>
              <div className="min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] flex items-center">
                <input
                  id="quick-speed"
                  type="range"
                  min="0.7"
                  max="1.5"
                  step="0.05"
                  value={quickRate}
                  onChange={(e) =>
                    void onUpdateVoiceSettings({
                      speechRate: clampSpeechRate(Number(e.target.value), quickRate),
                    })
                  }
                  className="w-full accent-blue-600 cursor-pointer"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <label
                  htmlFor="quick-silence-wait"
                  className="font-medium text-slate-700 dark:text-slate-300"
                >
                  Mic Wait After Silence
                </label>
                <span
                  data-testid="quick-silence-wait-value"
                  className="font-mono tabular-nums text-slate-900 dark:text-white"
                >
                  {clampVoiceSilenceWaitSec(
                    voiceSettings.silenceWaitSec,
                    VOICE_SILENCE_WAIT_DEFAULT_SEC
                  )}
                  s
                </span>
              </div>
              <div className="min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] flex items-center">
                <input
                  id="quick-silence-wait"
                  aria-label="Mic wait time after silence (seconds)"
                  type="range"
                  min={VOICE_SILENCE_WAIT_MIN_SEC}
                  max={VOICE_SILENCE_WAIT_MAX_SEC}
                  step="1"
                  value={clampVoiceSilenceWaitSec(
                    voiceSettings.silenceWaitSec,
                    VOICE_SILENCE_WAIT_DEFAULT_SEC
                  )}
                  onChange={(e) =>
                    void onUpdateVoiceSettings({
                      silenceWaitSec: clampVoiceSilenceWaitSec(
                        Number(e.target.value),
                        VOICE_SILENCE_WAIT_DEFAULT_SEC
                      ),
                    })
                  }
                  className="w-full accent-blue-600 cursor-pointer"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              role="switch"
              aria-checked={voiceSettings.autoSendVoice}
              onClick={() =>
                void onUpdateVoiceSettings({ autoSendVoice: !voiceSettings.autoSendVoice })
              }
              className={`min-h-[42px] px-3.5 py-2 rounded-xl border text-xs font-medium transition-colors ${
                voiceSettings.autoSendVoice
                  ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                  : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
              }`}
            >
              Auto-send: {voiceSettings.autoSendVoice ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={voiceSettings.handsFreeMode}
              onClick={() => {
                const next = !voiceSettings.handsFreeMode;
                void onUpdateVoiceSettings({
                  handsFreeMode: next,
                  ...(next ? { autoSendVoice: true } : {}),
                });
              }}
              className={`min-h-[42px] px-3.5 py-2 rounded-xl border text-xs font-medium transition-colors ${
                voiceSettings.handsFreeMode
                  ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                  : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
              }`}
            >
              Hands-free: {voiceSettings.handsFreeMode ? 'ON' : 'OFF'}
            </button>

            {onTogglePrivateMode && (
              <button
                type="button"
                role="switch"
                aria-checked={privateMode}
                onClick={onTogglePrivateMode}
                className={`min-h-[42px] px-3.5 py-2 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                  privateMode
                    ? 'border-purple-500/50 bg-purple-500/15 text-purple-700 dark:text-purple-200'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Private Mode: {privateMode ? 'ON' : 'OFF'}</span>
              </button>
            )}
          </div>
        </section>

        {/* Optional Gentle Nudges (In-App Daily Care) */}
        {(() => {
          const normalizedNudges = normalizeNudgeSettings(workspace.nudgeSettings);
          const usedToday = normalizedNudges.firedTodayCount ?? 0;
          return (
            <section
              aria-label="Optional Gentle Nudges"
              data-testid="settings-nudges-card"
              className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                    Gentle Nudges (In-App Only)
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    Optional water, break, and sleep nudges that only trigger while the app is open. Never more than {MAX_DAILY_NUDGES} per IST day.
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Shown today: {usedToday}/{MAX_DAILY_NUDGES}
                </span>
              </div>

              {privateMode && (
                <div className="px-3 py-2 rounded-xl border border-purple-500/35 bg-purple-500/10 text-xs text-purple-800 dark:text-purple-200">
                  Private Mode is ON: gentle nudge settings cannot be changed until you turn Private Mode off.
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {NUDGE_KINDS.map((kind: NudgeKind) => {
                  const pref = normalizedNudges[kind];
                  const meta = NUDGE_CATALOG[kind];
                  return (
                    <div
                      key={kind}
                      className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0E131D] space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-medium text-slate-900 dark:text-white">
                            {meta.label}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {meta.description}
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={pref.enabled}
                          aria-label={`Settings toggle ${meta.label} nudge`}
                          disabled={privateMode || !onUpdateNudgeSettings}
                          onClick={() =>
                            void onUpdateNudgeSettings?.({
                              [kind]: { ...pref, enabled: !pref.enabled },
                            })
                          }
                          className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold shrink-0 disabled:opacity-40 ${
                            pref.enabled
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {pref.enabled ? 'ON' : 'OFF'}
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-slate-600 dark:text-slate-300">
                          {formatIstTime24To12(pref.timeIst)}
                        </span>
                        <input
                          type="time"
                          aria-label={`${meta.label} nudge time IST in Settings`}
                          value={pref.timeIst}
                          disabled={privateMode || !onUpdateNudgeSettings}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(val)) {
                              void onUpdateNudgeSettings?.({
                                [kind]: { ...pref, timeIst: val },
                              });
                            }
                          }}
                          className="min-h-[38px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] font-mono text-xs text-slate-900 dark:text-white disabled:opacity-40"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-xs text-slate-600 dark:text-slate-400">
                  Spoken alert when nudge triggers (when mic is idle)
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(normalizedNudges.speakAloud)}
                  disabled={privateMode || !onUpdateNudgeSettings}
                  onClick={() =>
                    void onUpdateNudgeSettings?.({
                      speakAloud: !normalizedNudges.speakAloud,
                    })
                  }
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-xl border text-xs font-medium disabled:opacity-40 ${
                    normalizedNudges.speakAloud
                      ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                      : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Speak Nudges: {normalizedNudges.speakAloud ? 'ON' : 'OFF'}
                </button>
              </div>
            </section>
          );
        })()}

        {cloudSync && (
          <CloudSyncCard cloudSync={cloudSync} privateMode={privateMode} />
        )}

        {/* One-Click Full Backup & Restore */}
        <section
          aria-label="Full Backup and Restore"
          data-testid="backup-restore-card"
          className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <HardDrive className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                  Full Backup &amp; Restore
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  One-click export and restore for memories, tasks, reminders, routines, and settings. Never includes API keys or passcode.
                </p>
              </div>
            </div>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              Last backup:{' '}
              {workspace.lastBackupAt
                ? new Date(workspace.lastBackupAt).toLocaleString()
                : 'Never'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {onExportFullBackup && (
              <button
                type="button"
                disabled={backupBusy}
                onClick={async () => {
                  setBackupBusy(true);
                  setBackupStatus(null);
                  const res = await onExportFullBackup();
                  setBackupBusy(false);
                  setBackupStatus(
                    res.ok
                      ? {
                          kind: 'ok',
                          message: `Full backup downloaded${
                            res.filename ? ` (${res.filename})` : ''
                          }. API keys and passcode are never included.`,
                        }
                      : {
                          kind: 'error',
                          message: res.error || 'Could not export full backup.',
                        }
                  );
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-2"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>{backupBusy ? 'Working...' : 'Download Full Backup (.json)'}</span>
              </button>
            )}

            {onRestoreFullBackup && (
              <>
                <input
                  ref={restoreInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={(e) => void handleRestoreFileChange(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={backupBusy || privateMode}
                  onClick={() => restoreInputRef.current?.click()}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 disabled:opacity-50 text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-2"
                >
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  <span>Restore from Backup (.json)</span>
                </button>

                <div className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="restore-mode"
                      checked={restoreMode === 'merge'}
                      onChange={() => setRestoreMode('merge')}
                      className="accent-blue-600"
                    />
                    Merge
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="restore-mode"
                      checked={restoreMode === 'replace'}
                      onChange={() => setRestoreMode('replace')}
                      className="accent-blue-600"
                    />
                    Replace existing
                  </label>
                </div>
              </>
            )}
          </div>

          {backupStatus && (
            <div
              role={backupStatus.kind === 'error' ? 'alert' : 'status'}
              data-testid="backup-status-banner"
              className={`px-3.5 py-2.5 rounded-xl border text-xs ${
                backupStatus.kind === 'error'
                  ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                  : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {backupStatus.message}
            </div>
          )}
        </section>

        {/* Real Usage & Free-Tier Model Telemetry */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Workspace Usage & Service Info
            </h2>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              Server-side Gemini Key: {geminiConfigured ? 'Configured' : 'Not configured'} · Free-tier models
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
              <div className="text-xs text-slate-500 dark:text-slate-400">Agent Runs</div>
              <div className="font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-white mt-1">
                {stats.totalAgentRuns}
              </div>
            </div>
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
              <div className="text-xs text-slate-500 dark:text-slate-400">Avg Latency</div>
              <div className="font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-white mt-1">
                {stats.avgDurationMs > 0 ? `${stats.avgDurationMs} ms` : '—'}
              </div>
            </div>
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
              <div className="text-xs text-slate-500 dark:text-slate-400">Tools Executed</div>
              <div className="font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-white mt-1">
                {stats.totalToolsExecuted}
              </div>
            </div>
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
              <div className="text-xs text-slate-500 dark:text-slate-400">Memories</div>
              <div className="font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-white mt-1">
                {stats.totalMemories}
              </div>
            </div>
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
              <div className="text-xs text-slate-500 dark:text-slate-400">Open Tasks</div>
              <div className="font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-white mt-1">
                {stats.openTasks}
              </div>
            </div>
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]">
              <div className="text-xs text-slate-500 dark:text-slate-400">Saved Notes</div>
              <div className="font-display text-2xl font-semibold tabular-nums text-slate-900 dark:text-white mt-1">
                {stats.totalNotes}
              </div>
            </div>
          </div>

          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] text-xs text-slate-600 dark:text-slate-300 grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <div className="font-medium text-slate-900 dark:text-slate-100">
                Fast & Complex Reasoning Models
              </div>
              <div className="font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                gemini-3.5-flash-lite (default) · gemini-4-hydrogen (complex)
              </div>
            </div>
            <div>
              <div className="font-medium text-slate-900 dark:text-slate-100">
                Voice Synthesis & Transcription
              </div>
              <div className="font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                gemini-3.8-flash-lite-tts · gemini-3.5-transcribe
              </div>
            </div>
            <div>
              <div className="font-medium text-slate-900 dark:text-slate-100">
                Conversation History
              </div>
              <div className="font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                {stats.totalSessions} threads · {stats.totalMessages} turns persisted
              </div>
            </div>
          </div>
        </div>

        {/* Security & Permission Guardrails */}
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4">
          <div className="flex items-center gap-2">
            <Shield className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Security & Action Guardrails
            </h2>
          </div>

          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            <div className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Require explicit approval before external outbound actions
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Agents can draft emails or external notifications, but never send outbound messages without your click.
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs font-mono text-emerald-700 dark:text-emerald-300 shrink-0">
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                Always Enforced
              </span>
            </div>

            <div className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Arbitrary shell command execution & client API key access
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Shell tools are blocked and Gemini credentials stay exclusively inside the server runtime.
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-600 dark:text-slate-400 shrink-0">
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                Strictly Blocked
              </span>
            </div>

            <div className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Require approval before agents save new preferences
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  When enabled, agent-proposed memory writes wait in the Approval Queue until you approve them.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={securitySettings.requireMemoryApproval}
                onClick={() =>
                  void onUpdateSecuritySettings({
                    requireMemoryApproval: !securitySettings.requireMemoryApproval,
                  })
                }
                className={`min-h-[38px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  securitySettings.requireMemoryApproval
                    ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                {securitySettings.requireMemoryApproval ? 'Approval Required' : 'Auto-Save Enabled'}
              </button>
            </div>

            <div className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Allow Google Search web grounding
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Controls whether web-enabled agents can fetch live Google Search citations during responses.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={securitySettings.allowWebGrounding}
                onClick={() =>
                  void onUpdateSecuritySettings({
                    allowWebGrounding: !securitySettings.allowWebGrounding,
                  })
                }
                className={`min-h-[38px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  securitySettings.allowWebGrounding
                    ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                {securitySettings.allowWebGrounding ? 'Allowed' : 'Disabled'}
              </button>
            </div>

            <div className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Lite mode (flash-lite only)
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  When ON, all AI calls use the lighter gemini-3.5-flash-lite model only to reduce free-tier quota usage.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                data-testid="lite-mode-switch"
                aria-checked={Boolean(securitySettings.liteMode)}
                onClick={() =>
                  void onUpdateSecuritySettings({
                    liteMode: !securitySettings.liteMode,
                  })
                }
                className={`min-h-[38px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  securitySettings.liteMode
                    ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                {securitySettings.liteMode ? 'Lite ON' : 'Lite OFF'}
              </button>
            </div>

            <div className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Related follow-up suggestions
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Show 2–3 tappable same-topic follow-up buttons after answers (generated in the same AI call to save quota).
                </p>
              </div>
              <button
                type="button"
                role="switch"
                data-testid="follow-ups-switch"
                aria-checked={securitySettings.showFollowUps !== false}
                onClick={() =>
                  void onUpdateSecuritySettings({
                    showFollowUps: securitySettings.showFollowUps === false,
                  })
                }
                className={`min-h-[38px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  securitySettings.showFollowUps !== false
                    ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                {securitySettings.showFollowUps !== false ? 'Shown' : 'Hidden'}
              </button>
            </div>

            <div className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Share chat history across agents
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  Off by default: each agent keeps its own separate chat list and context. Saved personal memory stays shared.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                data-testid="cross-agent-context-switch"
                aria-checked={Boolean(securitySettings.shareCrossAgentContext)}
                onClick={() =>
                  void onUpdateSecuritySettings({
                    shareCrossAgentContext: !securitySettings.shareCrossAgentContext,
                  })
                }
                className={`min-h-[38px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  securitySettings.shareCrossAgentContext
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                {securitySettings.shareCrossAgentContext ? 'Shared' : 'Isolated'}
              </button>
            </div>

            <div className="py-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Automatic Groq fallback
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                  OFF by default: when Gemini hits quota, rate limit, timeout, or outage, Jarvis offers a Groq button instead of switching automatically. Groq only ever receives the current chat text (never saved memories, files, attachments, live search, or Private Mode context).
                </p>
              </div>
              <button
                type="button"
                role="switch"
                data-testid="auto-groq-fallback-switch"
                aria-checked={Boolean(securitySettings.autoGroqFallback)}
                onClick={() =>
                  void onUpdateSecuritySettings({
                    autoGroqFallback: !securitySettings.autoGroqFallback,
                  })
                }
                className={`min-h-[38px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  securitySettings.autoGroqFallback
                    ? 'border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                {securitySettings.autoGroqFallback ? 'Auto ON' : 'Manual (OFF)'}
              </button>
            </div>

            <div className="py-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100 inline-flex items-center gap-2">
                    <span>OpenRouter (:free models only)</span>
                    <span
                      data-testid="openrouter-status-badge"
                      className={`px-1.5 py-0.5 rounded border text-[11px] font-medium ${
                        openRouterConfigured
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {openRouterConfigured
                        ? 'Key Configured'
                        : 'Set OPENROUTER_API_KEY'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    Pick any model ending in <code className="font-mono">:free</code> loaded from OpenRouter. Paid models are strictly blocked. Saved memories, uploaded files, and Private Mode sessions are never sent to OpenRouter.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="refresh-openrouter-models-button"
                  onClick={() => void loadOpenRouterFreeModels(true)}
                  disabled={openRouterLoading || !authFetch}
                  className="min-h-[34px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:border-violet-500/60 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${openRouterLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>
                    {openRouterLoading ? 'Loading...' : 'Refresh :free list'}
                  </span>
                </button>
              </div>

              {(() => {
                const currentSelected = isStrictFreeOpenRouterModel(
                  securitySettings.openRouterModel
                )
                  ? String(securitySettings.openRouterModel).trim()
                  : DEFAULT_OPENROUTER_FREE_MODEL;
                const optionModels = openRouterModels.some(
                  (m) => m.id === currentSelected
                )
                  ? openRouterModels
                  : [
                      {
                        id: currentSelected,
                        name: `${currentSelected} (saved)`,
                        contextLength: null,
                        pricing: { prompt: '0', completion: '0' },
                      },
                      ...openRouterModels,
                    ];
                return (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="openrouter-free-model-select"
                      className="sr-only"
                    >
                      OpenRouter free model
                    </label>
                    <select
                      id="openrouter-free-model-select"
                      data-testid="openrouter-free-model-select"
                      value={currentSelected}
                      onChange={(e) => {
                        const chosen = e.target.value;
                        if (!isStrictFreeOpenRouterModel(chosen)) return;
                        void onUpdateSecuritySettings({ openRouterModel: chosen });
                        setSettingsNotice(`OpenRouter :free model set to ${chosen}`);
                      }}
                      className="w-full min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0d121a] text-xs font-mono text-slate-800 dark:text-slate-100"
                    >
                      {optionModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} — {m.id}
                          {m.contextLength
                            ? ` (${Math.round(m.contextLength / 1000)}K ctx)`
                            : ''}
                        </option>
                      ))}
                    </select>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>
                        Loaded {openRouterModels.length} strict{' '}
                        <code className="font-mono">:free</code> model
                        {openRouterModels.length === 1 ? '' : 's'}
                        {openRouterFetchedAt
                          ? ` · Updated ${new Date(openRouterFetchedAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`
                          : ''}
                      </span>
                      {openRouterError && (
                        <span className="text-amber-700 dark:text-amber-300">
                          {openRouterError}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>

            {onTogglePrivateMode && (
              <div className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5">
                    <EyeOff className="w-4 h-4 text-purple-500" aria-hidden="true" />
                    <span>Private Mode (Incognito Session)</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    Nothing is saved to memory, tasks, notes, or chat history — including voice transcripts.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={privateMode}
                  onClick={onTogglePrivateMode}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    privateMode
                      ? 'border-purple-500/50 bg-purple-500/15 text-purple-700 dark:text-purple-200'
                      : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {privateMode ? 'Private ON' : 'Private OFF'}
                </button>
              </div>
            )}

            {onDeleteAllHistory && (
              <div className="py-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      Delete all chat history
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      Permanently clears all saved conversation threads and agent run logs from storage. Memories and tasks stay intact.
                    </p>
                  </div>
                  {!confirmDeleteHistory && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteHistory(true)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-500/10 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Delete all chat history</span>
                    </button>
                  )}
                </div>

                {confirmDeleteHistory && (
                  <div
                    data-testid="confirm-delete-history-box"
                    className="p-3 rounded-xl border border-red-500/40 bg-red-500/10 text-xs flex flex-wrap items-center justify-between gap-3"
                  >
                    <span className="text-red-800 dark:text-red-200">
                      Are you sure? This permanently deletes every saved chat thread from disk.
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={historyBusy}
                        onClick={async () => {
                          setHistoryBusy(true);
                          const ok = await onDeleteAllHistory();
                          setHistoryBusy(false);
                          setConfirmDeleteHistory(false);
                          setSettingsNotice(
                            ok
                              ? 'All chat history was permanently deleted from storage.'
                              : 'Could not delete chat history. Please try again.'
                          );
                        }}
                        className="min-h-[34px] px-3.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-medium"
                      >
                        {historyBusy ? 'Deleting...' : 'Confirm Delete All'}
                      </button>
                      <button
                        type="button"
                        disabled={historyBusy}
                        onClick={() => setConfirmDeleteHistory(false)}
                        className="min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {settingsNotice && (
            <div
              role="status"
              data-testid="settings-notice"
              className="px-3.5 py-2.5 rounded-xl border border-blue-500/30 bg-blue-500/10 text-xs text-blue-700 dark:text-blue-300 flex items-center justify-between gap-2"
            >
              <span>{settingsNotice}</span>
              <button
                type="button"
                onClick={() => setSettingsNotice(null)}
                className="font-medium underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>

        {/* Pending Approval Queue */}
        {pendingApprovals.length > 0 && (
          <div className="p-5 rounded-2xl border border-amber-500/40 bg-amber-500/5 space-y-3">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Pending Approval Queue ({pendingApprovals.length})
            </h2>
            <div className="space-y-3">
              {pendingApprovals.map((act) => (
                <div
                  key={act.id}
                  className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {act.title}
                    </div>
                    <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      Target: {act.target} · Agent: {act.requestedByAgent}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      {act.summary}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void onApproveAction(act.id)}
                      className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void onRejectAction(act.id)}
                      className="min-h-[40px] px-3.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:text-red-600 inline-flex items-center gap-1.5"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Reject</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Voice Engine Preferences */}
        {(() => {
          const activeStyle = normalizeVoiceStyle(voiceSettings.voiceStyle);
          const activePitch = clampSpeechPitch(
            voiceSettings.speechPitch,
            activeStyle === 'tyler' ? 0.7 : 1.0
          );
          const activeRate = clampSpeechRate(
            voiceSettings.speechRate,
            activeStyle === 'tyler' ? 0.9 : 1.0
          );
          const hiAndEnVoices = filterHindiAndEnglishVoices(availableVoices);
          const visibleVoices = hiAndEnVoices.filter((v) => {
            if (voiceListFilter === 'hi') return isHindiVoice(v);
            if (voiceListFilter === 'en') return !isHindiVoice(v);
            return true;
          });
          const savedVoiceName = (voiceSettings.browserVoiceName ?? '').trim();
          const savedVoiceSelection =
            savedVoiceName && availableVoices.length > 0
              ? pickSpeechSynthesisVoice(
                  availableVoices,
                  voiceSettings.browserVoiceLang || 'en-IN',
                  voiceSettings.browserVoiceURI,
                  activeStyle,
                  {
                    savedVoiceName,
                    savedVoiceLang: voiceSettings.browserVoiceLang,
                  }
                )
              : null;
          const missingSavedVoiceNotice =
            savedVoiceSelection?.missingSavedVoice
              ? savedVoiceSelection.missingSavedVoiceNotice ?? null
              : null;
          const showMissingMaleHindiNotice =
            activeStyle === 'tyler' &&
            !savedVoiceName &&
            (Boolean(voiceWarning) ||
              (availableVoices.length > 0 && !hasMaleHindiVoice(availableVoices)));

          return (
            <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                    Voice Input & Output Preferences
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                    Select a Voice style preset, pick browser voices, and fine-tune pitch and speaking speed.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {onPreviewVoice && (
                    <button
                      type="button"
                      onClick={onPreviewVoice}
                      aria-label="Preview voice"
                      className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                      <span>Preview</span>
                    </button>
                  )}
                  {isSpeaking && onStopSpeaking && (
                    <button
                      type="button"
                      onClick={onStopSpeaking}
                      aria-label="Stop preview speaking"
                      className="min-h-[40px] px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                      <span>Stop</span>
                    </button>
                  )}
                  {onResetVoiceSettings && (
                    <button
                      type="button"
                      disabled={resettingVoice}
                      onClick={async () => {
                        setResettingVoice(true);
                        const ok = await onResetVoiceSettings();
                        setResettingVoice(false);
                        setSettingsNotice(
                          ok
                            ? 'Voice settings reset to defaults.'
                            : 'Could not reset voice settings. Please try again.'
                        );
                      }}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-slate-500 text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Reset voice settings</span>
                    </button>
                  )}
                </div>
              </div>

              {missingSavedVoiceNotice && (
                <div
                  data-testid="missing-saved-voice-notice"
                  role="status"
                  className="px-3.5 py-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2"
                >
                  <span>{missingSavedVoiceNotice}</span>
                  <button
                    type="button"
                    onClick={() =>
                      void onUpdateVoiceSettings({
                        browserVoiceName: '',
                        browserVoiceLang: '',
                        browserVoiceURI: '',
                      })
                    }
                    className="font-medium underline shrink-0"
                  >
                    Switch to Auto
                  </button>
                </div>
              )}

              {showMissingMaleHindiNotice && (
                <div
                  data-testid="missing-male-hindi-notice"
                  role="status"
                  className="px-3.5 py-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200"
                >
                  {voiceWarning || MISSING_MALE_HINDI_VOICE_MESSAGE}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label
                    htmlFor="settings-voice-style"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Voice style
                  </label>
                  <select
                    id="settings-voice-style"
                    aria-label="Voice style"
                    value={activeStyle}
                    onChange={(e) => {
                      const nextStyle = e.target.value as VoiceStyle;
                      const preset = getVoiceStyleDefaults(nextStyle);
                      void onUpdateVoiceSettings({
                        voiceStyle: preset.voiceStyle,
                        speechPitch: preset.speechPitch,
                        speechRate: preset.speechRate,
                        voiceName: preset.geminiVoiceName,
                      });
                    }}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                  >
                    <option value="friendly">Friendly (Default — Close Friend)</option>
                    <option value="professional">Professional (Clean, Formal)</option>
                    <option value="tyler">Tyler (Calm, Blunt, Deep)</option>
                    <option value="default">Standard (Neutral)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="settings-tts-engine"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Speech Engine
                  </label>
                  <select
                    id="settings-tts-engine"
                    value={voiceSettings.ttsEngine}
                    onChange={(e) =>
                      void onUpdateVoiceSettings({
                        ttsEngine: e.target.value as VoiceSettings['ttsEngine'],
                      })
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                  >
                    <option value="browser">Browser Web Speech API (Free, No Key)</option>
                    <option value="gemini">Gemini TTS (Server)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="settings-voice-language"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Voice Language
                  </label>
                  <select
                    id="settings-voice-language"
                    value={voiceSettings.recognitionLang ?? 'bilingual'}
                    onChange={(e) =>
                      void onUpdateVoiceSettings({
                        recognitionLang: e.target.value as VoiceSettings['recognitionLang'],
                      })
                    }
                    className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                  >
                    <option value="bilingual">Hindi + English (Auto)</option>
                    <option value="en-IN">English (India)</option>
                    <option value="en-US">English (US)</option>
                    <option value="hi-IN">Hindi (हिन्दी)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="settings-browser-voice"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Saved Speech Voice
                  </label>
                  <select
                    id="settings-browser-voice"
                    aria-label="Saved speech voice"
                    value={savedVoiceName}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      if (!nextName) {
                        void onUpdateVoiceSettings({
                          browserVoiceName: '',
                          browserVoiceLang: '',
                          browserVoiceURI: '',
                        });
                        return;
                      }
                      const chosen = availableVoices.find((v) => v.name === nextName);
                      void onUpdateVoiceSettings({
                        browserVoiceName: nextName,
                        browserVoiceLang: chosen?.lang ?? '',
                        browserVoiceURI: chosen?.voiceURI || nextName,
                      });
                    }}
                    className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                  >
                    <option value="">
                      {activeStyle === 'tyler'
                        ? 'Auto (Deepest Male hi-IN / English)'
                        : 'Auto (Hindi hi-IN / English en-IN)'}
                    </option>
                    {savedVoiceName &&
                      !hiAndEnVoices.some((v) => v.name === savedVoiceName) && (
                        <option value={savedVoiceName}>
                          {savedVoiceName} (Missing on this device)
                        </option>
                      )}
                    {hiAndEnVoices.map((voice) => (
                      <option key={`${voice.name}-${voice.lang}`} value={voice.name}>
                        {voice.name} ({voice.lang})
                      </option>
                    ))}
                  </select>
                  {availableVoices.length === 0 && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                      No browser voices detected yet. Check Android/Chrome TTS settings.
                    </p>
                  )}
                </div>
              </div>

              {/* Interactive Hindi (hi-IN) & English Voice Directory with Per-Voice Preview */}
              <div
                data-testid="available-voices-panel"
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E131D] space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      Available Hindi (hi-IN) &amp; English Voices ({hiAndEnVoices.length})
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {savedVoiceName
                        ? `Manually selected: ${savedVoiceName} (always overrides preset).`
                        : activeStyle === 'tyler'
                          ? 'Auto mode: Tyler preset picks the deepest male-sounding voice available. Select any voice below to override.'
                          : 'Auto mode: matches reply language. Preview and pick any voice below to lock it in.'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'hi', label: 'Hindi (hi-IN)' },
                        { id: 'en', label: 'English' },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setVoiceListFilter(tab.id)}
                        aria-pressed={voiceListFilter === tab.id}
                        className={`min-h-[32px] px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                          voiceListFilter === tab.id
                            ? 'border-blue-600/50 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                            : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                    {savedVoiceName && (
                      <button
                        type="button"
                        onClick={() =>
                          void onUpdateVoiceSettings({
                            browserVoiceName: '',
                            browserVoiceLang: '',
                            browserVoiceURI: '',
                          })
                        }
                        className="min-h-[32px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-blue-500/60"
                      >
                        Use Auto
                      </button>
                    )}
                  </div>
                </div>

                {visibleVoices.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                    {availableVoices.length === 0
                      ? 'No Hindi or English browser voices loaded yet. Install voices in Android/Chrome Text-to-speech settings and reload.'
                      : 'No voices match this language filter on this device.'}
                  </p>
                ) : (
                  <div
                    data-testid="available-voices-list"
                    className="max-h-64 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822]"
                  >
                    {visibleVoices.map((voice) => {
                      const isSelected = savedVoiceName === voice.name;
                      const gender = classifyVoiceGender(voice);
                      return (
                        <div
                          key={`${voice.name}::${voice.lang}::${voice.voiceURI ?? ''}`}
                          className={`px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 ${
                            isSelected ? 'bg-blue-50/70 dark:bg-blue-950/25' : ''
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`text-xs truncate ${
                                  isSelected
                                    ? 'font-semibold text-blue-700 dark:text-blue-300'
                                    : 'font-medium text-slate-900 dark:text-slate-100'
                                }`}
                              >
                                {voice.name}
                              </span>
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                                {voice.lang}
                              </span>
                              {gender === 'male' && (
                                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                                  Male
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {onPreviewSpecificVoice && (
                              <button
                                type="button"
                                onClick={() => onPreviewSpecificVoice(voice)}
                                aria-label={`Preview ${voice.name}`}
                                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 transition-colors"
                              >
                                <Play className="w-3 h-3 fill-current" aria-hidden="true" />
                                <span>Preview</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                void onUpdateVoiceSettings({
                                  browserVoiceName: voice.name,
                                  browserVoiceLang: voice.lang,
                                  browserVoiceURI: voice.voiceURI || voice.name,
                                })
                              }
                              aria-label={`Select ${voice.name}`}
                              aria-pressed={isSelected}
                              className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1 transition-colors ${
                                isSelected
                                  ? 'bg-blue-600 text-white'
                                  : 'border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              {isSelected && <Check className="w-3 h-3" aria-hidden="true" />}
                              <span>{isSelected ? 'Selected' : 'Select'}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E131D] space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <label
                      htmlFor="settings-speech-pitch"
                      className="font-medium text-slate-700 dark:text-slate-300"
                    >
                      Voice Pitch
                    </label>
                    <span
                      data-testid="settings-pitch-value"
                      className="font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    >
                      {activePitch.toFixed(2)}
                    </span>
                  </div>
                  <input
                    id="settings-speech-pitch"
                    aria-label="Voice pitch"
                    type="range"
                    min="0.5"
                    max="1.5"
                    step="0.05"
                    value={activePitch}
                    onChange={(e) =>
                      void onUpdateVoiceSettings({
                        speechPitch: clampSpeechPitch(Number(e.target.value), activePitch),
                      })
                    }
                    className="w-full accent-blue-600 cursor-pointer"
                  />
                  <div className="flex justify-between text-[11px] font-mono text-slate-500">
                    <span>0.50 (Deep)</span>
                    <span>1.00</span>
                    <span>1.50 (High)</span>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E131D] space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <label
                      htmlFor="settings-speech-rate"
                      className="font-medium text-slate-700 dark:text-slate-300"
                    >
                      Speech Rate
                    </label>
                    <span
                      data-testid="settings-rate-value"
                      className="font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    >
                      {activeRate.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    id="settings-speech-rate"
                    aria-label="Speech rate"
                    type="range"
                    min="0.7"
                    max="1.5"
                    step="0.05"
                    value={activeRate}
                    onChange={(e) =>
                      void onUpdateVoiceSettings({
                        speechRate: clampSpeechRate(Number(e.target.value), activeRate),
                      })
                    }
                    className="w-full accent-blue-600 cursor-pointer"
                  />
                  <div className="flex justify-between text-[11px] font-mono text-slate-500">
                    <span>0.70x (Slow)</span>
                    <span>1.00x</span>
                    <span>1.50x (Fast)</span>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E131D] space-y-2 sm:col-span-2">
                  <div className="flex items-center justify-between text-xs">
                    <label
                      htmlFor="settings-silence-wait"
                      className="font-medium text-slate-700 dark:text-slate-300"
                    >
                      Mic Wait Time After Silence
                    </label>
                    <span
                      data-testid="settings-silence-wait-value"
                      className="font-mono tabular-nums text-slate-900 dark:text-slate-100"
                    >
                      {clampVoiceSilenceWaitSec(
                        voiceSettings.silenceWaitSec,
                        VOICE_SILENCE_WAIT_DEFAULT_SEC
                      )}{' '}
                      seconds
                    </span>
                  </div>
                  <input
                    id="settings-silence-wait"
                    aria-label="Mic wait time after silence"
                    type="range"
                    min={VOICE_SILENCE_WAIT_MIN_SEC}
                    max={VOICE_SILENCE_WAIT_MAX_SEC}
                    step="1"
                    value={clampVoiceSilenceWaitSec(
                      voiceSettings.silenceWaitSec,
                      VOICE_SILENCE_WAIT_DEFAULT_SEC
                    )}
                    onChange={(e) =>
                      void onUpdateVoiceSettings({
                        silenceWaitSec: clampVoiceSilenceWaitSec(
                          Number(e.target.value),
                          VOICE_SILENCE_WAIT_DEFAULT_SEC
                        ),
                      })
                    }
                    className="w-full accent-blue-600 cursor-pointer"
                  />
                  <div className="flex justify-between text-[11px] font-mono text-slate-500">
                    <span>2s (Fast)</span>
                    <span>3s (Default)</span>
                    <span>8s (Long pause)</span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    void onUpdateVoiceSettings({ ttsEnabled: !voiceSettings.ttsEnabled })
                  }
                  aria-pressed={voiceSettings.ttsEnabled}
                  className={`min-h-[40px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                    voiceSettings.ttsEnabled
                      ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                      : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Speaker (Always Speak Typed Replies): {voiceSettings.ttsEnabled ? 'ON' : 'OFF'}
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void onUpdateVoiceSettings({ autoSendVoice: !voiceSettings.autoSendVoice })
                  }
                  aria-pressed={voiceSettings.autoSendVoice}
                  className={`min-h-[40px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                    voiceSettings.autoSendVoice
                      ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                      : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Auto-send after voice: {voiceSettings.autoSendVoice ? 'ON' : 'OFF'}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const next = !voiceSettings.handsFreeMode;
                    void onUpdateVoiceSettings({
                      handsFreeMode: next,
                      ...(next ? { autoSendVoice: true } : {}),
                    });
                  }}
                  aria-pressed={voiceSettings.handsFreeMode}
                  className={`min-h-[40px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                    voiceSettings.handsFreeMode
                      ? 'border-blue-600/40 bg-blue-600/10 text-blue-700 dark:text-blue-300'
                      : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Hands-free conversation mode: {voiceSettings.handsFreeMode ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
          );
        })()}

        {/* PWA App Installation (Samsung Galaxy Tab S9) */}
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Smartphone className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" aria-hidden="true" />
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Install App (Tablet &amp; Desktop PWA)
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Install PROJECT JARVIS on your Samsung Galaxy Tab S9 for standalone dark mode and fast app-shell launch. Private data and API keys are never cached offline.
                </p>
              </div>
            </div>
            <PWAInstallControl />
          </div>
        </div>

        {/* Debug Timing Panel (Speed Diagnostics) */}
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Debug Timing Panel
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Measured per-turn latency for memory lookup, planning, each Gemini call, and speech start.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowDebugTiming((prev) => !prev)}
              aria-expanded={showDebugTiming}
              data-testid="toggle-debug-timing"
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-blue-500/60"
            >
              {showDebugTiming ? 'Hide Timing' : `Show Timing (${timingHistory.length})`}
            </button>
          </div>

          {showDebugTiming && (
            <div data-testid="debug-timing-panel" className="pt-2 space-y-2.5">
              {timingHistory.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Send a message in Command to record live timing measurements here.
                </p>
              ) : (
                <div className="space-y-2">
                  {timingHistory.slice(0, 8).map((entry, idx) => (
                    <div
                      key={`${entry.timestamp}-${idx}`}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0E131D] text-xs font-mono space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-sans font-medium text-slate-900 dark:text-white truncate max-w-md">
                          &ldquo;{entry.promptPreview}&rdquo;
                        </span>
                        <span className="text-[11px] text-blue-600 dark:text-blue-400">
                          {entry.fastPath ? 'FAST 1-CALL' : 'FULL AGENT'} · {entry.modelUsed}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                        <span>
                          Memory: {entry.memoryLookupMs}ms ({entry.memoryCacheHit ? 'cache hit' : 'miss'}, {entry.recalledMemoryCount} mem / {entry.historyCount} msgs)
                        </span>
                        <span>Planning: {entry.planningMs}ms</span>
                        <span>
                          First token: {entry.firstTokenMs !== null ? `${entry.firstTokenMs}ms` : '—'}
                        </span>
                        <span>
                          Speech start: {entry.speechStartMs !== null ? `${entry.speechStartMs}ms` : '—'}
                        </span>
                        <span className="font-semibold text-slate-900 dark:text-white">
                          Total: {entry.totalMs}ms
                        </span>
                      </div>
                      {entry.geminiCalls.length > 0 && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          Gemini calls ({entry.geminiCalls.length}):{' '}
                          {entry.geminiCalls
                            .map(
                              (c) =>
                                `#${c.round} ${c.model} (first ${c.firstTokenMs ?? '—'}ms / ${c.totalMs}ms)`
                            )
                            .join(' | ')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* How to Use Project Jarvis */}
        <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3">
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            How to Use Project Jarvis
          </h2>
          <ol className="list-decimal list-inside space-y-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            <li>
              <span className="font-medium text-slate-900 dark:text-slate-100">Command & Streaming Brain:</span> Type or speak any prompt in Command. Keep Auto-Router active to let Jarvis plan subtasks and route to the best specialist, or pick an agent directly. Press Stop anytime during live streaming.
            </li>
            <li>
              <span className="font-medium text-slate-900 dark:text-slate-100">Voice Input & Output:</span> Tap the microphone button for live browser dictation, or the broadcast icon to record an audio clip transcribed server-side by Gemini. Toggle Speak Replies in the top voice bar to hear spoken briefings.
            </li>
            <li>
              <span className="font-medium text-slate-900 dark:text-slate-100">Memory Vault:</span> Open Memory to search, add, edit, pin, delete, export, or import persistent records across Core, Episodic, Procedural, and Working tiers.
            </li>
            <li>
              <span className="font-medium text-slate-900 dark:text-slate-100">Tasks, Notes, Calculator & File Analysis:</span> Attach screenshots, PDFs, or text/code files right inside Command. Open Tasks to switch between persistent Action Tasks, saved Notes, and the safe Calculator & World Clock utilities.
            </li>
            <li>
              <span className="font-medium text-slate-900 dark:text-slate-100">Approval Guardrails:</span> Whenever an agent proposes an outbound action or a memory preference (when enabled), review the Approval Card in Command or Settings and click Approve or Reject before anything executes.
            </li>
          </ol>
        </div>

        {/* How to Move This Project to Another Account Checklist */}
        <section
          aria-label="How to move this project to another account"
          data-testid="account-migration-checklist"
          className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3"
        >
          <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            How to Move This Project to Another Account
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Follow this step-by-step checklist whenever you move Project Jarvis to a new AI Studio or hosting account.
          </p>
          <div className="space-y-2.5 pt-1">
            {[
              {
                id: 'step-backup',
                title: '1. Download a full backup JSON',
                detail:
                  'Use Download Full Backup (.json) above to save memories, tasks, reminders, routines, and settings (API keys and passcode are never exported).',
              },
              {
                id: 'step-export-code',
                title: '2. Export the codebase (ZIP or GitHub)',
                detail:
                  'Download the project ZIP from AI Studio or push to a GitHub repository, then open or import that code in the target account.',
              },
              {
                id: 'step-secrets',
                title: '3. Re-add your secrets in the new account',
                detail:
                  'In Settings > Secrets / Environment Variables on the new account, set GEMINI_API_KEY (required) and ADMIN_PASSCODE (recommended, or create one on first unlock).',
              },
              {
                id: 'step-import',
                title: '4. Import backup or memories in the new app',
                detail:
                  'Unlock the new workspace, open Settings > Full Backup & Restore to upload your JSON file (or use Memory > Import for memories only), then confirm counts on Health.',
              },
            ].map((item) => {
              const checked = Boolean(migrationChecks[item.id]);
              return (
                <label
                  key={item.id}
                  className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                    checked
                      ? 'border-emerald-500/40 bg-emerald-500/5'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#0E131D]/70'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setMigrationChecks((prev) => ({
                        ...prev,
                        [item.id]: !prev[item.id],
                      }))
                    }
                    className="mt-0.5 w-4 h-4 accent-blue-600 rounded"
                  />
                  <div className="space-y-0.5">
                    <div
                      className={`text-sm font-medium ${
                        checked
                          ? 'line-through text-slate-500 dark:text-slate-400'
                          : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {item.title}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {item.detail}
                    </p>
                  </div>
                </label>
              );
            })}
          </div>
        </section>
      </div>
    </section>
  );
}
