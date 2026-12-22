import {
  AlertTriangle,
  Bell,
  Calculator,
  Check,
  Clock,
  Pencil,
  Plus,
  Repeat,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  detectSensitiveData,
  evaluateMathExpression,
  findExactTaskMatch,
} from '../shared/jarvisLogic';
import {
  formatIstDueLabel,
  formatReminderConfirmationText,
  formatReminderCountdown,
  getEffectiveReminderIso,
  getTaskPageBucket,
  parseIstDateTimeFromText,
  type TasksPageBucket,
} from '../shared/reminderUtils';
import type {
  NoteItem,
  ReminderRepeat,
  SensitiveDataMatch,
  TaskItem,
  TaskKind,
  TaskPriority,
} from '../shared/types';
import {
  type BrowserNotificationPermissionState,
  getBrowserNotificationPermission,
  istDatetimeLocalToIso,
  requestBrowserNotificationPermission,
  toIstDatetimeLocalValue,
} from '../utils/reminderAlert';

export interface DeleteTaskOutcome {
  ok: boolean;
  status: 'verified' | 'failed';
  detail: string;
}

interface TasksViewProps {
  tasks: TaskItem[];
  notes: NoteItem[];
  privateMode?: boolean;
  onCreateTask: (payload: {
    title: string;
    notes: string;
    priority: TaskPriority;
    dueLabel: string;
    kind?: TaskKind;
    remindAt?: string | null;
    repeat?: ReminderRepeat;
    allowSensitive?: boolean;
  }) => Promise<boolean>;
  onUpdateTask?: (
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
  ) => Promise<{ ok: boolean; error?: string }>;
  onSnoozeTask?: (id: string, minutes?: number) => Promise<void>;
  onToggleTaskStatus: (task: TaskItem) => Promise<void>;
  onDeleteTask: (id: string) => Promise<DeleteTaskOutcome | void>;
  onDeleteTaskExact?: (identifier: string) => Promise<DeleteTaskOutcome>;
  onCreateNote: (payload: {
    title: string;
    content: string;
    tags: string[];
    allowSensitive?: boolean;
  }) => Promise<boolean>;
  onDeleteNote: (id: string) => Promise<void>;
  fetchWithAuth?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

type OperationsSection = 'tasks' | 'notes' | 'utilities';
type TaskBucketFilter = TasksPageBucket | 'all';

export function TasksView({
  tasks,
  notes: savedNotes,
  privateMode = false,
  onCreateTask,
  onUpdateTask,
  onSnoozeTask,
  onToggleTaskStatus,
  onDeleteTask,
  onDeleteTaskExact,
  onCreateNote,
  onDeleteNote,
  fetchWithAuth = fetch,
}: TasksViewProps) {
  const [section, setSection] = useState<OperationsSection>('tasks');

  // Task & Reminder state
  const [filter, setFilter] = useState<TaskBucketFilter>('today');
  const [itemKind, setItemKind] = useState<TaskKind>('task');
  const [title, setTitle] = useState('');
  const [taskNotes, setTaskNotes] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [dueLabel, setDueLabel] = useState('Today');
  const [remindLocalIst, setRemindLocalIst] = useState('');
  const [repeat, setRepeat] = useState<ReminderRepeat>('none');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [pendingSensitiveTask, setPendingSensitiveTask] = useState<{
    payload: {
      title: string;
      notes: string;
      priority: TaskPriority;
      dueLabel: string;
      kind?: TaskKind;
      remindAt?: string | null;
      repeat?: ReminderRepeat;
    };
    matches: SensitiveDataMatch[];
  } | null>(null);
  const [pendingReminderConfirmation, setPendingReminderConfirmation] = useState<{
    payload: {
      title: string;
      notes: string;
      priority: TaskPriority;
      dueLabel: string;
      kind?: TaskKind;
      remindAt?: string | null;
      repeat?: ReminderRepeat;
    };
    confirmationText: string;
    durationMs: number;
    isRelativeDuration: boolean;
  } | null>(null);

  // Notification permission state
  const [notifPermission, setNotifPermission] =
    useState<BrowserNotificationPermissionState>(() =>
      getBrowserNotificationPermission()
    );

  // Inline Edit state
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editPriority, setEditPriority] = useState<TaskPriority>('medium');
  const [editKind, setEditKind] = useState<TaskKind>('task');
  const [editRemindIst, setEditRemindIst] = useState('');
  const [editRepeat, setEditRepeat] = useState<ReminderRepeat>('none');
  const [editDueLabel, setEditDueLabel] = useState('Today');
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  // Exact task delete tool state
  const [deleteIdentifier, setDeleteIdentifier] = useState('');
  const [confirmRowTaskId, setConfirmRowTaskId] = useState<string | null>(null);
  const [pendingExactMatch, setPendingExactMatch] = useState<TaskItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteFeedback, setDeleteFeedback] = useState<{
    status: 'verified' | 'failed' | 'skipped';
    detail: string;
  } | null>(null);

  // Notes state
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteTags, setNoteTags] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [noteSubmitting, setNoteSubmitting] = useState(false);
  const [pendingSensitiveNote, setPendingSensitiveNote] = useState<{
    payload: { title: string; content: string; tags: string[] };
    matches: SensitiveDataMatch[];
  } | null>(null);

  // Calculator & Clock utility state
  const [calcExpr, setCalcExpr] = useState('round(sqrt(144) * 5)');
  const [calcResult, setCalcResult] = useState<string | null>('60');
  const [calcError, setCalcError] = useState<string | null>(null);
  const [calcBusy, setCalcBusy] = useState(false);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (section !== 'utilities' && section !== 'tasks') return;
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, [section]);

  const bucketCounts = useMemo(() => {
    const refNow = new Date();
    let today = 0;
    let upcoming = 0;
    let done = 0;
    for (const t of tasks) {
      const b = getTaskPageBucket(t, refNow);
      if (b === 'today') today += 1;
      else if (b === 'upcoming') upcoming += 1;
      else done += 1;
    }
    return { today, upcoming, done, all: tasks.length };
  }, [tasks]);

  const filtered = useMemo(() => {
    const refNow = new Date();
    return tasks.filter((t) => {
      if (filter === 'all') return true;
      return getTaskPageBucket(t, refNow) === filter;
    });
  }, [tasks, filter]);

  const commitCreateTask = async (payload: {
    title: string;
    notes: string;
    priority: TaskPriority;
    dueLabel: string;
    kind?: TaskKind;
    remindAt?: string | null;
    repeat?: ReminderRepeat;
    allowSensitive?: boolean;
  }) => {
    setSubmitting(true);
    const ok = await onCreateTask(payload);
    setSubmitting(false);

    if (ok) {
      const previewBucket = getTaskPageBucket(
        {
          id: 'preview',
          title: payload.title,
          notes: payload.notes,
          priority: payload.priority,
          status: 'pending',
          dueLabel: payload.dueLabel,
          kind: payload.kind,
          remindAt: payload.remindAt,
          repeat: payload.repeat,
          agentId: 'user',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        new Date()
      );
      setTitle('');
      setTaskNotes('');
      setDueLabel('Today');
      setRemindLocalIst('');
      setRepeat('none');
      setPendingSensitiveTask(null);
      setFilter(previewBucket);
    } else {
      setFormError(
        privateMode
          ? 'Private Mode is ON: tasks and reminders cannot be saved.'
          : 'Could not save item. Please verify your input.'
      );
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setPendingReminderConfirmation(null);
    if (privateMode) {
      setFormError('Private Mode is ON: turn it off to save tasks or reminders.');
      return;
    }
    if (!title.trim()) {
      setFormError('Title is required.');
      return;
    }

    const clickNow = new Date();
    let resolvedRemindAt: string | null = null;
    let resolvedDueLabel = dueLabel.trim() || 'Today';
    let resolvedTitle = title.trim();
    let resolvedRepeat: ReminderRepeat = itemKind === 'reminder' ? repeat : 'none';
    let resolvedDurationMs = 0;
    let resolvedIsRelative = false;
    let confirmationText = '';

    if (itemKind === 'reminder') {
      if (remindLocalIst.trim()) {
        const iso = istDatetimeLocalToIso(remindLocalIst.trim());
        if (!iso) {
          setFormError('Enter a valid IST date and time.');
          return;
        }
        resolvedRemindAt = iso;
        resolvedDueLabel = formatIstDueLabel(iso, clickNow);
        resolvedDurationMs = Math.max(
          1000,
          new Date(iso).getTime() - clickNow.getTime()
        );
        confirmationText = formatReminderConfirmationText(
          iso,
          clickNow,
          resolvedDurationMs
        );
      } else {
        const parsed = parseIstDateTimeFromText(title.trim(), clickNow);
        if (parsed.ambiguous && parsed.clarificationQuestion) {
          setFormError(parsed.clarificationQuestion);
          return;
        }
        if (parsed.ok && parsed.remindAt) {
          resolvedRemindAt = parsed.remindAt;
          resolvedDueLabel = parsed.dueLabel || resolvedDueLabel;
          resolvedDurationMs =
            parsed.durationMs ??
            Math.max(1000, new Date(parsed.remindAt).getTime() - clickNow.getTime());
          resolvedIsRelative = Boolean(parsed.durationMs && parsed.durationMs < 86_400_000);
          confirmationText =
            parsed.confirmationText ||
            formatReminderConfirmationText(
              parsed.remindAt,
              clickNow,
              resolvedDurationMs
            );
          if (parsed.repeat !== 'none' && resolvedRepeat === 'none') {
            resolvedRepeat = parsed.repeat;
          }
          if (parsed.strippedTitle) {
            resolvedTitle = parsed.strippedTitle;
          }
        } else {
          setFormError(
            'Time clear nahi hai — pick IST date/time or type e.g. "30 second baad" or "kal shaam 5 baje".'
          );
          return;
        }
      }
    }

    const payload = {
      title: resolvedTitle,
      notes: taskNotes.trim(),
      priority,
      dueLabel: resolvedDueLabel,
      kind: itemKind,
      ...(itemKind === 'reminder'
        ? { remindAt: resolvedRemindAt, repeat: resolvedRepeat }
        : { remindAt: null, repeat: 'none' as ReminderRepeat }),
    };

    const sensitive = detectSensitiveData(`${payload.title} ${payload.notes}`);
    if (sensitive.hasSensitive) {
      setPendingSensitiveTask({ payload, matches: sensitive.matches });
      return;
    }

    if (itemKind === 'reminder' && resolvedRemindAt) {
      setPendingReminderConfirmation({
        payload,
        confirmationText,
        durationMs: resolvedDurationMs,
        isRelativeDuration: resolvedIsRelative,
      });
      return;
    }

    await commitCreateTask(payload);
  };

  const handleConfirmPendingReminder = async () => {
    if (!pendingReminderConfirmation) return;
    const { payload, durationMs, isRelativeDuration } = pendingReminderConfirmation;
    let finalPayload = payload;
    if (
      isRelativeDuration &&
      payload.remindAt &&
      new Date(payload.remindAt).getTime() - Date.now() < 2000 &&
      durationMs > 0
    ) {
      const freshNow = new Date();
      const freshIso = new Date(freshNow.getTime() + durationMs).toISOString();
      finalPayload = {
        ...payload,
        remindAt: freshIso,
        dueLabel: formatIstDueLabel(freshIso, freshNow),
      };
    }
    setPendingReminderConfirmation(null);
    await commitCreateTask(finalPayload);
  };

  const startEditingTask = (task: TaskItem) => {
    setEditingTaskId(task.id);
    setEditTitle(task.title);
    setEditNotes(task.notes);
    setEditPriority(task.priority);
    setEditKind(task.kind === 'reminder' ? 'reminder' : 'task');
    setEditRemindIst(toIstDatetimeLocalValue(task.remindAt));
    setEditRepeat(task.repeat ?? 'none');
    setEditDueLabel(task.dueLabel);
    setEditError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent, taskId: string) => {
    e.preventDefault();
    if (!onUpdateTask) return;
    setEditError(null);
    if (!editTitle.trim()) {
      setEditError('Title is required.');
      return;
    }
    let nextRemindAt: string | null = null;
    let nextDueLabel = editDueLabel.trim() || 'Today';
    if (editKind === 'reminder') {
      if (!editRemindIst.trim()) {
        setEditError('Please select a date & time (IST) for this reminder.');
        return;
      }
      const iso = istDatetimeLocalToIso(editRemindIst.trim());
      if (!iso) {
        setEditError('Invalid IST reminder date/time.');
        return;
      }
      nextRemindAt = iso;
      nextDueLabel = formatIstDueLabel(iso);
    }

    setEditBusy(true);
    const res = await onUpdateTask(taskId, {
      title: editTitle.trim(),
      notes: editNotes.trim(),
      priority: editPriority,
      kind: editKind,
      remindAt: nextRemindAt,
      repeat: editKind === 'reminder' ? editRepeat : 'none',
      dueLabel: nextDueLabel,
    });
    setEditBusy(false);
    if (res.ok) {
      setEditingTaskId(null);
    } else {
      setEditError(res.error || 'Could not save changes.');
    }
  };

  const handleConfirmRowDelete = async (task: TaskItem) => {
    setDeleteBusy(true);
    const outcome = await onDeleteTask(task.id);
    setDeleteBusy(false);
    setConfirmRowTaskId(null);
    if (outcome) {
      setDeleteFeedback({ status: outcome.status, detail: outcome.detail });
    } else {
      setDeleteFeedback({
        status: 'verified',
        detail: `Deleted "${task.title}" (${task.id}).`,
      });
    }
  };

  const handleExactDeleteLookup = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = deleteIdentifier.trim();
    if (!trimmed) {
      setPendingExactMatch(null);
      setDeleteFeedback({
        status: 'failed',
        detail: 'Enter an exact task ID or exact full title.',
      });
      return;
    }
    const matched = findExactTaskMatch(tasks, trimmed);
    if (!matched) {
      setPendingExactMatch(null);
      setDeleteFeedback({
        status: 'failed',
        detail: `No task matched exact ID or exact title "${trimmed}".`,
      });
      return;
    }
    setDeleteFeedback(null);
    setPendingExactMatch(matched);
  };

  const handleExecuteExactDelete = async () => {
    if (!pendingExactMatch) return;
    const target = pendingExactMatch;
    setDeleteBusy(true);
    const outcome = onDeleteTaskExact
      ? await onDeleteTaskExact(target.id)
      : await onDeleteTask(target.id);
    setDeleteBusy(false);
    setPendingExactMatch(null);
    if (outcome) {
      setDeleteFeedback({ status: outcome.status, detail: outcome.detail });
      if (outcome.ok) setDeleteIdentifier('');
    } else {
      setDeleteFeedback({
        status: 'verified',
        detail: `Verified task ${target.id} removed.`,
      });
      setDeleteIdentifier('');
    }
  };

  const commitCreateNote = async (payload: {
    title: string;
    content: string;
    tags: string[];
    allowSensitive?: boolean;
  }) => {
    setNoteSubmitting(true);
    const ok = await onCreateNote(payload);
    setNoteSubmitting(false);

    if (ok) {
      setNoteTitle('');
      setNoteContent('');
      setNoteTags('');
      setPendingSensitiveNote(null);
    } else {
      setNoteError('Could not save note. Please check your input.');
    }
  };

  const handleCreateNoteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNoteError(null);
    if (!noteTitle.trim() || !noteContent.trim()) {
      setNoteError('Note title and content are required.');
      return;
    }

    const payload = {
      title: noteTitle.trim(),
      content: noteContent.trim(),
      tags: noteTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    };

    const sensitive = detectSensitiveData(`${payload.title} ${payload.content}`);
    if (sensitive.hasSensitive) {
      setPendingSensitiveNote({ payload, matches: sensitive.matches });
      return;
    }

    await commitCreateNote(payload);
  };

  const handleCalculate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCalcError(null);
    const trimmed = calcExpr.trim();
    if (!trimmed) {
      setCalcResult(null);
      setCalcError('Enter an expression to calculate.');
      return;
    }

    // Immediate safe local feedback + server verification
    const localCheck = evaluateMathExpression(trimmed);
    if (!localCheck.ok) {
      setCalcResult(null);
      setCalcError(localCheck.error);
      return;
    }

    setCalcBusy(true);
    try {
      const res = await fetchWithAuth('/api/tools/calculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expression: trimmed }),
      });
      const data = (await res.json()) as {
        formatted?: string;
        error?: string;
      };
      if (!res.ok || !data.formatted) {
        setCalcResult(null);
        setCalcError(data.error || 'Could not evaluate expression.');
      } else {
        setCalcResult(data.formatted);
      }
    } catch {
      setCalcResult(localCheck.formatted);
    } finally {
      setCalcBusy(false);
    }
  };

  const localTimezone = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return 'Local';
    }
  }, []);

  return (
    <section
      aria-label="Task Operations"
      className="flex-1 min-h-0 overflow-y-auto px-4 md:px-8 py-6"
    >
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">
              Task Operations
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Persistent tasks, structured notes, and safe calculator & date/time tools synced with Jarvis agents.
            </p>
          </div>

          {/* Section Switcher: Tasks | Notes | Calculator & Time */}
          <div
            className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#121822] border border-slate-200 dark:border-slate-800"
            role="tablist"
            aria-label="Operations workspace section"
          >
            <button
              type="button"
              role="tab"
              aria-selected={section === 'tasks'}
              onClick={() => setSection('tasks')}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                section === 'tasks'
                  ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Tasks ({tasks.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'notes'}
              onClick={() => setSection('notes')}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                section === 'notes'
                  ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <StickyNote className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Notes ({savedNotes.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'utilities'}
              onClick={() => setSection('utilities')}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                section === 'utilities'
                  ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Calculator className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Calculator & Time</span>
            </button>
          </div>
        </div>

        {section === 'tasks' && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#121822] border border-slate-200 dark:border-slate-800"
                role="group"
                aria-label="Filter tasks by schedule bucket"
              >
                {(
                  [
                    { id: 'today', label: `Today (${bucketCounts.today})` },
                    { id: 'upcoming', label: `Upcoming (${bucketCounts.upcoming})` },
                    { id: 'done', label: `Done (${bucketCounts.done})` },
                    { id: 'all', label: `All (${bucketCounts.all})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id)}
                    className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      filter === tab.id
                        ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {notifPermission !== 'unsupported' && (
                <button
                  type="button"
                  onClick={() => {
                    void requestBrowserNotificationPermission().then((perm) =>
                      setNotifPermission(perm)
                    );
                  }}
                  className={`min-h-[36px] px-3 py-1.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                    notifPermission === 'granted'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : notifPermission === 'denied'
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-slate-700 dark:text-slate-200 hover:border-blue-500/60'
                  }`}
                >
                  <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {notifPermission === 'granted'
                      ? 'Browser Alerts On'
                      : notifPermission === 'denied'
                        ? 'Alerts Blocked in Browser'
                        : 'Enable Browser Alerts'}
                  </span>
                </button>
              )}
            </div>

            {privateMode && (
              <div
                role="status"
                className="px-3.5 py-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs text-amber-900 dark:text-amber-200"
              >
                Private Mode is ON — new tasks and reminders cannot be saved to the store until Private Mode is turned off.
              </div>
            )}

            {/* Add Task or Reminder Form */}
            <form
              onSubmit={handleSubmit}
              className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#0E131D] border border-slate-200 dark:border-slate-800"
                  role="group"
                  aria-label="Item type"
                >
                  <button
                    type="button"
                    onClick={() => setItemKind('task')}
                    className={`min-h-[32px] px-3 rounded-lg text-xs font-medium transition-colors ${
                      itemKind === 'task'
                        ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Task
                  </button>
                  <button
                    type="button"
                    onClick={() => setItemKind('reminder')}
                    className={`min-h-[32px] px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1 transition-colors ${
                      itemKind === 'reminder'
                        ? 'bg-blue-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <Bell className="w-3 h-3" aria-hidden="true" />
                    <span>Reminder (IST)</span>
                  </button>
                </div>

                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  All scheduled times use Indian Standard Time (IST)
                </span>
              </div>

              {formError && (
                <div
                  role="alert"
                  className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300"
                >
                  {formError}
                </div>
              )}

              {pendingReminderConfirmation && (
                <div
                  data-testid="tasks-reminder-confirmation"
                  role="status"
                  className="p-3.5 rounded-xl border border-blue-500/45 bg-blue-500/10 text-xs text-slate-900 dark:text-slate-100 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="font-semibold text-blue-700 dark:text-blue-300">
                        {pendingReminderConfirmation.confirmationText}
                      </div>
                      <div className="text-slate-700 dark:text-slate-300">
                        Title: <span className="font-medium">{pendingReminderConfirmation.payload.title}</span>
                        {pendingReminderConfirmation.payload.repeat &&
                          pendingReminderConfirmation.payload.repeat !== 'none' &&
                          ` · Repeat: ${pendingReminderConfirmation.payload.repeat}`}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleConfirmPendingReminder()}
                        className="min-h-[36px] px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium"
                      >
                        Confirm & Save
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => setPendingReminderConfirmation(null)}
                        className="min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 font-medium"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {pendingSensitiveTask && (
                <div
                  role="alert"
                  className="p-3 rounded-xl border border-amber-500/50 bg-amber-500/10 text-xs text-amber-900 dark:text-amber-100 space-y-2"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      Sensitive data detected ({pendingSensitiveTask.matches.map((m) => m.label).join(', ')}). Confirm only if you want to save it in Tasks.
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() =>
                        void commitCreateTask({
                          ...pendingSensitiveTask.payload,
                          allowSensitive: true,
                        })
                      }
                      className="min-h-[34px] px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium"
                    >
                      Save Anyway
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingSensitiveTask(null)}
                      className="min-h-[34px] px-3 rounded-lg border border-amber-500/40 font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className={itemKind === 'reminder' ? 'md:col-span-5' : 'md:col-span-6'}>
                  <label
                    htmlFor="task-title"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    {itemKind === 'reminder' ? 'Reminder Title' : 'New Task'}
                  </label>
                  <input
                    id="task-title"
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={
                      itemKind === 'reminder'
                        ? 'e.g., Dawai lena hai or Call Mom'
                        : 'e.g., Bijli ka bill'
                    }
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>

                {itemKind === 'reminder' ? (
                  <>
                    <div className="md:col-span-3">
                      <label
                        htmlFor="reminder-ist-datetime"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        IST Date & Time
                      </label>
                      <input
                        id="reminder-ist-datetime"
                        type="datetime-local"
                        value={remindLocalIst}
                        onChange={(e) => setRemindLocalIst(e.target.value)}
                        className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-xs text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label
                        htmlFor="reminder-repeat"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Repeat
                      </label>
                      <select
                        id="reminder-repeat"
                        value={repeat}
                        onChange={(e) => setRepeat(e.target.value as ReminderRepeat)}
                        className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                      >
                        <option value="none">Once</option>
                        <option value="daily">Daily</option>
                        <option value="weekly">Weekly</option>
                      </select>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="md:col-span-2">
                      <label
                        htmlFor="task-priority"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Priority
                      </label>
                      <select
                        id="task-priority"
                        value={priority}
                        onChange={(e) => setPriority(e.target.value as TaskPriority)}
                        className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                      >
                        <option value="high">High</option>
                        <option value="medium">Medium</option>
                        <option value="low">Low</option>
                      </select>
                    </div>

                    <div className="md:col-span-2">
                      <label
                        htmlFor="task-due"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                      >
                        Timeframe
                      </label>
                      <input
                        id="task-due"
                        type="text"
                        value={dueLabel}
                        onChange={(e) => setDueLabel(e.target.value)}
                        placeholder="Today"
                        className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  </>
                )}

                <div className="md:col-span-2">
                  <button
                    type="submit"
                    disabled={submitting || privateMode}
                    className="w-full min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    <span>{itemKind === 'reminder' ? 'Set Reminder' : 'Add'}</span>
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="task-notes"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Notes (optional)
                </label>
                <input
                  id="task-notes"
                  type="text"
                  value={taskNotes}
                  onChange={(e) => setTaskNotes(e.target.value)}
                  placeholder="Optional context or checklist details..."
                  className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
            </form>

            {/* Exact-Match Task Delete Tool */}
            <form
              onSubmit={handleExactDeleteLookup}
              className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-3"
            >
              <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                <div className="flex-1 min-w-0">
                  <label
                    htmlFor="exact-task-delete-input"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Task Delete Tool (Exact ID or Exact Title)
                  </label>
                  <input
                    id="exact-task-delete-input"
                    type="text"
                    value={deleteIdentifier}
                    onChange={(e) => {
                      setDeleteIdentifier(e.target.value);
                      if (pendingExactMatch) setPendingExactMatch(null);
                    }}
                    placeholder="Enter exact task ID or exact full title..."
                    className="w-full min-h-[42px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
                <button
                  type="submit"
                  disabled={deleteBusy}
                  className="min-h-[42px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-red-500/60 text-slate-800 dark:text-slate-100 text-xs font-medium inline-flex items-center justify-center gap-1.5 shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Delete Exact Task</span>
                </button>
              </div>

              {pendingExactMatch && (
                <div className="p-3 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs flex flex-wrap items-center justify-between gap-3">
                  <span className="text-slate-800 dark:text-slate-100">
                    Confirm deleting exact match{' '}
                    <span className="font-semibold">"{pendingExactMatch.title}"</span>{' '}
                    <span className="font-mono text-slate-600 dark:text-slate-300">
                      ({pendingExactMatch.id})
                    </span>
                    ?
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={deleteBusy}
                      onClick={() => void handleExecuteExactDelete()}
                      className="min-h-[34px] px-3 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-medium"
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      disabled={deleteBusy}
                      onClick={() => {
                        setPendingExactMatch(null);
                        setDeleteFeedback({
                          status: 'skipped',
                          detail: 'Task deletion cancelled.',
                        });
                      }}
                      className="min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {deleteFeedback && (
                <div
                  role="status"
                  className={`px-3 py-2 rounded-xl border text-xs font-mono flex items-center gap-2 ${
                    deleteFeedback.status === 'verified'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : deleteFeedback.status === 'skipped'
                        ? 'border-slate-400/40 bg-slate-500/10 text-slate-600 dark:text-slate-300'
                        : 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                  }`}
                >
                  <span className="px-1.5 py-0.5 rounded border border-current text-[10px] font-semibold uppercase">
                    {deleteFeedback.status}
                  </span>
                  <span>{deleteFeedback.detail}</span>
                </div>
              )}
            </form>

            {/* Task & Reminder List */}
            {filtered.length === 0 ? (
              <div className="p-10 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] text-center">
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  No tasks or reminders in this view.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl bg-white dark:bg-[#121822]">
                {filtered.map((task) => {
                  const isDone = task.status === 'completed';
                  const isReminder = task.kind === 'reminder';
                  const confirmingThis = confirmRowTaskId === task.id;
                  const editingThis = editingTaskId === task.id;
                  return (
                    <div key={task.id} className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => void onToggleTaskStatus(task)}
                          aria-label={
                            isDone
                              ? `Mark "${task.title}" as pending`
                              : `Mark "${task.title}" as completed`
                          }
                          className="flex-1 min-h-[44px] text-left flex items-start gap-3"
                        >
                          <span
                            aria-hidden="true"
                            className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                              isDone
                                ? 'bg-blue-600 border-blue-600 text-white'
                                : 'border-slate-300 dark:border-slate-600'
                            }`}
                          >
                            {isDone && <Check className="w-3.5 h-3.5" />}
                          </span>
                          <span className="min-w-0 flex-1 space-y-1">
                            <span className="flex flex-wrap items-center gap-2">
                              <span
                                className={`text-sm font-medium ${
                                  isDone
                                    ? 'line-through text-slate-400 dark:text-slate-500'
                                    : 'text-slate-900 dark:text-slate-100'
                                }`}
                              >
                                {task.title}
                              </span>
                              {isReminder && (
                                <span className="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300 text-[10px] font-semibold uppercase inline-flex items-center gap-1">
                                  <Bell className="w-2.5 h-2.5" aria-hidden="true" />
                                  Reminder
                                </span>
                              )}
                              {task.repeat && task.repeat !== 'none' && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-500/15 text-slate-700 dark:text-slate-300 text-[10px] font-medium uppercase inline-flex items-center gap-1">
                                  <Repeat className="w-2.5 h-2.5" aria-hidden="true" />
                                  {task.repeat}
                                </span>
                              )}
                              {task.missed && !isDone && (
                                <span className="px-1.5 py-0.5 rounded border border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-300 text-[10px] font-semibold uppercase">
                                  Missed
                                </span>
                              )}
                            </span>
                            {task.notes && (
                              <span className="block text-xs text-slate-600 dark:text-slate-400">
                                {task.notes}
                              </span>
                            )}
                            <span className="block text-xs font-mono text-slate-500 dark:text-slate-400">
                              Priority: {task.priority} · Due:{' '}
                              {getEffectiveReminderIso(task)
                                ? formatIstDueLabel(getEffectiveReminderIso(task)!, now)
                                : task.dueLabel}{' '}
                              · ID: {task.id}
                            </span>
                            {isReminder && !isDone && getEffectiveReminderIso(task) && (
                              <span
                                data-testid="reminder-countdown"
                                className="inline-flex items-center gap-1 text-xs font-mono font-semibold text-blue-600 dark:text-blue-400"
                              >
                                <Clock className="w-3 h-3" aria-hidden="true" />
                                <span>
                                  {formatReminderCountdown(
                                    getEffectiveReminderIso(task),
                                    now.getTime()
                                  )}
                                </span>
                              </span>
                            )}
                          </span>
                        </button>

                        <div className="flex flex-wrap items-center gap-1 shrink-0">
                          {isReminder && !isDone && onSnoozeTask && (
                            <button
                              type="button"
                              onClick={() => void onSnoozeTask(task.id, 10)}
                              disabled={privateMode}
                              className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-blue-500/60 disabled:opacity-50 inline-flex items-center gap-1"
                            >
                              <Clock className="w-3 h-3" aria-hidden="true" />
                              <span>Snooze 10m</span>
                            </button>
                          )}

                          {onUpdateTask && !editingThis && (
                            <button
                              type="button"
                              onClick={() => startEditingTask(task)}
                              disabled={privateMode}
                              aria-label={`Edit task ${task.title}`}
                              className="min-h-[40px] min-w-[40px] rounded-lg text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 disabled:opacity-40 inline-flex items-center justify-center transition-colors"
                            >
                              <Pencil className="w-4 h-4" aria-hidden="true" />
                            </button>
                          )}

                          {confirmingThis ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={deleteBusy}
                                onClick={() => void handleConfirmRowDelete(task)}
                                className="min-h-[36px] px-2.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-medium"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                disabled={deleteBusy}
                                onClick={() => {
                                  setConfirmRowTaskId(null);
                                  setDeleteFeedback({
                                    status: 'skipped',
                                    detail: `Cancelled deletion for "${task.title}".`,
                                  });
                                }}
                                className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-xs font-medium"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteFeedback(null);
                                setConfirmRowTaskId(task.id);
                              }}
                              aria-label={`Delete task ${task.title}`}
                              className="min-h-[40px] min-w-[40px] rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 inline-flex items-center justify-center transition-colors"
                            >
                              <Trash2 className="w-4 h-4" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>

                      {editingThis && (
                        <form
                          onSubmit={(e) => void handleSaveEdit(e, task.id)}
                          className="p-3.5 rounded-xl border border-blue-500/30 bg-slate-50 dark:bg-[#0E131D] space-y-3"
                        >
                          {editError && (
                            <div
                              role="alert"
                              className="px-3 py-1.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300"
                            >
                              {editError}
                            </div>
                          )}
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                            <div className="sm:col-span-6">
                              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                                Title
                              </label>
                              <input
                                type="text"
                                value={editTitle}
                                onChange={(e) => setEditTitle(e.target.value)}
                                className="w-full min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-xs"
                              />
                            </div>
                            <div className="sm:col-span-3">
                              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                                Type
                              </label>
                              <select
                                value={editKind}
                                onChange={(e) =>
                                  setEditKind(e.target.value as TaskKind)
                                }
                                className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-xs"
                              >
                                <option value="task">Task</option>
                                <option value="reminder">Reminder</option>
                              </select>
                            </div>
                            <div className="sm:col-span-3">
                              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                                Priority
                              </label>
                              <select
                                value={editPriority}
                                onChange={(e) =>
                                  setEditPriority(e.target.value as TaskPriority)
                                }
                                className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-xs"
                              >
                                <option value="high">High</option>
                                <option value="medium">Medium</option>
                                <option value="low">Low</option>
                              </select>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                            {editKind === 'reminder' ? (
                              <>
                                <div className="sm:col-span-5">
                                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                                    IST Date & Time
                                  </label>
                                  <input
                                    type="datetime-local"
                                    value={editRemindIst}
                                    onChange={(e) => setEditRemindIst(e.target.value)}
                                    className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-xs"
                                  />
                                </div>
                                <div className="sm:col-span-3">
                                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                                    Repeat
                                  </label>
                                  <select
                                    value={editRepeat}
                                    onChange={(e) =>
                                      setEditRepeat(e.target.value as ReminderRepeat)
                                    }
                                    className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-xs"
                                  >
                                    <option value="none">Once</option>
                                    <option value="daily">Daily</option>
                                    <option value="weekly">Weekly</option>
                                  </select>
                                </div>
                              </>
                            ) : (
                              <div className="sm:col-span-4">
                                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                                  Timeframe
                                </label>
                                <input
                                  type="text"
                                  value={editDueLabel}
                                  onChange={(e) => setEditDueLabel(e.target.value)}
                                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-xs"
                                />
                              </div>
                            )}

                            <div className={editKind === 'reminder' ? 'sm:col-span-4' : 'sm:col-span-8'}>
                              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                                Notes
                              </label>
                              <input
                                type="text"
                                value={editNotes}
                                onChange={(e) => setEditNotes(e.target.value)}
                                className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-xs"
                              />
                            </div>
                          </div>

                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              disabled={editBusy}
                              onClick={() => setEditingTaskId(null)}
                              className="min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={editBusy}
                              className="min-h-[34px] px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium"
                            >
                              {editBusy ? 'Saving...' : 'Save Changes'}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {section === 'notes' && (
          <>
            <form
              onSubmit={handleCreateNoteSubmit}
              className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4"
            >
              {noteError && (
                <div
                  role="alert"
                  className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300"
                >
                  {noteError}
                </div>
              )}

              {pendingSensitiveNote && (
                <div
                  role="alert"
                  className="p-3 rounded-xl border border-amber-500/50 bg-amber-500/10 text-xs text-amber-900 dark:text-amber-100 space-y-2"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      Sensitive data detected ({pendingSensitiveNote.matches.map((m) => m.label).join(', ')}). Confirm only if you want to save it in Notes.
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={noteSubmitting}
                      onClick={() =>
                        void commitCreateNote({
                          ...pendingSensitiveNote.payload,
                          allowSensitive: true,
                        })
                      }
                      className="min-h-[34px] px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium"
                    >
                      Save Anyway
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingSensitiveNote(null)}
                      className="min-h-[34px] px-3 rounded-lg border border-amber-500/40 font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-7">
                  <label
                    htmlFor="note-title"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Note Title
                  </label>
                  <input
                    id="note-title"
                    type="text"
                    value={noteTitle}
                    onChange={(e) => setNoteTitle(e.target.value)}
                    placeholder="e.g., Galaxy Tab S9 Keyboard Shortcuts"
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>

                <div className="md:col-span-5">
                  <label
                    htmlFor="note-tags"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Tags (comma-separated)
                  </label>
                  <input
                    id="note-tags"
                    type="text"
                    value={noteTags}
                    onChange={(e) => setNoteTags(e.target.value)}
                    placeholder="dex, workflow, draft"
                    className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="note-content"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Note Content
                </label>
                <textarea
                  id="note-content"
                  rows={3}
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder="Write persistent notes, drafts, or specifications..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={noteSubmitting}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-1.5 transition-colors"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>Save Note</span>
                </button>
              </div>
            </form>

            {savedNotes.length === 0 ? (
              <div className="p-10 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] text-center">
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  No notes saved yet. Add one above or ask the Writing Specialist agent to create a note.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {savedNotes.map((note) => (
                  <article
                    key={note.id}
                    className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] flex items-start justify-between gap-4"
                  >
                    <div className="min-w-0 flex-1 space-y-2">
                      <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                        {note.title}
                      </h2>
                      <p className="text-sm text-slate-600 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                        {note.content}
                      </p>
                      <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                        Source: {note.sourceAgent}
                        {note.tags.length > 0 ? ` · Tags: ${note.tags.join(', ')}` : ''}
                        {' · '}
                        {new Date(note.updatedAt).toLocaleDateString()}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void onDeleteNote(note.id)}
                      aria-label={`Delete note ${note.title}`}
                      className="min-h-[44px] min-w-[44px] rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 inline-flex items-center justify-center transition-colors shrink-0"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </article>
                ))}
              </div>
            )}
          </>
        )}

        {section === 'utilities' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Safe Calculator Tool */}
            <form
              onSubmit={handleCalculate}
              className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4"
            >
              <div className="flex items-center gap-2">
                <Calculator className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                  Safe Calculator
                </h2>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Evaluate arithmetic, exponents (^), and math functions (sqrt, round, floor, ceil, abs, sin, cos, tan, log, ln, min, max, pi, e) without arbitrary code execution.
              </p>

              <div>
                <label
                  htmlFor="calc-expression"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Expression
                </label>
                <div className="flex gap-2">
                  <input
                    id="calc-expression"
                    type="text"
                    value={calcExpr}
                    onChange={(e) => setCalcExpr(e.target.value)}
                    placeholder="e.g., (24 * 60) + sqrt(81)"
                    className="flex-1 min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] font-mono text-sm text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="submit"
                    disabled={calcBusy}
                    className="min-h-[44px] px-4 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium shrink-0"
                  >
                    Evaluate
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[
                  'round(sqrt(144) * 5)',
                  '2^10',
                  'round(pi * 100) / 100',
                  'max(42, 18, 96)',
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setCalcExpr(preset);
                      const res = evaluateMathExpression(preset);
                      if (res.ok) {
                        setCalcError(null);
                        setCalcResult(res.formatted);
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-800 text-xs font-mono text-slate-600 dark:text-slate-300 hover:border-blue-500/60"
                  >
                    {preset}
                  </button>
                ))}
              </div>

              {calcError && (
                <div
                  role="alert"
                  className="px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300"
                >
                  {calcError}
                </div>
              )}

              {calcResult !== null && !calcError && (
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0E131D] border border-slate-200 dark:border-slate-800">
                  <div className="text-xs text-slate-500 dark:text-slate-400">Result</div>
                  <div
                    data-testid="calculator-result"
                    className="font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-white mt-0.5"
                  >
                    {calcResult}
                  </div>
                </div>
              )}
            </form>

            {/* Date & Time Utility */}
            <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4">
              <div className="flex items-center gap-2">
                <Clock className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                  Date & Time Utility
                </h2>
              </div>

              <div className="space-y-3">
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0E131D] border border-slate-200 dark:border-slate-800">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Local Time ({localTimezone})
                  </div>
                  <div className="font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-white mt-0.5">
                    {now.toLocaleTimeString()}
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                    {now.toLocaleDateString(undefined, {
                      weekday: 'long',
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                    })}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#0E131D] border border-slate-200 dark:border-slate-800">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Coordinated Universal Time (UTC)
                  </div>
                  <div className="font-mono text-sm font-medium tabular-nums text-slate-800 dark:text-slate-200 mt-1">
                    {now.toUTCString()}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
