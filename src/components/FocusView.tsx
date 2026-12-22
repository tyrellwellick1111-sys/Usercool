import {
  Check,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Timer,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  clampBreakMinutes,
  clampFocusMinutes,
  computeFocusProgressRatio,
  FOCUS_PRESETS,
  formatCountdownClock,
  getPhaseLabel,
} from '../shared/focusUtils';
import type { FocusConfig, FocusTimerState, TaskItem } from '../shared/types';

interface FocusViewProps {
  focusState: FocusTimerState;
  tasks: TaskItem[];
  privateMode?: boolean;
  lastAlertCaption: string | null;
  onStart: () => void;
  onPause: () => void;
  onReset: () => void;
  onSkipPhase: () => void;
  onUpdateConfig: (patch: Partial<FocusConfig>) => void;
  onChangeLabel: (label: string, linkedTaskId: string | null) => void;
  onMarkLinkedTaskDone?: (task: TaskItem) => void;
  onTestSpokenAlert?: () => void;
}

function CircularProgressRing({
  progress,
  size = 240,
  strokeWidth = 8,
  phase,
}: {
  progress: number;
  size?: number;
  strokeWidth?: number;
  phase: FocusTimerState['phase'];
}) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - Math.min(1, Math.max(0, progress)));
  const strokeColor =
    phase === 'focus'
      ? 'stroke-blue-600 dark:stroke-blue-500'
      : phase === 'long_break'
        ? 'stroke-indigo-500'
        : 'stroke-emerald-500';

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="-rotate-90"
      aria-hidden="true"
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        strokeWidth={strokeWidth}
        className="stroke-slate-200 dark:stroke-slate-800"
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        className={`${strokeColor} transition-[stroke-dashoffset] duration-300`}
      />
    </svg>
  );
}

export function FocusView({
  focusState,
  tasks,
  privateMode = false,
  lastAlertCaption,
  onStart,
  onPause,
  onReset,
  onSkipPhase,
  onUpdateConfig,
  onChangeLabel,
  onMarkLinkedTaskDone,
  onTestSpokenAlert,
}: FocusViewProps) {
  const [distractionFree, setDistractionFree] = useState(false);
  const [autoDistractionFree, setAutoDistractionFree] = useState(false);
  const [isBrowserFullscreen, setIsBrowserFullscreen] = useState(false);
  const [draftFocusMins, setDraftFocusMins] = useState(
    String(focusState.config.focusMinutes)
  );
  const [draftBreakMins, setDraftBreakMins] = useState(
    String(focusState.config.breakMinutes)
  );

  useEffect(() => {
    setDraftFocusMins(String(focusState.config.focusMinutes));
  }, [focusState.config.focusMinutes]);

  useEffect(() => {
    setDraftBreakMins(String(focusState.config.breakMinutes));
  }, [focusState.config.breakMinutes]);

  useEffect(() => {
    const onFsChange = () => {
      setIsBrowserFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!distractionFree) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDistractionFree(false);
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [distractionFree]);

  const exitDistractionFree = () => {
    setDistractionFree(false);
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
  };

  const toggleBrowserFullscreen = async () => {
    if (typeof document === 'undefined') return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Browser fullscreen can be blocked in embedded frames; overlay still stays clean
    }
  };

  const pendingTasks = tasks.filter((t) => t.status !== 'completed');
  const linkedTask = focusState.linkedTaskId
    ? tasks.find((t) => t.id === focusState.linkedTaskId) ?? null
    : null;
  const progress = computeFocusProgressRatio(focusState);
  const clockText = formatCountdownClock(focusState.remainingMs);
  const phaseLabel = getPhaseLabel(focusState.phase);
  const isLockedMidPhase = focusState.status !== 'idle' || focusState.phaseStarted;

  const handlePrimaryStartClick = () => {
    onStart();
    if (autoDistractionFree) {
      setDistractionFree(true);
    }
  };

  const commitFocusMinutes = (raw: string) => {
    const clamped = clampFocusMinutes(raw, focusState.config.focusMinutes);
    setDraftFocusMins(String(clamped));
    onUpdateConfig({ focusMinutes: clamped });
  };

  const commitBreakMinutes = (raw: string) => {
    const clamped = clampBreakMinutes(raw, focusState.config.breakMinutes);
    setDraftBreakMins(String(clamped));
    onUpdateConfig({ breakMinutes: clamped });
  };

  return (
    <>
      <section
        aria-label="Focus Pomodoro Mode"
        data-testid="focus-view"
        className="flex-1 min-h-0 overflow-y-auto px-4 md:px-8 py-6"
      >
        <div className="max-w-5xl mx-auto space-y-6">
          {/* Header */}
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="font-display text-2xl font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Timer className="w-6 h-6 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <span>Focus Mode</span>
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                Adjustable Pomodoro timer with spoken start and end alerts and a distraction-free screen.
              </p>
            </div>

            <button
              type="button"
              data-testid="enter-distraction-free-btn"
              onClick={() => setDistractionFree(true)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] hover:border-blue-500/60 text-sm font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <Maximize2 className="w-4 h-4 text-blue-500" aria-hidden="true" />
              <span>Distraction-Free Screen</span>
            </button>
          </div>

          {lastAlertCaption && (
            <div
              role="status"
              data-testid="focus-alert-caption"
              className="px-4 py-3 rounded-xl border border-blue-500/40 bg-blue-500/10 text-xs text-blue-800 dark:text-blue-200 flex items-center gap-2"
            >
              <Volume2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{lastAlertCaption}</span>
            </div>
          )}

          {/* Main 2-Column Focus Studio */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left Focal Timer Card */}
            <div className="lg:col-span-7 p-6 md:p-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] flex flex-col items-center text-center space-y-6">
              <div className="flex flex-wrap items-center justify-center gap-2 text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                <span
                  data-testid="focus-phase-label"
                  className="font-semibold text-blue-600 dark:text-blue-400 uppercase tracking-wider"
                >
                  {phaseLabel}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {focusState.config.focusMinutes}/{focusState.config.breakMinutes} min
                </span>
                <span aria-hidden="true">·</span>
                <span data-testid="focus-completed-count">
                  {focusState.completedPomodoros} completed today
                </span>
              </div>

              {focusState.focusLabel && (
                <p className="text-sm font-medium text-slate-800 dark:text-slate-100 max-w-md truncate">
                  Focusing on: {focusState.focusLabel}
                </p>
              )}

              {/* Timer Ring + Clock */}
              <div className="relative inline-flex items-center justify-center">
                <CircularProgressRing
                  progress={progress}
                  size={240}
                  strokeWidth={8}
                  phase={focusState.phase}
                />
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <div
                    data-testid="focus-clock"
                    className="font-mono text-5xl font-semibold tracking-tight tabular-nums text-slate-900 dark:text-white"
                  >
                    {clockText}
                  </div>
                  <div
                    data-testid="focus-status-text"
                    className="mt-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 capitalize"
                  >
                    {focusState.status === 'idle' ? 'Ready' : focusState.status}
                  </div>
                </div>
              </div>

              {/* Primary & Secondary Timer Controls */}
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {focusState.status === 'running' ? (
                  <button
                    type="button"
                    data-testid="focus-pause-btn"
                    onClick={onPause}
                    className="min-h-[44px] px-6 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <Pause className="w-4 h-4" aria-hidden="true" />
                    <span>Pause</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="focus-start-btn"
                    onClick={handlePrimaryStartClick}
                    className="min-h-[44px] px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <Play className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {focusState.phaseStarted
                        ? 'Resume'
                        : focusState.phase === 'focus'
                          ? 'Start Focus'
                          : 'Start Break'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="focus-reset-btn"
                  onClick={onReset}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-slate-400 text-sm font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <RotateCcw className="w-4 h-4" aria-hidden="true" />
                  <span>Reset</span>
                </button>

                <button
                  type="button"
                  data-testid="focus-skip-btn"
                  onClick={onSkipPhase}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 text-sm font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <SkipForward className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {focusState.phase === 'focus' ? 'Skip to Break' : 'Skip to Focus'}
                  </span>
                </button>
              </div>

              {linkedTask && linkedTask.status !== 'completed' && onMarkLinkedTaskDone && (
                <button
                  type="button"
                  disabled={privateMode}
                  onClick={() => onMarkLinkedTaskDone(linkedTask)}
                  className="min-h-[40px] px-4 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-40 text-xs font-semibold text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1.5"
                >
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Mark "{linkedTask.title}" Done</span>
                </button>
              )}
            </div>

            {/* Right Configuration & Intention Column */}
            <div className="lg:col-span-5 p-5 md:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-5">
              {/* Presets */}
              <div className="space-y-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Pomodoro Intervals
                </h2>
                <div className="flex flex-wrap gap-2">
                  {FOCUS_PRESETS.map((preset) => {
                    const selected =
                      focusState.config.focusMinutes === preset.focusMinutes &&
                      focusState.config.breakMinutes === preset.breakMinutes;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={isLockedMidPhase}
                        onClick={() =>
                          onUpdateConfig({
                            focusMinutes: preset.focusMinutes,
                            breakMinutes: preset.breakMinutes,
                            longBreakMinutes: preset.longBreakMinutes,
                          })
                        }
                        className={`min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-45 ${
                          selected
                            ? 'border-blue-500 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                            : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-blue-500/50'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
                {isLockedMidPhase && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Reset the timer to change durations for the current session.
                  </p>
                )}
              </div>

              {/* Custom Durations */}
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Focus (min, 1–120)
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    disabled={isLockedMidPhase}
                    value={draftFocusMins}
                    onChange={(e) => {
                      setDraftFocusMins(e.target.value);
                      const num = Number(e.target.value);
                      if (Number.isFinite(num) && num >= 1 && num <= 120) {
                        onUpdateConfig({ focusMinutes: Math.round(num) });
                      }
                    }}
                    onBlur={(e) => commitFocusMinutes(e.target.value)}
                    aria-label="Focus duration minutes"
                    className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm font-mono tabular-nums text-slate-900 dark:text-white disabled:opacity-45"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Break (min, 1–60)
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    disabled={isLockedMidPhase}
                    value={draftBreakMins}
                    onChange={(e) => {
                      setDraftBreakMins(e.target.value);
                      const num = Number(e.target.value);
                      if (Number.isFinite(num) && num >= 1 && num <= 60) {
                        onUpdateConfig({ breakMinutes: Math.round(num) });
                      }
                    }}
                    onBlur={(e) => commitBreakMinutes(e.target.value)}
                    aria-label="Break duration minutes"
                    className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm font-mono tabular-nums text-slate-900 dark:text-white disabled:opacity-45"
                  />
                </label>
              </div>

              {/* Intention & Optional Task Link */}
              <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Focus Intention (optional)
                  </span>
                  <input
                    type="text"
                    maxLength={80}
                    value={focusState.focusLabel}
                    onChange={(e) => onChangeLabel(e.target.value, null)}
                    placeholder="e.g. Finish chapter summary or debug API"
                    className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-white focus:outline-none focus:border-blue-500"
                  />
                </label>

                {pendingTasks.length > 0 && (
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      Link an Open Task (optional)
                    </span>
                    <select
                      aria-label="Link an open task to focus timer"
                      value={focusState.linkedTaskId ?? ''}
                      onChange={(e) => {
                        const taskId = e.target.value || null;
                        const found = pendingTasks.find((t) => t.id === taskId);
                        onChangeLabel(found ? found.title : focusState.focusLabel, taskId);
                      }}
                      className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-white"
                    >
                      <option value="">None</option>
                      {pendingTasks.slice(0, 12).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              {/* Alerts & Distraction-Free Options */}
              <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                      {focusState.config.spokenAlerts ? (
                        <Volume2 className="w-3.5 h-3.5 text-blue-500" aria-hidden="true" />
                      ) : (
                        <VolumeX className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                      )}
                      <span>Spoken Start & End Alerts</span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Jarvis speaks when a session begins and finishes.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {onTestSpokenAlert && (
                      <button
                        type="button"
                        onClick={onTestSpokenAlert}
                        className="min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-blue-500/60"
                      >
                        Test Voice
                      </button>
                    )}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={focusState.config.spokenAlerts}
                      aria-label="Toggle spoken start and end alerts"
                      onClick={() =>
                        onUpdateConfig({ spokenAlerts: !focusState.config.spokenAlerts })
                      }
                      className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                        focusState.config.spokenAlerts
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {focusState.config.spokenAlerts ? 'ON' : 'OFF'}
                    </button>
                  </div>
                </div>

                <label className="flex items-center justify-between gap-3 text-xs cursor-pointer">
                  <span className="text-slate-700 dark:text-slate-300">
                    Open distraction-free screen automatically on Start
                  </span>
                  <input
                    type="checkbox"
                    checked={autoDistractionFree}
                    onChange={(e) => setAutoDistractionFree(e.target.checked)}
                    className="w-4 h-4 accent-blue-600 rounded"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 text-xs cursor-pointer">
                  <span className="text-slate-700 dark:text-slate-300">
                    Auto-start break/next focus phase when timer hits 00:00
                  </span>
                  <input
                    type="checkbox"
                    checked={focusState.config.autoStartNextPhase}
                    onChange={(e) =>
                      onUpdateConfig({ autoStartNextPhase: e.target.checked })
                    }
                    className="w-4 h-4 accent-blue-600 rounded"
                  />
                </label>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* True Distraction-Free Full-Viewport Overlay */}
      {distractionFree && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Distraction-Free Focus Screen"
          data-testid="distraction-free-overlay"
          className="fixed inset-0 z-50 bg-[#080C14] text-slate-100 flex flex-col justify-between p-6 md:p-10"
        >
          <div className="flex items-center justify-between gap-4">
            <span className="text-xs font-mono uppercase tracking-widest text-slate-400">
              Distraction-Free Focus · {phaseLabel}
            </span>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void toggleBrowserFullscreen()}
                aria-label={isBrowserFullscreen ? 'Exit browser fullscreen' : 'Enter browser fullscreen'}
                className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                {isBrowserFullscreen ? (
                  <Minimize2 className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Maximize2 className="w-4 h-4" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">
                  {isBrowserFullscreen ? 'Windowed' : 'Fullscreen'}
                </span>
              </button>

              <button
                type="button"
                data-testid="exit-distraction-free-btn"
                onClick={exitDistractionFree}
                className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-100 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <X className="w-4 h-4" aria-hidden="true" />
                <span>Exit Distraction-Free</span>
              </button>
            </div>
          </div>

          <div className="flex-1 flex flex-col items-center justify-center text-center space-y-6">
            {focusState.focusLabel && (
              <p className="text-base md:text-lg font-medium text-slate-200 max-w-lg">
                {focusState.focusLabel}
              </p>
            )}

            <div className="relative inline-flex items-center justify-center">
              <CircularProgressRing
                progress={progress}
                size={280}
                strokeWidth={8}
                phase={focusState.phase}
              />
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <div
                  data-testid="distraction-free-clock"
                  className="font-mono text-6xl font-semibold tracking-tight tabular-nums text-white"
                >
                  {clockText}
                </div>
                <span className="mt-2 text-xs font-mono uppercase tracking-wider text-slate-400">
                  {phaseLabel} · {focusState.status === 'idle' ? 'Ready' : focusState.status}
                </span>
              </div>
            </div>

            {lastAlertCaption && (
              <p className="text-xs text-sky-300 max-w-md">{lastAlertCaption}</p>
            )}

            <div className="flex flex-wrap items-center justify-center gap-3">
              {focusState.status === 'running' ? (
                <button
                  type="button"
                  onClick={onPause}
                  className="min-h-[44px] px-6 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold inline-flex items-center gap-2"
                >
                  <Pause className="w-4 h-4" aria-hidden="true" />
                  <span>Pause</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onStart}
                  className="min-h-[44px] px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center gap-2"
                >
                  <Play className="w-4 h-4" aria-hidden="true" />
                  <span>{focusState.phaseStarted ? 'Resume' : `Start ${phaseLabel}`}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onReset}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-700 hover:border-slate-500 text-sm font-medium text-slate-200 inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
                <span>Reset</span>
              </button>

              <button
                type="button"
                onClick={onSkipPhase}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-700 hover:border-slate-500 text-sm font-medium text-slate-200 inline-flex items-center gap-1.5"
              >
                <SkipForward className="w-4 h-4" aria-hidden="true" />
                <span>{focusState.phase === 'focus' ? 'Skip to Break' : 'Skip to Focus'}</span>
              </button>
            </div>
          </div>

          <div className="text-center text-xs font-mono text-slate-500 tabular-nums">
            Completed today: {focusState.completedPomodoros} · Total focused: {focusState.totalFocusedMinutes} min · Press Esc to exit
          </div>
        </div>
      )}
    </>
  );
}
