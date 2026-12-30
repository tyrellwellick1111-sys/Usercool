import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  GitBranch,
  HardDrive,
  Mic,
  RefreshCw,
  Shield,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MicPermissionState, VoiceStatus } from '../hooks/useVoiceEngine';
import type { HealthStatusSnapshot, VoiceSettings } from '../shared/types';
import { normalizeVoiceStyle, resolveVoiceDisplayStatus } from '../shared/voiceUtils';

interface HealthViewProps {
  memoryCount: number;
  pinnedMemoryCount: number;
  remindersCount: number;
  pendingRemindersCount: number;
  missedRemindersCount: number;
  lastBackupAt?: string | null;
  voiceStatus: VoiceStatus;
  micPermission: MicPermissionState;
  availableVoicesCount: number;
  voiceSettings: VoiceSettings;
  privateMode: boolean;
  clientLastError: { message: string; context: string; timestamp: string } | null;
  fetchHealth: () => Promise<HealthStatusSnapshot | null>;
  onExportBackup?: () => Promise<{ ok: boolean; error?: string }>;
  onOpenBackupSettings?: () => void;
}

function formatTimestamp(iso?: string | null): string {
  if (!iso) return 'Never';
  try {
    return new Date(iso).toLocaleString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return iso;
  }
}

export function HealthView({
  memoryCount,
  pinnedMemoryCount,
  remindersCount,
  pendingRemindersCount,
  missedRemindersCount,
  lastBackupAt = null,
  voiceStatus,
  micPermission,
  availableVoicesCount,
  voiceSettings,
  privateMode,
  clientLastError,
  fetchHealth,
  onExportBackup,
  onOpenBackupSettings,
}: HealthViewProps) {
  const [snapshot, setSnapshot] = useState<HealthStatusSnapshot | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);

  const runCheck = async () => {
    setRefreshing(true);
    setCheckError(null);
    const data = await fetchHealth();
    if (data) {
      setSnapshot(data);
    } else {
      setCheckError('Could not reach Project Jarvis right now. Check your internet connection.');
    }
    setRefreshing(false);
  };

  useEffect(() => {
    void runCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeError =
    clientLastError && snapshot?.lastError
      ? clientLastError.timestamp >= snapshot.lastError.timestamp
        ? clientLastError
        : snapshot.lastError
      : clientLastError ?? snapshot?.lastError ?? null;

  const modelInUse = snapshot?.lastModelUsed || 'gemini-3.5-flash-lite';
  const fallbackStatus = snapshot?.fallbackStatus ?? null;
  const resolvedMemoryCount = snapshot?.memoryCount ?? memoryCount;
  const resolvedRemindersCount = snapshot?.remindersCount ?? remindersCount;
  const resolvedPendingReminders = snapshot?.pendingRemindersCount ?? pendingRemindersCount;
  const resolvedMissedReminders = snapshot?.missedRemindersCount ?? missedRemindersCount;
  const resolvedLastBackupAt = snapshot?.lastBackupAt ?? lastBackupAt ?? null;
  const activeStyle = normalizeVoiceStyle(voiceSettings.voiceStyle);
  const voiceStatusLabel = resolveVoiceDisplayStatus({
    voiceStatus,
    voiceError:
      clientLastError &&
      (clientLastError.context === 'voice' || clientLastError.context === 'tts')
        ? clientLastError.message
        : null,
    isSending: false,
  });

  const handleQuickBackup = async () => {
    if (!onExportBackup || backingUp) return;
    setBackingUp(true);
    setBackupNotice(null);
    const res = await onExportBackup();
    setBackingUp(false);
    if (res.ok) {
      setBackupNotice('Full backup downloaded (API keys and passcode excluded).');
      void runCheck();
    } else {
      setCheckError(res.error || 'Could not export backup.');
    }
  };

  return (
    <section
      aria-label="System Health"
      data-testid="health-view"
      className="flex-1 min-h-0 overflow-y-auto px-4 md:px-8 py-6"
    >
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <Activity className="w-6 h-6 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <span>System Health</span>
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Live status of the active AI model, fallback state, memories, reminders, voice engine, errors, and backups.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void runCheck()}
            disabled={refreshing}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] hover:border-blue-500/60 disabled:opacity-50 text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-2 transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{refreshing ? 'Checking...' : 'Refresh Health'}</span>
          </button>
        </div>

        {checkError && (
          <div
            role="alert"
            className="px-4 py-3 rounded-xl border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300"
          >
            {checkError}
          </div>
        )}

        {backupNotice && (
          <div
            role="status"
            className="px-4 py-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300"
          >
            {backupNotice}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {/* Model in Use */}
          <div
            data-testid="health-model-card"
            className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Cpu className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Model in Use</span>
              </div>
              <span
                className={`text-xs font-mono ${
                  snapshot?.geminiConfigured !== false
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {snapshot?.geminiConfigured !== false ? 'API Ready' : 'Key Missing'}
              </span>
            </div>
            <div
              data-testid="health-model-name"
              className="font-mono text-lg font-semibold text-slate-900 dark:text-white break-all"
            >
              {modelInUse}
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400 space-y-1">
              <div>
                Fast default:{' '}
                <span className="font-mono text-slate-800 dark:text-slate-200">
                  {snapshot?.defaultFastModel || 'gemini-3.5-flash-lite'}
                </span>
              </div>
              <div>
                Complex tasks:{' '}
                <span className="font-mono text-slate-800 dark:text-slate-200">
                  {snapshot?.complexModel || 'gemini-4-hydrogen'}
                </span>
              </div>
            </div>
          </div>

          {/* Fallback Status */}
          <div
            data-testid="health-fallback-card"
            className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <GitBranch className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Fallback Status</span>
              </div>
              <span
                className={`text-xs font-mono ${
                  fallbackStatus?.active
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {fallbackStatus?.active ? 'Fallback Active' : 'Normal'}
              </span>
            </div>
            <div
              data-testid="health-fallback-status"
              className="text-base font-semibold text-slate-900 dark:text-white"
            >
              {fallbackStatus?.active
                ? `Switched to ${fallbackStatus.toModel || 'alternate model'}`
                : 'Primary model active'}
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {fallbackStatus?.reason ||
                'No quota or grounding fallback triggered in this session.'}
            </p>
          </div>

          {/* Quota Meter (Today's API calls, calls per model, 429 errors) */}
          <div
            data-testid="health-quota-guard-card"
            className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Shield className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Usage Meter (Estimated)</span>
              </div>
              <span
                data-testid="health-quota-guard-badge"
                className={`text-xs font-mono ${
                  snapshot?.quotaGuard?.guardActive
                    ? 'text-amber-600 dark:text-amber-400'
                    : snapshot?.liteMode
                      ? 'text-blue-600 dark:text-blue-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {snapshot?.quotaGuard?.guardActive
                  ? 'Guard Active'
                  : snapshot?.liteMode
                    ? 'Lite Mode'
                    : 'Normal'}
              </span>
            </div>

            {(() => {
              const telemetry = snapshot?.quotaTelemetry;
              const usedCalls =
                telemetry?.totalCalls ?? snapshot?.quotaGuard?.dailyRequestsUsed ?? 0;
              const limitCalls = snapshot?.quotaGuard?.dailyRequestsLimit ?? 1500;
              const pct = Math.min(100, Math.round((usedCalls / Math.max(1, limitCalls)) * 100));
              const modelEntries = Object.entries(telemetry?.callsByModel ?? {}).sort(
                (a, b) => b[1] - a[1]
              );
              const errors429 = telemetry?.errors429Count ?? 0;
              return (
                <div data-testid="health-quota-meter" className="space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        data-testid="health-quota-total-calls"
                        className="font-display text-xl font-semibold tabular-nums text-slate-900 dark:text-white"
                      >
                        {usedCalls} / {limitCalls} est. calls
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {pct}% of local target
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Counted in memory since last server start (resets on restart / IST midnight).
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          pct >= 80
                            ? 'bg-amber-500'
                            : pct >= 50
                              ? 'bg-blue-500'
                              : 'bg-emerald-500'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>

                  <div className="space-y-1 text-xs">
                    <div className="font-medium text-slate-700 dark:text-slate-300">
                      Calls per model
                    </div>
                    {modelEntries.length === 0 ? (
                      <div
                        data-testid="health-quota-models"
                        className="text-slate-500 dark:text-slate-400 font-mono"
                      >
                        No API calls recorded today.
                      </div>
                    ) : (
                      <div
                        data-testid="health-quota-models"
                        className="space-y-1 font-mono tabular-nums"
                      >
                        {modelEntries.map(([modelName, count]) => (
                          <div
                            key={modelName}
                            className="flex items-center justify-between gap-2 text-slate-700 dark:text-slate-300"
                          >
                            <span className="truncate">{modelName}</span>
                            <span className="font-semibold text-slate-900 dark:text-white shrink-0">
                              {count}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200 dark:border-slate-800 text-xs">
                    <span className="text-slate-600 dark:text-slate-400">429 errors today</span>
                    <span
                      data-testid="health-quota-429-count"
                      className={`font-mono font-semibold tabular-nums ${
                        errors429 > 0
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {errors429}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-600 dark:text-slate-400">
                      Provider remaining quota
                    </span>
                    <span
                      data-testid="health-quota-provider-remaining"
                      className="font-mono font-semibold text-slate-600 dark:text-slate-300"
                    >
                      Unknown
                    </span>
                  </div>
                </div>
              );
            })()}

            <p
              data-testid="health-quota-guard-notice"
              className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed"
            >
              {snapshot?.quotaGuard?.notice ||
                'Local estimate only: exact remaining provider quota and token totals are not exposed by the API.'}
            </p>
          </div>

          {/* Memory Count */}
          <div
            data-testid="health-memory-card"
            className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Database className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Memory Count</span>
              </div>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                {pinnedMemoryCount} pinned
              </span>
            </div>
            <div
              data-testid="health-memory-count"
              className="font-display text-3xl font-semibold tabular-nums text-slate-900 dark:text-white"
            >
              {resolvedMemoryCount}
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
              Cache hits: {snapshot?.memoryCacheHits ?? 0} · Misses:{' '}
              {snapshot?.memoryCacheMisses ?? 0}
            </div>
          </div>

          {/* Reminders Count */}
          <div
            data-testid="health-reminders-card"
            className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Bell className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Reminders Count</span>
              </div>
              {resolvedMissedReminders > 0 && (
                <span className="text-xs font-mono text-amber-600 dark:text-amber-400">
                  {resolvedMissedReminders} missed
                </span>
              )}
            </div>
            <div
              data-testid="health-reminders-count"
              className="font-display text-3xl font-semibold tabular-nums text-slate-900 dark:text-white"
            >
              {resolvedPendingReminders}
              <span className="text-sm font-normal text-slate-500 dark:text-slate-400 ml-2">
                active / {resolvedRemindersCount} total
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Reminders fire live in IST while the app is open; overdue ones show as missed on reopen.
            </p>
          </div>

          {/* Voice Status */}
          <div
            data-testid="health-voice-card"
            className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <Mic className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Voice Status</span>
              </div>
              <span className="text-xs font-mono capitalize text-slate-500 dark:text-slate-400">
                Persona: {activeStyle}
              </span>
            </div>
            <div
              data-testid="health-voice-status"
              className="font-display text-xl font-semibold text-slate-900 dark:text-white"
            >
              {voiceStatusLabel}
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400 space-y-1">
              <div>
                Mic permission:{' '}
                <span className="font-mono capitalize text-slate-800 dark:text-slate-200">
                  {micPermission}
                </span>
              </div>
              <div>
                Engine:{' '}
                <span className="font-mono text-slate-800 dark:text-slate-200">
                  {voiceSettings.ttsEngine === 'browser' ? 'Browser Web Speech' : 'Gemini TTS'}
                </span>{' '}
                · {availableVoicesCount} voices
              </div>
              <div>
                Auto-send: {voiceSettings.autoSendVoice ? 'ON' : 'OFF'} · Hands-free:{' '}
                {voiceSettings.handsFreeMode ? 'ON' : 'OFF'}
              </div>
            </div>
          </div>

          {/* Last Backup Time */}
          <div
            data-testid="health-backup-card"
            className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <HardDrive className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Last Backup Time</span>
              </div>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                No keys/passcode
              </span>
            </div>
            <div
              data-testid="health-last-backup"
              className="text-base font-semibold text-slate-900 dark:text-white"
            >
              {resolvedLastBackupAt ? formatTimestamp(resolvedLastBackupAt) : 'Never backed up yet'}
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {onExportBackup && (
                <button
                  type="button"
                  disabled={backingUp}
                  onClick={() => void handleQuickBackup()}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{backingUp ? 'Backing up...' : 'One-Click Backup'}</span>
                </button>
              )}
              {onOpenBackupSettings && (
                <button
                  type="button"
                  onClick={onOpenBackupSettings}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-blue-500/60"
                >
                  Restore / Settings
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Last Error Full-Width Card */}
        <div
          data-testid="health-error-card"
          className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
              {activeError ? (
                <AlertTriangle className="w-4 h-4 text-amber-500" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-500" aria-hidden="true" />
              )}
              <span>Last Error</span>
            </div>
            {activeError && (
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                {formatTimestamp(activeError.timestamp)}
              </span>
            )}
          </div>
          {activeError ? (
            <div className="space-y-1">
              <p
                data-testid="health-last-error"
                className="text-sm text-red-700 dark:text-red-300 leading-relaxed"
              >
                {activeError.message}
              </p>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Source: {activeError.context}
              </div>
            </div>
          ) : (
            <p
              data-testid="health-last-error"
              className="text-sm font-medium text-emerald-700 dark:text-emerald-300"
            >
              None — all systems healthy.
            </p>
          )}
        </div>

        {/* Privacy & Check Footer */}
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
          <div className="inline-flex items-center gap-2">
            <Shield className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>
              Private Mode:{' '}
              <strong className="text-slate-900 dark:text-white">
                {privateMode ? 'ON (nothing saved)' : 'OFF (saving normally)'}
              </strong>
            </span>
          </div>
          <span className="font-mono tabular-nums">
            Last checked: {formatTimestamp(snapshot?.timestamp)}
          </span>
        </div>
      </div>
    </section>
  );
}
