import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  ListChecks,
  Mic,
  Play,
  Plus,
  ShieldAlert,
  Square,
  Trash2,
  Workflow,
  X,
  XCircle,
} from 'lucide-react';
import {
  AUTOMATION_STEP_LABELS,
  parsePlainWordRoutine,
  routineRequiresWriteConfirmation,
} from '../shared/automationUtils';
import { isValidHttpUrl } from '../shared/jarvisLogic';
import type {
  AutomationRoutine,
  AutomationRunLog,
  AutomationStepLog,
  AutomationTriggerType,
  GroundingSource,
} from '../shared/types';

export interface ActiveRoutineExecution {
  routineId: string;
  routineTitle: string;
  trigger: AutomationTriggerType;
  running: boolean;
  steps: AutomationStepLog[];
  finalRun?: AutomationRunLog;
  sources?: GroundingSource[];
  error?: string;
}

interface RoutinesViewProps {
  routines: AutomationRoutine[];
  automationRuns: AutomationRunLog[];
  privateMode: boolean;
  planPreviewRoutine: AutomationRoutine | null;
  planPreviewTrigger: AutomationTriggerType;
  activeExecution: ActiveRoutineExecution | null;
  onSelectPlanPreview: (
    routine: AutomationRoutine,
    trigger?: AutomationTriggerType
  ) => void;
  onClosePlanPreview: () => void;
  onRunRoutine: (
    routine: AutomationRoutine,
    options: { trigger: AutomationTriggerType; confirmedWrites: boolean }
  ) => Promise<void>;
  onStopRoutine: () => void;
  onCreateRoutine: (payload: {
    plainText: string;
    title?: string;
    voiceTrigger?: string;
    scheduleEnabled?: boolean;
    scheduleTimeIst?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  onUpdateRoutine: (
    id: string,
    patch: Partial<{
      scheduleEnabled: boolean;
      scheduleTimeIst: string;
      voiceTrigger: string;
    }>
  ) => Promise<{ ok: boolean; error?: string }>;
  onDeleteRoutine: (id: string) => Promise<{ ok: boolean; error?: string }>;
}

const SAMPLE_ROUTINE_TEXT =
  "Good morning routine: greet me, read today's tasks and reminders, give weather and top news, speak";

function formatIstTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return (
      new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      }).format(date) + ' IST'
    );
  } catch {
    return date.toLocaleString();
  }
}

function StepStatusBadge({ status }: { status: AutomationStepLog['status'] }) {
  if (status === 'completed') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
        <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
        completed
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/30">
        <XCircle className="w-3 h-3" aria-hidden="true" />
        failed
      </span>
    );
  }
  if (status === 'stopped') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
        <Square className="w-3 h-3" aria-hidden="true" />
        stopped
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-500/15 text-slate-600 dark:text-slate-300 border border-slate-500/30">
      skipped
    </span>
  );
}

function RunStatusBadge({ status }: { status: AutomationRunLog['status'] }) {
  const styles =
    status === 'completed'
      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
      : status === 'partial'
        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
        : status === 'stopped'
          ? 'bg-slate-500/15 text-slate-700 dark:text-slate-200 border-slate-500/30'
          : 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/30';
  return (
    <span
      className={`px-2 py-0.5 rounded-md text-[11px] font-semibold uppercase tracking-wide border ${styles}`}
    >
      {status}
    </span>
  );
}

export function RoutinesView({
  routines,
  automationRuns,
  privateMode,
  planPreviewRoutine,
  planPreviewTrigger,
  activeExecution,
  onSelectPlanPreview,
  onClosePlanPreview,
  onRunRoutine,
  onStopRoutine,
  onCreateRoutine,
  onUpdateRoutine,
  onDeleteRoutine,
}: RoutinesViewProps) {
  const [plainText, setPlainText] = useState('');
  const [customTitle, setCustomTitle] = useState('');
  const [voiceTrigger, setVoiceTrigger] = useState('');
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleTimeIst, setScheduleTimeIst] = useState('08:00');
  const [formError, setFormError] = useState<string | null>(null);
  const [formNotice, setFormNotice] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [confirmWritesChecked, setConfirmWritesChecked] = useState(false);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const livePreview = useMemo(() => {
    if (!plainText.trim()) return null;
    return parsePlainWordRoutine({
      plainText,
      title: customTitle,
      voiceTrigger,
      scheduleEnabled,
      scheduleTimeIst,
    });
  }, [plainText, customTitle, voiceTrigger, scheduleEnabled, scheduleTimeIst]);

  const previewNeedsWriteConfirm = useMemo(() => {
    if (!planPreviewRoutine || privateMode) return false;
    return routineRequiresWriteConfirmation(planPreviewRoutine.steps);
  }, [planPreviewRoutine, privateMode]);

  const handleOpenPreview = (
    routine: AutomationRoutine,
    trigger: AutomationTriggerType = 'button'
  ) => {
    setConfirmWritesChecked(false);
    setFormError(null);
    onSelectPlanPreview(routine, trigger);
  };

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormNotice(null);

    if (privateMode) {
      setFormError('Private Mode is ON: routines cannot be saved.');
      return;
    }
    if (!plainText.trim()) {
      setFormError('Enter your routine steps in plain words.');
      return;
    }

    setIsSaving(true);
    const res = await onCreateRoutine({
      plainText: plainText.trim(),
      title: customTitle.trim() || undefined,
      voiceTrigger: voiceTrigger.trim() || undefined,
      scheduleEnabled,
      scheduleTimeIst,
    });
    setIsSaving(false);

    if (!res.ok) {
      setFormError(res.error || 'Could not save routine.');
      return;
    }

    setPlainText('');
    setCustomTitle('');
    setVoiceTrigger('');
    setScheduleEnabled(false);
    setScheduleTimeIst('08:00');
    setFormNotice('Saved routine to workspace.');
  };

  const handleScheduleToggle = async (routine: AutomationRoutine) => {
    setFormError(null);
    setFormNotice(null);
    const res = await onUpdateRoutine(routine.id, {
      scheduleEnabled: !routine.scheduleEnabled,
      scheduleTimeIst: routine.scheduleTimeIst,
    });
    if (!res.ok) {
      setFormError(res.error || 'Could not update schedule.');
    }
  };

  const handleScheduleTimeChange = async (
    routine: AutomationRoutine,
    nextTime: string
  ) => {
    setFormError(null);
    const res = await onUpdateRoutine(routine.id, {
      scheduleTimeIst: nextTime,
      scheduleEnabled: routine.scheduleEnabled,
    });
    if (!res.ok) {
      setFormError(res.error || 'Could not update IST schedule time.');
    }
  };

  const isRunning = Boolean(activeExecution?.running);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 lg:px-8 py-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 flex items-center gap-2.5">
              <Workflow className="w-6 h-6 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              Automation Routines
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Build safe plain-word routines limited to whitelisted steps: read tasks/reminders,
              create task, create reminder, search web, summarize, and speak.
            </p>
          </div>
          {isRunning && (
            <button
              type="button"
              onClick={onStopRoutine}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shrink-0 shadow-sm"
            >
              <Square className="w-4 h-4 fill-current" aria-hidden="true" />
              Stop Routine
            </button>
          )}
        </div>

        {privateMode && (
          <div className="p-3.5 rounded-xl border border-purple-500/40 bg-purple-500/10 text-purple-800 dark:text-purple-200 text-sm">
            Private Mode is ON: you can run read-only routines, but new routines, task/reminder
            writes, and run logs are not saved.
          </div>
        )}

        {formError && (
          <div
            role="alert"
            className="p-3.5 rounded-xl border border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300 text-sm flex items-start justify-between gap-3"
          >
            <span>{formError}</span>
            <button
              type="button"
              onClick={() => setFormError(null)}
              aria-label="Dismiss error"
              className="p-1 hover:bg-red-500/20 rounded-md"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {formNotice && (
          <div className="p-3.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-sm flex items-start justify-between gap-3">
            <span>{formNotice}</span>
            <button
              type="button"
              onClick={() => setFormNotice(null)}
              aria-label="Dismiss notice"
              className="p-1 hover:bg-emerald-500/20 rounded-md"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Plan Preview & Write Confirmation Card */}
        {planPreviewRoutine && (
          <section
            aria-label="Execution Plan Preview"
            data-testid="routine-plan-preview"
            className="rounded-2xl border-2 border-blue-500/50 bg-white dark:bg-[#121822] p-5 shadow-sm space-y-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold uppercase tracking-wide bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30">
                    Plan Preview
                  </span>
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                    Trigger: {planPreviewTrigger}
                  </span>
                </div>
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100 mt-1.5">
                  {planPreviewRoutine.title}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Review every whitelisted step before running.
                </p>
              </div>
              <button
                type="button"
                onClick={onClosePlanPreview}
                disabled={isRunning}
                className="min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                Close Plan
              </button>
            </div>

            <ol className="space-y-2">
              {planPreviewRoutine.steps.map((step, index) => (
                <li
                  key={step.id}
                  className="flex items-start gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17]/60"
                >
                  <span className="w-6 h-6 rounded-full bg-blue-600/15 text-blue-700 dark:text-blue-300 text-xs font-semibold flex items-center justify-center shrink-0 mt-0.5">
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {step.label}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        {AUTOMATION_STEP_LABELS[step.kind]}
                      </span>
                      {(step.kind === 'create_task' || step.kind === 'create_reminder') && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                          Creates data
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ol>

            {previewNeedsWriteConfirm && (
              <label className="flex items-start gap-3 p-3.5 rounded-xl border border-amber-500/40 bg-amber-500/10 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmWritesChecked}
                  onChange={(e) => setConfirmWritesChecked(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-amber-600 rounded"
                />
                <span className="text-sm text-amber-900 dark:text-amber-200">
                  <strong>Confirmation required:</strong> this routine creates new tasks or
                  reminders. Check this box to confirm writing them to your workspace.
                </span>
              </label>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                disabled={isRunning || (previewNeedsWriteConfirm && !confirmWritesChecked)}
                onClick={() =>
                  void onRunRoutine(planPreviewRoutine, {
                    trigger: planPreviewTrigger,
                    confirmedWrites: previewNeedsWriteConfirm ? confirmWritesChecked : true,
                  })
                }
                className="min-h-[44px] px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium inline-flex items-center gap-2"
              >
                <Play className="w-4 h-4" aria-hidden="true" />
                {isRunning
                  ? 'Running...'
                  : previewNeedsWriteConfirm
                    ? 'Confirm & Run Routine'
                    : 'Run Routine Now'}
              </button>

              {isRunning && (
                <button
                  type="button"
                  onClick={onStopRoutine}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-medium inline-flex items-center gap-2"
                >
                  <Square className="w-4 h-4 fill-current" aria-hidden="true" />
                  Stop
                </button>
              )}
            </div>
          </section>
        )}

        {/* Active or Latest Execution Result */}
        {activeExecution && (
          <section
            aria-label="Routine Execution Progress"
            data-testid="routine-execution-card"
            className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                    {activeExecution.routineTitle}
                  </h2>
                  {activeExecution.finalRun ? (
                    <RunStatusBadge status={activeExecution.finalRun.status} />
                  ) : (
                    <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold uppercase bg-blue-500/15 text-blue-600 dark:text-blue-300 border border-blue-500/30">
                      running
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Triggered by {activeExecution.trigger}
                </p>
              </div>
              {activeExecution.running && (
                <button
                  type="button"
                  onClick={onStopRoutine}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-medium inline-flex items-center gap-2"
                >
                  <Square className="w-4 h-4 fill-current" aria-hidden="true" />
                  Stop
                </button>
              )}
            </div>

            {activeExecution.error && (
              <div className="p-3 rounded-xl border border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300 text-sm">
                {activeExecution.error}
              </div>
            )}

            <div className="space-y-2">
              {activeExecution.steps.map((step) => (
                <div
                  key={`${step.stepId}-${step.executedAt}`}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17]/60 space-y-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {step.label}
                    </span>
                    <StepStatusBadge status={step.status} />
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{step.detail}</p>
                  {step.output && (
                    <pre className="mt-1.5 text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap font-sans bg-white/70 dark:bg-[#121822] p-2.5 rounded-lg border border-slate-200/70 dark:border-slate-800">
                      {step.output}
                    </pre>
                  )}
                </div>
              ))}
            </div>

            {activeExecution.sources && activeExecution.sources.length > 0 && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-2">
                  Verified Web Sources
                </p>
                <div className="flex flex-wrap gap-2">
                  {activeExecution.sources
                    .filter((src) => isValidHttpUrl(src.uri))
                    .map((src) => (
                      <a
                        key={src.uri}
                        href={src.uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-blue-600 dark:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <span>{src.title}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                      </a>
                    ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Saved Routines + Plain-Word Builder */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Plain-Word Routine Builder */}
          <section className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] p-5 space-y-4 h-fit">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Plus className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                New Plain-Word Routine
              </h2>
              <button
                type="button"
                onClick={() => setPlainText(SAMPLE_ROUTINE_TEXT)}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
              >
                Use sample
              </button>
            </div>

            <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-3.5">
              <div>
                <label
                  htmlFor="routine-plain-input"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Routine in plain words
                </label>
                <textarea
                  id="routine-plain-input"
                  rows={3}
                  value={plainText}
                  onChange={(e) => setPlainText(e.target.value)}
                  placeholder="e.g. Good morning routine: greet me, read today's tasks and reminders, give weather and top news"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] px-3 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="routine-title-input"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Title (optional)
                  </label>
                  <input
                    id="routine-title-input"
                    type="text"
                    value={customTitle}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    placeholder="Auto from before ':'"
                    className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label
                    htmlFor="routine-voice-trigger"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Voice phrase (optional)
                  </label>
                  <input
                    id="routine-voice-trigger"
                    type="text"
                    value={voiceTrigger}
                    onChange={(e) => setVoiceTrigger(e.target.value)}
                    placeholder="e.g. good morning routine"
                    className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={scheduleEnabled}
                    onChange={(e) => setScheduleEnabled(e.target.checked)}
                    className="w-4 h-4 accent-blue-600 rounded"
                  />
                  Schedule daily (IST)
                </label>
                <input
                  type="time"
                  aria-label="Scheduled IST time"
                  value={scheduleTimeIst}
                  onChange={(e) => setScheduleTimeIst(e.target.value)}
                  disabled={!scheduleEnabled}
                  className="min-h-[40px] rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100 disabled:opacity-50"
                />
              </div>

              {/* Live Whitelist Preview */}
              {livePreview && (
                <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17]/70 space-y-2">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Parsed Whitelisted Steps ({livePreview.routine?.steps.length ?? 0})
                  </p>
                  {livePreview.routine && livePreview.routine.steps.length > 0 && (
                    <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                      {livePreview.routine.steps.map((s, idx) => (
                        <li key={s.id} className="flex items-center gap-2">
                          <span className="font-mono text-blue-600 dark:text-blue-400">
                            {idx + 1}.
                          </span>
                          <span>{s.label}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {livePreview.rejectedClauses.length > 0 && (
                    <div className="p-2.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300 text-xs flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>
                        Blocked non-whitelisted step(s):{' '}
                        <strong>{livePreview.rejectedClauses.join(', ')}</strong>. Remove these
                        before saving.
                      </span>
                    </div>
                  )}
                  {!livePreview.ok && livePreview.error && livePreview.rejectedClauses.length === 0 && (
                    <p className="text-xs text-amber-700 dark:text-amber-300">
                      {livePreview.error}
                    </p>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={
                  isSaving ||
                  privateMode ||
                  !plainText.trim() ||
                  Boolean(livePreview && (!livePreview.ok || livePreview.rejectedClauses.length > 0))
                }
                className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium"
              >
                {isSaving ? 'Saving Routine...' : 'Save Routine'}
              </button>
            </form>
          </section>

          {/* Right: Saved Routines List */}
          <section className="lg:col-span-7 space-y-3">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <ListChecks className="w-4 h-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              Saved Routines ({routines.length})
            </h2>

            {routines.map((routine) => {
              const hasWriteSteps = routineRequiresWriteConfirmation(routine.steps);
              return (
                <article
                  key={routine.id}
                  data-testid={`routine-card-${routine.id}`}
                  className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] p-4 space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                          {routine.title}
                        </h3>
                        {routine.builtIn && (
                          <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30">
                            Built-in
                          </span>
                        )}
                        {hasWriteSteps && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                            <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                            Confirms writes
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                        {routine.plainText}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleOpenPreview(routine, 'button')}
                        disabled={isRunning}
                        className="min-h-[42px] px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs sm:text-sm font-medium inline-flex items-center gap-1.5"
                      >
                        <Play className="w-3.5 h-3.5" aria-hidden="true" />
                        Preview Plan
                      </button>

                      {!routine.builtIn && (
                        <button
                          type="button"
                          onClick={() => {
                            void onDeleteRoutine(routine.id).then((r) => {
                              if (!r.ok && r.error) setFormError(r.error);
                            });
                          }}
                          disabled={isRunning || privateMode}
                          aria-label={`Delete routine ${routine.title}`}
                          className="min-h-[42px] min-w-[42px] p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 hover:bg-red-500/10 disabled:opacity-50 inline-flex items-center justify-center"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Step chips & Triggers */}
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
                      <Mic className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                      Say: &ldquo;run {routine.voiceTrigger}&rdquo;
                    </span>

                    <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={routine.scheduleEnabled}
                        disabled={privateMode}
                        onChange={() => void handleScheduleToggle(routine)}
                        className="w-3.5 h-3.5 accent-blue-600 rounded"
                      />
                      <Clock className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                      <span>IST Schedule</span>
                    </label>

                    {routine.scheduleEnabled && (
                      <input
                        type="time"
                        aria-label={`${routine.title} IST schedule time`}
                        value={routine.scheduleTimeIst}
                        disabled={privateMode}
                        onChange={(e) =>
                          void handleScheduleTimeChange(routine, e.target.value)
                        }
                        className="min-h-[34px] rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] px-2 py-1 text-xs text-slate-900 dark:text-slate-100"
                      />
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        </div>

        {/* Run Logs History */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
              Routine Run Logs ({automationRuns.length})
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Every run logs honest step outcomes
            </span>
          </div>

          {automationRuns.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              No routine runs logged yet. Preview a routine plan and run it to see verified step
              results here.
            </p>
          ) : (
            <div className="space-y-3">
              {automationRuns.slice(0, 15).map((run) => {
                const isExpanded = expandedRunId === run.id;
                return (
                  <article
                    key={run.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0F17]/60 p-3.5 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {run.routineTitle}
                        </span>
                        <RunStatusBadge status={run.status} />
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          {run.trigger} · {formatIstTimestamp(run.finishedAt)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedRunId((curr) => (curr === run.id ? null : run.id))
                        }
                        className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        {isExpanded ? 'Hide steps' : `View steps (${run.steps.length})`}
                      </button>
                    </div>

                    <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
                      {run.summary}
                    </p>

                    {isExpanded && (
                      <div className="pt-2 space-y-1.5 border-t border-slate-200 dark:border-slate-800">
                        {run.steps.map((step) => (
                          <div
                            key={`${run.id}-${step.stepId}`}
                            className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs p-2 rounded-lg bg-white dark:bg-[#121822] border border-slate-200/70 dark:border-slate-800"
                          >
                            <div>
                              <span className="font-medium text-slate-800 dark:text-slate-200">
                                {step.label}
                              </span>
                              <span className="text-slate-500 dark:text-slate-400">
                                {' '}
                                — {step.detail}
                              </span>
                            </div>
                            <StepStatusBadge status={step.status} />
                          </div>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
