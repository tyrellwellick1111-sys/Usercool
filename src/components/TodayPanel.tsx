import {
  AlertTriangle,
  Bell,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Droplets,
  Moon,
  Sparkles,
  Sun,
  Volume2,
  X,
} from 'lucide-react';
import { useState } from 'react';
import {
  formatIstTime24To12,
  MAX_DAILY_NUDGES,
  NUDGE_CATALOG,
  NUDGE_KINDS,
  normalizeNudgeSettings,
} from '../shared/proactiveUtils';
import type {
  ActiveInAppNudge,
  NudgeKind,
  NudgeSettings,
  TaskItem,
  TodaySummarySnapshot,
} from '../shared/types';

interface TodayPanelProps {
  snapshot: TodaySummarySnapshot;
  nudgeSettings?: NudgeSettings;
  activeNudge: ActiveInAppNudge | null;
  privateMode?: boolean;
  onToggleTaskStatus: (task: TaskItem) => void;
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
  onNavigateTasks: () => void;
}

function NudgeKindIcon({ kind }: { kind: NudgeKind }) {
  if (kind === 'water') {
    return <Droplets className="w-4 h-4 text-sky-500 shrink-0" aria-hidden="true" />;
  }
  if (kind === 'sleep') {
    return <Moon className="w-4 h-4 text-indigo-400 shrink-0" aria-hidden="true" />;
  }
  return <Sun className="w-4 h-4 text-amber-500 shrink-0" aria-hidden="true" />;
}

export function TodayPanel({
  snapshot,
  nudgeSettings,
  activeNudge,
  privateMode = false,
  onToggleTaskStatus,
  onSnoozeReminder,
  onAcknowledgeReminder,
  onUpdateNudgeSettings,
  onDismissNudge,
  onTurnOffNudgeKind,
  onOpenWeeklySummary,
  onNavigateTasks,
}: TodayPanelProps) {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [showNudgeDrawer, setShowNudgeDrawer] = useState(false);
  const [savingNudge, setSavingNudge] = useState(false);
  const [nudgeError, setNudgeError] = useState<string | null>(null);

  const normalizedNudges = normalizeNudgeSettings(nudgeSettings);

  const handleToggleKind = async (kind: NudgeKind) => {
    if (!onUpdateNudgeSettings || privateMode || savingNudge) return;
    setNudgeError(null);
    setSavingNudge(true);
    try {
      await onUpdateNudgeSettings({
        [kind]: {
          ...normalizedNudges[kind],
          enabled: !normalizedNudges[kind].enabled,
        },
      });
    } catch {
      setNudgeError('Could not update gentle nudge preference.');
    } finally {
      setSavingNudge(false);
    }
  };

  const handleTimeChange = async (kind: NudgeKind, nextTime: string) => {
    if (!onUpdateNudgeSettings || privateMode || !nextTime) return;
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(nextTime)) return;
    setNudgeError(null);
    setSavingNudge(true);
    try {
      await onUpdateNudgeSettings({
        [kind]: {
          ...normalizedNudges[kind],
          timeIst: nextTime,
        },
      });
    } catch {
      setNudgeError('Could not save nudge time.');
    } finally {
      setSavingNudge(false);
    }
  };

  const handleToggleSpeakNudge = async () => {
    if (!onUpdateNudgeSettings || privateMode || savingNudge) return;
    setNudgeError(null);
    setSavingNudge(true);
    try {
      await onUpdateNudgeSettings({
        speakAloud: !normalizedNudges.speakAloud,
      });
    } finally {
      setSavingNudge(false);
    }
  };

  return (
    <section
      aria-label="Today Home Panel"
      data-testid="today-home-panel"
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] p-4 md:p-5 space-y-3.5"
    >
      {/* Active Gentle In-App Nudge Banner (only appears when app is open and <= 3/day) */}
      {activeNudge && (
        <div
          role="status"
          data-testid="active-gentle-nudge-banner"
          className="p-3.5 rounded-xl border border-sky-500/40 bg-sky-500/10 text-slate-900 dark:text-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="mt-0.5">
              <NudgeKindIcon kind={activeNudge.kind} />
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                <span>{activeNudge.title}</span>
                <span className="text-[11px] font-mono font-normal text-sky-700 dark:text-sky-300 tabular-nums">
                  {activeNudge.countToday}/{activeNudge.maxPerDay} today · In-app only
                </span>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-300">
                {activeNudge.message}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onDismissNudge?.()}
              className="min-h-[38px] px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold inline-flex items-center gap-1"
            >
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Got it</span>
            </button>
            <button
              type="button"
              disabled={privateMode}
              onClick={() => void onTurnOffNudgeKind?.(activeNudge.kind)}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:border-slate-400 text-xs font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40"
            >
              Turn off {NUDGE_CATALOG[activeNudge.kind].label}
            </button>
            <button
              type="button"
              onClick={() => onDismissNudge?.()}
              aria-label="Dismiss nudge"
              className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Top Row: IST Greeting + Date/Clock + Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            <span className="text-[11px] font-mono uppercase tracking-wider text-blue-600 dark:text-blue-400 font-semibold">
              Today
            </span>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {snapshot.istDateTimeLabel}
            </span>
          </div>
          <h2
            data-testid="today-greeting"
            className="font-display text-lg md:text-xl font-semibold text-slate-900 dark:text-white leading-snug"
          >
            {snapshot.greeting}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="open-weekly-summary-btn"
            onClick={onOpenWeeklySummary}
            className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 bg-slate-50 dark:bg-[#0E131D] text-xs font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5"
          >
            <CalendarDays className="w-3.5 h-3.5 text-blue-500" aria-hidden="true" />
            <span>Weekly Summary</span>
          </button>

          <button
            type="button"
            data-testid="toggle-nudge-drawer-btn"
            aria-expanded={showNudgeDrawer}
            onClick={() => setShowNudgeDrawer((v) => !v)}
            className={`min-h-[40px] px-3 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors tabular-nums ${
              showNudgeDrawer
                ? 'border-sky-500/60 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                : 'border-slate-300 dark:border-slate-700 hover:border-sky-500/60 bg-slate-50 dark:bg-[#0E131D] text-slate-800 dark:text-slate-100'
            }`}
          >
            <Droplets className="w-3.5 h-3.5 text-sky-500" aria-hidden="true" />
            <span>
              Nudges ({snapshot.nudgesEnabledCount} on · {snapshot.nudgesUsedToday}/{MAX_DAILY_NUDGES})
            </span>
          </button>

          <button
            type="button"
            aria-label={isCollapsed ? 'Expand Today panel' : 'Collapse Today panel'}
            aria-expanded={!isCollapsed}
            onClick={() => setIsCollapsed((c) => !c)}
            className="min-h-[40px] min-w-[40px] px-2.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-slate-400 text-slate-600 dark:text-slate-300 inline-flex items-center justify-center"
          >
            {isCollapsed ? (
              <ChevronDown className="w-4 h-4" aria-hidden="true" />
            ) : (
              <ChevronUp className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Inline Gentle Nudges Drawer (Water, Break, Sleep at night; strictly <= 3/day) */}
      {showNudgeDrawer && (
        <div
          data-testid="gentle-nudges-drawer"
          className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0E131D] space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                Optional Gentle Nudges (In-App Only)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Only fires while Project Jarvis is open. Never more than {MAX_DAILY_NUDGES} per IST day ({snapshot.nudgesUsedToday}/{MAX_DAILY_NUDGES} used today).
              </p>
            </div>
            <button
              type="button"
              disabled={privateMode || savingNudge}
              onClick={() => void handleToggleSpeakNudge()}
              className={`min-h-[34px] px-2.5 py-1 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40 ${
                normalizedNudges.speakAloud
                  ? 'border-blue-500/50 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                  : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{normalizedNudges.speakAloud ? 'Speak nudge: ON' : 'Silent banner'}</span>
            </button>
          </div>

          {privateMode && (
            <p className="text-[11px] text-purple-700 dark:text-purple-300">
              Private Mode is ON: nudge changes are paused so nothing saves to disk.
            </p>
          )}
          {nudgeError && (
            <p className="text-[11px] text-red-600 dark:text-red-400">{nudgeError}</p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {NUDGE_KINDS.map((kind) => {
              const pref = normalizedNudges[kind];
              const meta = NUDGE_CATALOG[kind];
              return (
                <div
                  key={kind}
                  data-testid={`nudge-card-${kind}`}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] flex flex-col justify-between gap-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <NudgeKindIcon kind={kind} />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {meta.label}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {formatIstTime24To12(pref.timeIst)}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={pref.enabled}
                      aria-label={`Toggle ${meta.label} gentle nudge`}
                      disabled={privateMode || savingNudge}
                      onClick={() => void handleToggleKind(kind)}
                      className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors disabled:opacity-40 ${
                        pref.enabled
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {pref.enabled ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  <label className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                    <span>Time (IST)</span>
                    <input
                      type="time"
                      aria-label={`${meta.label} nudge time IST`}
                      value={pref.timeIst}
                      disabled={privateMode || savingNudge}
                      onChange={(e) => void handleTimeChange(kind, e.target.value)}
                      className="min-h-[34px] px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs font-mono text-slate-900 dark:text-white disabled:opacity-50"
                    />
                  </label>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {!isCollapsed && (
        <>
          {/* 3 Interactive Summary Cards: Tasks Due, Reminders Today, Missed Reminders */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Tasks Due Today */}
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E131D] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
                  <span>Tasks Due Today</span>
                </span>
                <span
                  data-testid="today-tasks-count"
                  className="text-xs font-mono font-semibold tabular-nums text-slate-900 dark:text-white"
                >
                  {snapshot.tasksDueToday.length}
                </span>
              </div>

              {snapshot.tasksDueToday.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No tasks due today.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {snapshot.tasksDueToday.slice(0, 3).map((task) => (
                    <li key={task.id} className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        disabled={privateMode}
                        onClick={() => onToggleTaskStatus(task)}
                        aria-label={`Mark "${task.title}" done`}
                        className="min-h-[30px] min-w-[30px] rounded-lg border border-slate-300 dark:border-slate-700 hover:border-emerald-500 flex items-center justify-center shrink-0 disabled:opacity-40"
                      >
                        <Check className="w-3.5 h-3.5 text-slate-400 hover:text-emerald-500" aria-hidden="true" />
                      </button>
                      <span className="truncate text-slate-800 dark:text-slate-200 flex-1">
                        {task.title}
                      </span>
                    </li>
                  ))}
                  {snapshot.tasksDueToday.length > 3 && (
                    <li>
                      <button
                        type="button"
                        onClick={onNavigateTasks}
                        className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        +{snapshot.tasksDueToday.length - 3} more in Tasks
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </div>

            {/* Upcoming Reminders Today */}
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E131D] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5">
                  <Bell className="w-3.5 h-3.5 text-blue-500" aria-hidden="true" />
                  <span>Reminders Today</span>
                </span>
                <span
                  data-testid="today-reminders-count"
                  className="text-xs font-mono font-semibold tabular-nums text-slate-900 dark:text-white"
                >
                  {snapshot.remindersToday.length}
                </span>
              </div>

              {snapshot.remindersToday.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No upcoming reminders today.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {snapshot.remindersToday.slice(0, 3).map((rem) => (
                    <li
                      key={rem.id}
                      className="flex items-center justify-between gap-2 text-xs min-h-[30px]"
                    >
                      <span className="truncate text-slate-800 dark:text-slate-200">
                        {rem.title}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0 tabular-nums">
                        {rem.dueLabel.replace(/^Today,\s*/i, '')}
                      </span>
                    </li>
                  ))}
                  {snapshot.remindersToday.length > 3 && (
                    <li>
                      <button
                        type="button"
                        onClick={onNavigateTasks}
                        className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        +{snapshot.remindersToday.length - 3} more in Tasks
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </div>

            {/* Missed Reminders */}
            <div
              className={`p-3.5 rounded-xl border space-y-2 ${
                snapshot.missedReminders.length > 0
                  ? 'border-amber-500/45 bg-amber-500/10'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0E131D]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5">
                  <AlertTriangle
                    className={`w-3.5 h-3.5 ${
                      snapshot.missedReminders.length > 0
                        ? 'text-amber-500'
                        : 'text-slate-400'
                    }`}
                    aria-hidden="true"
                  />
                  <span>Missed Reminders</span>
                </span>
                <span
                  data-testid="today-missed-count"
                  className="text-xs font-mono font-semibold tabular-nums text-slate-900 dark:text-white"
                >
                  {snapshot.missedReminders.length}
                </span>
              </div>

              {snapshot.missedReminders.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  All caught up — zero missed reminders.
                </p>
              ) : (
                <ul className="space-y-2">
                  {snapshot.missedReminders.slice(0, 2).map((rem) => (
                    <li key={rem.id} className="space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900 dark:text-white truncate">
                          {rem.title}
                        </span>
                        <span className="text-[11px] font-mono text-amber-700 dark:text-amber-300 shrink-0">
                          {rem.dueLabel}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={privateMode}
                          onClick={() =>
                            onAcknowledgeReminder
                              ? void onAcknowledgeReminder(rem.id, 'done', false)
                              : onToggleTaskStatus(rem)
                          }
                          className="min-h-[30px] px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-medium disabled:opacity-40"
                        >
                          Done
                        </button>
                        {onSnoozeReminder && (
                          <button
                            type="button"
                            disabled={privateMode}
                            onClick={() => void onSnoozeReminder(rem.id, 10)}
                            className="min-h-[30px] px-2.5 rounded-lg border border-amber-500/50 hover:bg-amber-500/15 text-amber-800 dark:text-amber-200 text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-40"
                          >
                            <Clock className="w-3 h-3" aria-hidden="true" />
                            <span>Snooze 10m</span>
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                  {snapshot.missedReminders.length > 2 && (
                    <li>
                      <button
                        type="button"
                        onClick={onNavigateTasks}
                        className="text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:underline"
                      >
                        +{snapshot.missedReminders.length - 2} more missed reminders
                      </button>
                    </li>
                  )}
                </ul>
              )}
            </div>
          </div>

          {/* One Short Suggestion */}
          <div
            data-testid="today-suggestion"
            className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-slate-600 dark:text-slate-300"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-3.5 h-3.5 text-blue-500 shrink-0" aria-hidden="true" />
              <span className="truncate sm:whitespace-normal">
                <strong className="font-medium text-slate-800 dark:text-slate-100">
                  Suggested next:
                </strong>{' '}
                {snapshot.suggestion}
              </span>
            </div>
            <button
              type="button"
              onClick={onNavigateTasks}
              className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline shrink-0"
            >
              Manage Tasks & Reminders
            </button>
          </div>
        </>
      )}
    </section>
  );
}
