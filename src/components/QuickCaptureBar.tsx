import { BookmarkPlus, Check, Clock, ListPlus, ShieldAlert, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  analyzeQuickCaptureInput,
  buildQuickCaptureSavePayload,
  type QuickCaptureKind,
  type QuickCaptureSavePayload,
} from '../shared/quickCaptureUtils';
import type { TaskPriority } from '../shared/types';

export interface QuickCaptureResult {
  ok: boolean;
  error?: string;
  warning?: boolean;
  savedTitle?: string;
  savedKind?: QuickCaptureKind;
}

interface QuickCaptureBarProps {
  privateMode?: boolean;
  onSaveCapture: (
    payload: Extract<QuickCaptureSavePayload, { ok: true }>
  ) => Promise<QuickCaptureResult>;
}

const KIND_LABELS: Record<QuickCaptureKind, string> = {
  note: 'Note',
  task: 'Task',
  reminder: 'Reminder',
};

export function QuickCaptureBar({
  privateMode = false,
  onSaveCapture,
}: QuickCaptureBarProps) {
  const [rawText, setRawText] = useState('');
  const [overrideKind, setOverrideKind] = useState<QuickCaptureKind | null>(null);
  const [customTitle, setCustomTitle] = useState<string | null>(null);
  const [customRemindText, setCustomRemindText] = useState<string | null>(null);
  const [customPriority, setCustomPriority] = useState<TaskPriority | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);
  const [pendingSensitiveConfirm, setPendingSensitiveConfirm] = useState(false);

  const preview = useMemo(() => analyzeQuickCaptureInput(rawText), [rawText]);
  const effectiveKind: QuickCaptureKind = overrideKind ?? preview.detectedKind;
  const displayedTitle = customTitle !== null ? customTitle : preview.title;
  const displayedRemindText =
    customRemindText !== null ? customRemindText : preview.remindInputText;
  const displayedPriority = customPriority ?? preview.priority;
  const hasDraft = rawText.trim().length > 0;

  useEffect(() => {
    setErrorMsg(null);
    setPendingSensitiveConfirm(false);
  }, [rawText, overrideKind, customTitle, customRemindText]);

  const resetDraft = () => {
    setRawText('');
    setOverrideKind(null);
    setCustomTitle(null);
    setCustomRemindText(null);
    setCustomPriority(null);
    setErrorMsg(null);
    setPendingSensitiveConfirm(false);
  };

  const handleSave = async (allowSensitive = false) => {
    if (privateMode) {
      setErrorMsg('Private Mode is ON: Quick Capture is disabled so nothing is saved.');
      return;
    }

    const built = buildQuickCaptureSavePayload({
      rawText,
      selectedKind: effectiveKind,
      customTitle: customTitle !== null ? customTitle : undefined,
      customRemindText:
        effectiveKind === 'reminder'
          ? customRemindText !== null
            ? customRemindText
            : preview.remindInputText
          : undefined,
      customPriority: displayedPriority,
      allowSensitive,
    });

    if (!built.ok) {
      setErrorMsg(built.error);
      return;
    }

    if (preview.sensitiveMatches.length > 0 && !allowSensitive) {
      setPendingSensitiveConfirm(true);
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      const result = await onSaveCapture(built);
      if (result.ok) {
        const label = KIND_LABELS[result.savedKind ?? effectiveKind];
        setSavedBanner(`Saved ${label}: "${result.savedTitle || displayedTitle}"`);
        resetDraft();
      } else if (result.warning) {
        setPendingSensitiveConfirm(true);
      } else {
        setErrorMsg(result.error || 'Could not save quick capture. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      data-testid="quick-capture-bar"
      aria-label="One-tap Quick Capture"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] p-3 space-y-2.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 shrink-0">
          {effectiveKind === 'reminder' ? (
            <Clock className="w-3.5 h-3.5 text-blue-500" aria-hidden="true" />
          ) : effectiveKind === 'task' ? (
            <ListPlus className="w-3.5 h-3.5 text-blue-500" aria-hidden="true" />
          ) : (
            <BookmarkPlus className="w-3.5 h-3.5 text-blue-500" aria-hidden="true" />
          )}
          <span>Quick Capture</span>
        </div>

        <label htmlFor="quick-capture-input" className="sr-only">
          Quick capture note, task, or reminder
        </label>
        <input
          id="quick-capture-input"
          data-testid="quick-capture-input"
          type="text"
          value={rawText}
          disabled={privateMode || saving}
          onChange={(e) => {
            setSavedBanner(null);
            setRawText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hasDraft && !saving) {
              e.preventDefault();
              void handleSave(false);
            }
          }}
          placeholder={
            privateMode
              ? 'Disabled in Private Mode'
              : 'Capture a note, task, or "remind me tomorrow 6 pm call Priya"...'
          }
          className="flex-1 min-w-[200px] min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-50"
        />

        {hasDraft && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="quick-capture-save-btn"
              disabled={privateMode || saving}
              onClick={() => void handleSave(false)}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{saving ? 'Saving...' : `Save ${KIND_LABELS[effectiveKind]}`}</span>
            </button>
            <button
              type="button"
              aria-label="Clear quick capture draft"
              onClick={resetDraft}
              className="min-h-[38px] min-w-[38px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 inline-flex items-center justify-center"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {savedBanner && !hasDraft && (
        <div
          data-testid="quick-capture-saved-banner"
          role="status"
          className="text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2 px-1"
        >
          <span>{savedBanner}</span>
          <button
            type="button"
            onClick={() => setSavedBanner(null)}
            className="underline text-[11px] shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {hasDraft && (
        <div
          data-testid="quick-capture-preview"
          className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
              <span
                data-testid="quick-capture-detected-label"
                className="px-2 py-0.5 rounded-md bg-blue-500/10 border border-blue-500/30 text-blue-700 dark:text-blue-300 font-semibold"
              >
                Detected: {KIND_LABELS[preview.detectedKind]}
                {overrideKind && overrideKind !== preview.detectedKind
                  ? ` → Changed to ${KIND_LABELS[overrideKind]}`
                  : ''}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {preview.confidenceReason}
              </span>
            </div>

            <div
              role="group"
              aria-label="Change capture type before saving"
              className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
            >
              {(['note', 'task', 'reminder'] as const).map((kindOption) => {
                const active = effectiveKind === kindOption;
                return (
                  <button
                    key={kindOption}
                    type="button"
                    data-testid={`quick-capture-type-${kindOption}`}
                    aria-pressed={active}
                    onClick={() => setOverrideKind(kindOption)}
                    className={`min-h-[30px] px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                      active
                        ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {KIND_LABELS[kindOption]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label
                htmlFor="quick-capture-title"
                className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
              >
                Title
              </label>
              <input
                id="quick-capture-title"
                data-testid="quick-capture-title-input"
                type="text"
                value={displayedTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                className="w-full min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs text-slate-900 dark:text-slate-100"
              />
            </div>

            {effectiveKind === 'reminder' ? (
              <div>
                <label
                  htmlFor="quick-capture-remind-time"
                  className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                >
                  Reminder Time (IST)
                </label>
                <input
                  id="quick-capture-remind-time"
                  data-testid="quick-capture-time-input"
                  type="text"
                  value={displayedRemindText}
                  onChange={(e) => setCustomRemindText(e.target.value)}
                  placeholder='e.g. "in 30 min" or "tomorrow 6 pm"'
                  className="w-full min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs text-slate-900 dark:text-slate-100"
                />
              </div>
            ) : effectiveKind === 'task' ? (
              <div>
                <label
                  htmlFor="quick-capture-priority"
                  className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                >
                  Priority
                </label>
                <select
                  id="quick-capture-priority"
                  data-testid="quick-capture-priority-select"
                  value={displayedPriority}
                  onChange={(e) => setCustomPriority(e.target.value as TaskPriority)}
                  className="w-full min-h-[34px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </div>
            ) : (
              <div className="flex items-end pb-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                Saves to Notes with tag <span className="font-mono ml-1">quick-capture</span>
              </div>
            )}
          </div>

          {pendingSensitiveConfirm && preview.sensitiveMatches.length > 0 && (
            <div
              data-testid="quick-capture-sensitive-warning"
              role="alert"
              className="p-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2"
            >
              <div className="flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
                <span>
                  Sensitive data detected ({preview.sensitiveMatches.map((m) => m.label).join(', ')}). Confirm before saving.
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="quick-capture-confirm-sensitive"
                  onClick={() => void handleSave(true)}
                  className="min-h-[30px] px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                >
                  Save anyway
                </button>
                <button
                  type="button"
                  onClick={() => setPendingSensitiveConfirm(false)}
                  className="min-h-[30px] px-2.5 py-1 rounded-md border border-amber-500/40 font-medium"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {errorMsg && (
            <div
              data-testid="quick-capture-error"
              role="alert"
              className="text-xs text-red-600 dark:text-red-400 font-medium"
            >
              {errorMsg}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
