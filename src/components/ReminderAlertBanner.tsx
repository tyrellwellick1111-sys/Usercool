import { AlertCircle, BellRing, Check, Clock, Mic } from 'lucide-react';
import { formatIstDueLabel, formatIstTimeWithSeconds } from '../shared/reminderUtils';
import type { TaskItem } from '../shared/types';

interface ReminderAlertBannerProps {
  activeReminder: TaskItem | null;
  alertRepeatCount?: number;
  alertPausedForMic?: boolean;
  missedReminders: TaskItem[];
  onSnooze: (taskId: string, minutes?: number) => Promise<void> | void;
  onComplete: (taskId: string) => Promise<void> | void;
  onDismissMissed: (taskId: string) => Promise<void> | void;
}

export function ReminderAlertBanner({
  activeReminder,
  alertRepeatCount = 1,
  alertPausedForMic = false,
  missedReminders,
  onSnooze,
  onComplete,
  onDismissMissed,
}: ReminderAlertBannerProps) {
  if (!activeReminder && missedReminders.length === 0) {
    return null;
  }

  return (
    <>
      {activeReminder && (
        <div
          data-testid="active-reminder-alert"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="active-reminder-title"
          className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4 sm:p-6"
        >
          <div className="w-full max-w-lg rounded-3xl border border-blue-500/50 bg-[#0E131D] text-slate-100 p-6 sm:p-8 shadow-2xl space-y-6 text-center">
            <div className="flex flex-col items-center gap-3">
              <div className="w-16 h-16 rounded-2xl bg-blue-600/20 border border-blue-500/50 flex items-center justify-center text-blue-400 animate-pulse">
                <BellRing className="w-8 h-8" aria-hidden="true" />
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2">
                <span className="px-2.5 py-0.5 rounded-md bg-blue-600/25 border border-blue-500/40 text-xs font-semibold uppercase tracking-wider text-blue-300">
                  Reminder Alert
                </span>
                {activeReminder.repeat && activeReminder.repeat !== 'none' && (
                  <span className="px-2.5 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-xs font-medium uppercase text-slate-300">
                    {activeReminder.repeat}
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-2">
              <h2
                id="active-reminder-title"
                className="font-display text-2xl sm:text-3xl font-semibold text-white break-words"
              >
                {activeReminder.title}
              </h2>
              <p className="text-sm font-mono text-blue-300">
                {activeReminder.remindAt
                  ? `${formatIstTimeWithSeconds(activeReminder.remindAt)} IST (${formatIstDueLabel(activeReminder.remindAt)})`
                  : activeReminder.dueLabel}
              </p>
              {activeReminder.notes && (
                <p className="text-sm text-slate-300 max-w-md mx-auto">
                  {activeReminder.notes}
                </p>
              )}
            </div>

            <div className="px-3.5 py-2 rounded-xl bg-slate-900/90 border border-slate-800 text-xs text-slate-300 flex flex-wrap items-center justify-center gap-2">
              {alertPausedForMic ? (
                <>
                  <Mic className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span className="text-amber-300">
                    Listening to mic — voice alert paused until you finish
                  </span>
                </>
              ) : (
                <span>
                  Alert #{alertRepeatCount} · Repeating every 10s until Done or Snooze
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              <button
                type="button"
                onClick={() => void onComplete(activeReminder.id)}
                className="min-h-[52px] px-4 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Check className="w-4 h-4" aria-hidden="true" />
                <span>Done</span>
              </button>

              <button
                type="button"
                onClick={() => void onSnooze(activeReminder.id, 5)}
                className="min-h-[52px] px-4 rounded-2xl border border-blue-500/50 bg-blue-500/15 hover:bg-blue-500/25 text-blue-200 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Clock className="w-4 h-4" aria-hidden="true" />
                <span>Snooze 5 min</span>
              </button>

              <button
                type="button"
                onClick={() => void onSnooze(activeReminder.id, 10)}
                className="min-h-[52px] px-4 rounded-2xl border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-100 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Clock className="w-4 h-4" aria-hidden="true" />
                <span>Snooze 10 min</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {missedReminders.length > 0 && (
        <div className="px-4 md:px-8 pt-3 shrink-0">
          <div
            data-testid="missed-reminders-banner"
            role="status"
            className="max-w-5xl mx-auto p-3 rounded-2xl border border-amber-500/45 bg-amber-500/10 text-amber-950 dark:text-amber-100 space-y-2"
          >
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Missed Reminders ({missedReminders.length})</span>
            </div>
            <div className="space-y-2">
              {missedReminders.slice(0, 4).map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs bg-white/60 dark:bg-[#121822]/80 px-3 py-2 rounded-xl border border-amber-500/30"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {item.title}
                    </span>{' '}
                    <span className="font-mono text-amber-800 dark:text-amber-300">
                      ({item.remindAt ? formatIstDueLabel(item.remindAt) : item.dueLabel} · Missed)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void onSnooze(item.id, 5)}
                      className="min-h-[30px] px-2.5 rounded-lg border border-amber-500/40 font-medium hover:bg-amber-500/15"
                    >
                      Snooze 5 min
                    </button>
                    <button
                      type="button"
                      onClick={() => void onSnooze(item.id, 10)}
                      className="min-h-[30px] px-2.5 rounded-lg border border-amber-500/40 font-medium hover:bg-amber-500/15"
                    >
                      Snooze 10 min
                    </button>
                    <button
                      type="button"
                      onClick={() => void onComplete(item.id)}
                      className="min-h-[30px] px-2.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium"
                    >
                      Done
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDismissMissed(item.id)}
                      aria-label={`Dismiss missed reminder ${item.title}`}
                      className="min-h-[30px] px-2 rounded-lg border border-amber-500/30 text-amber-800 dark:text-amber-200 hover:bg-amber-500/15"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
