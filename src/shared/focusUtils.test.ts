import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FOCUS_CONFIG,
  advanceFocusTick,
  clampBreakMinutes,
  clampFocusMinutes,
  computeFocusProgressRatio,
  createInitialFocusState,
  formatCountdownClock,
  pauseFocusTimer,
  resetFocusTimer,
  skipFocusPhase,
  startFocusTimer,
  updateFocusConfig,
} from './focusUtils.ts';

test('focusUtils defaults to 25/5 Pomodoro with spoken alerts enabled and clamps bounds', () => {
  assert.equal(DEFAULT_FOCUS_CONFIG.focusMinutes, 25);
  assert.equal(DEFAULT_FOCUS_CONFIG.breakMinutes, 5);
  assert.equal(DEFAULT_FOCUS_CONFIG.spokenAlerts, true);

  assert.equal(clampFocusMinutes(0), 1);
  assert.equal(clampFocusMinutes(500), 120);
  assert.equal(clampFocusMinutes('invalid', 25), 25);

  assert.equal(clampBreakMinutes(0), 1);
  assert.equal(clampBreakMinutes(99), 60);
  assert.equal(clampBreakMinutes(null, 5), 5);

  const initial = createInitialFocusState();
  assert.equal(initial.phase, 'focus');
  assert.equal(initial.status, 'idle');
  assert.equal(initial.remainingMs, 25 * 60_000);
  assert.equal(formatCountdownClock(initial.remainingMs), '25:00');
});

test('focusUtils speaks start alert only on fresh start, not pause/resume, and updates idle duration', () => {
  let state = createInitialFocusState(
    { focusMinutes: 15, breakMinutes: 3, spokenAlerts: true },
    { focusLabel: 'Linear Algebra' }
  );
  assert.equal(formatCountdownClock(state.remainingMs), '15:00');

  state = updateFocusConfig(state, { focusMinutes: 20 });
  assert.equal(state.remainingMs, 20 * 60_000);

  const started = startFocusTimer(state, 1000);
  assert.equal(started.nextState.status, 'running');
  assert.equal(started.nextState.phaseStarted, true);
  assert.match(started.spokenAlertText ?? '', /Focus session started for 20 minutes on Linear Algebra/);

  const paused = pauseFocusTimer(started.nextState, 5000);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.remainingMs, 20 * 60_000 - 4000);

  const resumed = startFocusTimer(paused, 9000);
  assert.equal(resumed.nextState.status, 'running');
  assert.equal(resumed.spokenAlertText, null);
});

test('focusUtils completes focus cycles, transitions to break and long break, and speaks end alerts', () => {
  let state = createInitialFocusState({
    focusMinutes: 1,
    breakMinutes: 1,
    longBreakMinutes: 2,
    cyclesBeforeLongBreak: 2,
    spokenAlerts: true,
    autoStartNextPhase: false,
  });

  // Cycle 1: Focus -> Short Break
  const start1 = startFocusTimer(state, 0);
  state = start1.nextState;

  const mid = advanceFocusTick(state, 30_000);
  assert.equal(mid.completedPhase, null);
  assert.equal(mid.spokenAlertText, null);
  assert.equal(mid.nextState.remainingMs, 30_000);
  assert.equal(computeFocusProgressRatio(mid.nextState), 0.5);

  const done1 = advanceFocusTick(mid.nextState, 60_000);
  assert.equal(done1.completedPhase, 'focus');
  assert.equal(done1.nextState.phase, 'break');
  assert.equal(done1.nextState.status, 'idle');
  assert.equal(done1.nextState.completedPomodoros, 1);
  assert.equal(done1.nextState.totalFocusedMinutes, 1);
  assert.match(done1.spokenAlertText ?? '', /Focus session complete.*Take a 1-minute break/i);

  // Break -> Focus
  const startBreak = startFocusTimer(done1.nextState, 70_000);
  assert.match(startBreak.spokenAlertText ?? '', /Short break started for 1 minute/i);
  const doneBreak = advanceFocusTick(startBreak.nextState, 130_000);
  assert.equal(doneBreak.completedPhase, 'break');
  assert.equal(doneBreak.nextState.phase, 'focus');
  assert.match(doneBreak.spokenAlertText ?? '', /Break complete/i);

  // Cycle 2: Focus -> Long Break (cyclesBeforeLongBreak = 2)
  const start2 = startFocusTimer(doneBreak.nextState, 140_000);
  const done2 = advanceFocusTick(start2.nextState, 200_000);
  assert.equal(done2.completedPhase, 'focus');
  assert.equal(done2.nextState.phase, 'long_break');
  assert.equal(done2.nextState.completedPomodoros, 2);
  assert.match(done2.spokenAlertText ?? '', /2-minutes long break/i);

  // Skip and reset behave cleanly
  const skipped = skipFocusPhase(done2.nextState, 205_000);
  assert.equal(skipped.nextState.phase, 'focus');
  assert.equal(skipped.nextState.status, 'idle');

  const reset = resetFocusTimer(skipped.nextState, 'focus');
  assert.equal(reset.remainingMs, 60_000);
  assert.equal(reset.phaseStarted, false);
});
