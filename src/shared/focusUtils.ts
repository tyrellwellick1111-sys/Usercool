import type { FocusConfig, FocusPhase, FocusTimerState } from './types.ts';

export const DEFAULT_FOCUS_CONFIG: FocusConfig = {
  focusMinutes: 25,
  breakMinutes: 5,
  longBreakMinutes: 15,
  cyclesBeforeLongBreak: 4,
  spokenAlerts: true,
  autoStartNextPhase: false,
};

export const FOCUS_PRESETS: Array<{
  id: string;
  label: string;
  focusMinutes: number;
  breakMinutes: number;
  longBreakMinutes: number;
}> = [
  {
    id: 'classic-25-5',
    label: 'Classic 25 / 5',
    focusMinutes: 25,
    breakMinutes: 5,
    longBreakMinutes: 15,
  },
  {
    id: 'deep-50-10',
    label: 'Deep Work 50 / 10',
    focusMinutes: 50,
    breakMinutes: 10,
    longBreakMinutes: 20,
  },
  {
    id: 'sprint-15-3',
    label: 'Quick Sprint 15 / 3',
    focusMinutes: 15,
    breakMinutes: 3,
    longBreakMinutes: 10,
  },
];

export function clampFocusMinutes(value: unknown, fallback = 25): number {
  if (value === null || value === undefined || value === '') return fallback;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(120, Math.max(1, Math.round(num)));
}

export function clampBreakMinutes(value: unknown, fallback = 5): number {
  if (value === null || value === undefined || value === '') return fallback;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(60, Math.max(1, Math.round(num)));
}

export function clampCyclesBeforeLongBreak(value: unknown, fallback = 4): number {
  if (value === null || value === undefined || value === '') return fallback;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(8, Math.max(2, Math.round(num)));
}

export function normalizeFocusConfig(
  raw?: Partial<FocusConfig> | null
): FocusConfig {
  return {
    focusMinutes: clampFocusMinutes(
      raw?.focusMinutes,
      DEFAULT_FOCUS_CONFIG.focusMinutes
    ),
    breakMinutes: clampBreakMinutes(
      raw?.breakMinutes,
      DEFAULT_FOCUS_CONFIG.breakMinutes
    ),
    longBreakMinutes: clampBreakMinutes(
      raw?.longBreakMinutes,
      DEFAULT_FOCUS_CONFIG.longBreakMinutes
    ),
    cyclesBeforeLongBreak: clampCyclesBeforeLongBreak(
      raw?.cyclesBeforeLongBreak,
      DEFAULT_FOCUS_CONFIG.cyclesBeforeLongBreak
    ),
    spokenAlerts:
      typeof raw?.spokenAlerts === 'boolean'
        ? raw.spokenAlerts
        : DEFAULT_FOCUS_CONFIG.spokenAlerts,
    autoStartNextPhase:
      typeof raw?.autoStartNextPhase === 'boolean'
        ? raw.autoStartNextPhase
        : DEFAULT_FOCUS_CONFIG.autoStartNextPhase,
  };
}

export function getPhaseDurationMs(
  phase: FocusPhase,
  config: FocusConfig
): number {
  if (phase === 'focus') {
    return clampFocusMinutes(config.focusMinutes) * 60_000;
  }
  if (phase === 'long_break') {
    return clampBreakMinutes(config.longBreakMinutes) * 60_000;
  }
  return clampBreakMinutes(config.breakMinutes) * 60_000;
}

export function getPhaseLabel(phase: FocusPhase): string {
  if (phase === 'long_break') return 'Long Break';
  if (phase === 'break') return 'Break';
  return 'Focus';
}

export function buildPhaseStartSpeechText(
  phase: FocusPhase,
  config: FocusConfig,
  focusLabel?: string
): string {
  const cleanLabel = focusLabel?.trim()
    ? ` on ${focusLabel.trim().slice(0, 80)}`
    : '';
  if (phase === 'focus') {
    return `Focus session started for ${config.focusMinutes} ${
      config.focusMinutes === 1 ? 'minute' : 'minutes'
    }${cleanLabel}. Stay focused.`;
  }
  if (phase === 'long_break') {
    return `Long break started for ${config.longBreakMinutes} ${
      config.longBreakMinutes === 1 ? 'minute' : 'minutes'
    }. Step away and recharge.`;
  }
  return `Short break started for ${config.breakMinutes} ${
    config.breakMinutes === 1 ? 'minute' : 'minutes'
  }. Rest your eyes and stretch.`;
}

export function buildPhaseEndSpeechText(
  completedPhase: FocusPhase,
  nextPhase: FocusPhase,
  config: FocusConfig,
  focusLabel?: string
): string {
  const cleanLabel = focusLabel?.trim()
    ? ` for ${focusLabel.trim().slice(0, 80)}`
    : '';
  if (completedPhase === 'focus') {
    const breakMins =
      nextPhase === 'long_break'
        ? config.longBreakMinutes
        : config.breakMinutes;
    return `Focus session complete${cleanLabel}. Great work. Take a ${breakMins}-${
      breakMins === 1 ? 'minute' : 'minutes'
    } ${nextPhase === 'long_break' ? 'long break' : 'break'}.`;
  }
  return `Break complete. Ready for your next ${config.focusMinutes}-minute focus session${cleanLabel}.`;
}

export function createInitialFocusState(
  configInput?: Partial<FocusConfig> | null,
  overrides?: Partial<Pick<FocusTimerState, 'focusLabel' | 'linkedTaskId'>>
): FocusTimerState {
  const config = normalizeFocusConfig(configInput);
  const totalDurationMs = getPhaseDurationMs('focus', config);
  return {
    config,
    phase: 'focus',
    status: 'idle',
    phaseStarted: false,
    totalDurationMs,
    remainingMs: totalDurationMs,
    phaseEndsAtMs: null,
    completedPomodoros: 0,
    totalFocusedMinutes: 0,
    focusLabel: overrides?.focusLabel ?? '',
    linkedTaskId: overrides?.linkedTaskId ?? null,
  };
}

export function updateFocusConfig(
  state: FocusTimerState,
  patch: Partial<FocusConfig>
): FocusTimerState {
  const nextConfig = normalizeFocusConfig({ ...state.config, ...patch });
  if (state.status !== 'idle' || state.phaseStarted) {
    return {
      ...state,
      config: nextConfig,
    };
  }
  const nextTotalMs = getPhaseDurationMs(state.phase, nextConfig);
  return {
    ...state,
    config: nextConfig,
    totalDurationMs: nextTotalMs,
    remainingMs: nextTotalMs,
  };
}

export function startFocusTimer(
  state: FocusTimerState,
  nowMs = Date.now()
): {
  nextState: FocusTimerState;
  spokenAlertText: string | null;
} {
  if (state.status === 'running') {
    return { nextState: state, spokenAlertText: null };
  }

  const isFreshPhaseStart = !state.phaseStarted;
  const durationMs = Math.max(
    1000,
    isFreshPhaseStart
      ? getPhaseDurationMs(state.phase, state.config)
      : state.remainingMs
  );

  const spokenAlertText =
    isFreshPhaseStart && state.config.spokenAlerts
      ? buildPhaseStartSpeechText(state.phase, state.config, state.focusLabel)
      : null;

  return {
    nextState: {
      ...state,
      status: 'running',
      phaseStarted: true,
      totalDurationMs: isFreshPhaseStart ? durationMs : state.totalDurationMs,
      remainingMs: durationMs,
      phaseEndsAtMs: nowMs + durationMs,
    },
    spokenAlertText,
  };
}

export function pauseFocusTimer(
  state: FocusTimerState,
  nowMs = Date.now()
): FocusTimerState {
  if (state.status !== 'running') return state;
  const remainingMs =
    state.phaseEndsAtMs !== null
      ? Math.max(0, state.phaseEndsAtMs - nowMs)
      : state.remainingMs;
  return {
    ...state,
    status: 'paused',
    remainingMs,
    phaseEndsAtMs: null,
  };
}

export function resetFocusTimer(
  state: FocusTimerState,
  targetPhase?: FocusPhase
): FocusTimerState {
  const phase = targetPhase ?? state.phase;
  const totalDurationMs = getPhaseDurationMs(phase, state.config);
  return {
    ...state,
    phase,
    status: 'idle',
    phaseStarted: false,
    totalDurationMs,
    remainingMs: totalDurationMs,
    phaseEndsAtMs: null,
  };
}

export function resolveNextFocusPhase(
  currentPhase: FocusPhase,
  completedPomodorosAfter: number,
  cyclesBeforeLongBreak: number
): FocusPhase {
  if (currentPhase !== 'focus') {
    return 'focus';
  }
  if (
    cyclesBeforeLongBreak > 0 &&
    completedPomodorosAfter > 0 &&
    completedPomodorosAfter % cyclesBeforeLongBreak === 0
  ) {
    return 'long_break';
  }
  return 'break';
}

export function skipFocusPhase(
  state: FocusTimerState,
  nowMs = Date.now()
): {
  nextState: FocusTimerState;
  spokenAlertText: string | null;
} {
  const nextPhase: FocusPhase = state.phase === 'focus' ? 'break' : 'focus';
  const nextDurationMs = getPhaseDurationMs(nextPhase, state.config);
  const autoStart = state.config.autoStartNextPhase && state.status === 'running';
  const spokenAlertText =
    autoStart && state.config.spokenAlerts
      ? buildPhaseStartSpeechText(nextPhase, state.config, state.focusLabel)
      : null;

  return {
    nextState: {
      ...state,
      phase: nextPhase,
      status: autoStart ? 'running' : 'idle',
      phaseStarted: autoStart,
      totalDurationMs: nextDurationMs,
      remainingMs: nextDurationMs,
      phaseEndsAtMs: autoStart ? nowMs + nextDurationMs : null,
    },
    spokenAlertText,
  };
}

export function advanceFocusTick(
  state: FocusTimerState,
  nowMs = Date.now()
): {
  nextState: FocusTimerState;
  completedPhase: FocusPhase | null;
  spokenAlertText: string | null;
} {
  if (state.status !== 'running' || state.phaseEndsAtMs === null) {
    return {
      nextState: state,
      completedPhase: null,
      spokenAlertText: null,
    };
  }

  const remainingMs = Math.max(0, state.phaseEndsAtMs - nowMs);
  if (remainingMs > 0) {
    if (remainingMs === state.remainingMs) {
      return {
        nextState: state,
        completedPhase: null,
        spokenAlertText: null,
      };
    }
    return {
      nextState: {
        ...state,
        remainingMs,
      },
      completedPhase: null,
      spokenAlertText: null,
    };
  }

  // Current phase completed!
  const completedPhase = state.phase;
  const completedPomodoros =
    completedPhase === 'focus'
      ? state.completedPomodoros + 1
      : state.completedPomodoros;
  const addedMinutes =
    completedPhase === 'focus'
      ? Math.max(1, Math.round(state.totalDurationMs / 60_000))
      : 0;
  const nextPhase = resolveNextFocusPhase(
    completedPhase,
    completedPomodoros,
    state.config.cyclesBeforeLongBreak
  );
  const nextDurationMs = getPhaseDurationMs(nextPhase, state.config);
  const autoStartNext = state.config.autoStartNextPhase;
  const spokenAlertText = state.config.spokenAlerts
    ? buildPhaseEndSpeechText(
        completedPhase,
        nextPhase,
        state.config,
        state.focusLabel
      )
    : null;

  return {
    nextState: {
      ...state,
      phase: nextPhase,
      status: autoStartNext ? 'running' : 'idle',
      phaseStarted: autoStartNext,
      totalDurationMs: nextDurationMs,
      remainingMs: nextDurationMs,
      phaseEndsAtMs: autoStartNext ? nowMs + nextDurationMs : null,
      completedPomodoros,
      totalFocusedMinutes: state.totalFocusedMinutes + addedMinutes,
    },
    completedPhase,
    spokenAlertText,
  };
}

export function formatCountdownClock(ms: number): string {
  const safeSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function computeFocusProgressRatio(state: FocusTimerState): number {
  if (state.totalDurationMs <= 0) return 0;
  const elapsed = Math.max(0, state.totalDurationMs - state.remainingMs);
  return Math.min(1, Math.max(0, elapsed / state.totalDurationMs));
}
