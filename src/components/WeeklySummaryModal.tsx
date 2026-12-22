import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  Check,
  CheckCircle2,
  Copy,
  Volume2,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type { WeeklySummaryReport } from '../shared/types';

interface WeeklySummaryModalProps {
  open: boolean;
  report: WeeklySummaryReport;
  onClose: () => void;
  onSpeakSummary: (text: string) => void;
  onSendSummaryToChat?: () => void;
}

export function WeeklySummaryModal({
  open,
  report,
  onClose,
  onSpeakSummary,
  onSendSummaryToChat,
}: WeeklySummaryModalProps) {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const totalCompleted =
    report.completedTasks.length + report.completedReminders.length;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(report.plainText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="weekly-summary-title"
      data-testid="weekly-summary-modal"
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] text-slate-900 dark:text-slate-100 shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="space-y-0.5">
            <h2
              id="weekly-summary-title"
              className="font-display text-lg font-semibold flex items-center gap-2"
            >
              <CalendarDays className="w-5 h-5 text-blue-500" aria-hidden="true" />
              <span>Weekly Summary</span>
            </h2>
            <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
              {report.windowLabel}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close weekly summary"
            className="min-h-[40px] min-w-[40px] rounded-xl border border-slate-200 dark:border-slate-700 hover:border-slate-400 inline-flex items-center justify-center text-slate-600 dark:text-slate-300"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          {/* 1. What you completed */}
          <section className="p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                <span>What You Completed</span>
              </h3>
              <span className="text-xs font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                {totalCompleted} item{totalCompleted === 1 ? '' : 's'}
                {report.completedRoutinesCount > 0
                  ? ` · ${report.completedRoutinesCount} routine${
                      report.completedRoutinesCount === 1 ? '' : 's'
                    }`
                  : ''}
              </span>
            </div>

            {totalCompleted === 0 ? (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                No tasks or reminders were marked completed in the last 7 days.
              </p>
            ) : (
              <ul className="space-y-1.5 text-xs text-slate-800 dark:text-slate-200">
                {[...report.completedTasks, ...report.completedReminders]
                  .slice(0, 10)
                  .map((item) => (
                    <li key={item.id} className="flex items-center justify-between gap-2">
                      <span className="truncate">• {item.title}</span>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                        {item.kind === 'reminder' ? 'Reminder' : 'Task'}
                      </span>
                    </li>
                  ))}
              </ul>
            )}
          </section>

          {/* 2. What slipped */}
          <section className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                <span>What Slipped</span>
              </h3>
              <span className="text-xs font-mono tabular-nums text-amber-700 dark:text-amber-300">
                {report.slippedItems.length} item
                {report.slippedItems.length === 1 ? '' : 's'}
              </span>
            </div>

            {report.slippedItems.length === 0 ? (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Nothing slipped — zero overdue tasks or missed reminders.
              </p>
            ) : (
              <ul className="space-y-1.5 text-xs text-slate-800 dark:text-slate-200">
                {report.slippedItems.slice(0, 10).map((entry) => (
                  <li
                    key={entry.task.id}
                    className="flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="font-medium">• {entry.task.title}</span>
                    <span className="font-mono text-[11px] text-amber-700 dark:text-amber-300">
                      {entry.reason}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 3. What to do next */}
          <section className="p-4 rounded-xl border border-blue-500/30 bg-blue-500/5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-blue-800 dark:text-blue-300 flex items-center gap-1.5">
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
                <span>What To Do Next</span>
              </h3>
              <span className="text-xs font-mono tabular-nums text-blue-700 dark:text-blue-300">
                {report.nextActions.length} prioritized
              </span>
            </div>

            {report.nextActions.length === 0 ? (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Your queue is completely clear right now.
              </p>
            ) : (
              <ul className="space-y-1.5 text-xs text-slate-800 dark:text-slate-200">
                {report.nextActions.map((entry) => (
                  <li
                    key={entry.task.id}
                    className="flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="font-medium">• {entry.task.title}</span>
                    <span className="font-mono text-[11px] text-blue-700 dark:text-blue-300">
                      {entry.reason}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0E131D]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onSpeakSummary(report.plainText)}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5"
            >
              <Volume2 className="w-4 h-4" aria-hidden="true" />
              <span>Listen</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5"
            >
              {copied ? (
                <Check className="w-4 h-4 text-emerald-500" aria-hidden="true" />
              ) : (
                <Copy className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
            {onSendSummaryToChat && (
              <button
                type="button"
                onClick={onSendSummaryToChat}
                className="min-h-[40px] px-3.5 py-2 rounded-xl border border-blue-500/40 bg-blue-500/10 text-xs font-medium text-blue-700 dark:text-blue-300"
              >
                Post to Chat
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
