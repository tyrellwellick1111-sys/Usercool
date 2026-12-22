import { RefreshCw, X } from 'lucide-react';
import { formatFileSize } from '../shared/jarvisLogic';
import type { ChunkUploadProgress } from '../utils/chunkedUploader';

interface UploadProgressCardProps {
  progress: ChunkUploadProgress;
  onCancel: () => void;
  onResume?: () => void;
}

export function UploadProgressCard({
  progress,
  onCancel,
  onResume,
}: UploadProgressCardProps) {
  const isError = progress.stage === 'error' || progress.stage === 'paused';
  const pct = Math.max(0, Math.min(100, progress.percent));

  return (
    <div
      data-testid="upload-progress-card"
      role="status"
      aria-live="polite"
      className={`p-3 rounded-xl border text-xs space-y-2 ${
        isError
          ? 'border-amber-500/45 bg-amber-500/10 text-amber-900 dark:text-amber-100'
          : 'border-blue-500/35 bg-blue-500/10 text-slate-900 dark:text-slate-100'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex items-center gap-2 flex-1">
          <span className="px-1.5 py-0.5 rounded bg-slate-900/10 dark:bg-white/10 font-mono text-[10px] font-semibold uppercase shrink-0">
            {progress.kind}
          </span>
          <span className="font-medium truncate">{progress.fileName}</span>
          <span className="font-mono text-[11px] opacity-80 tabular-nums shrink-0">
            ({formatFileSize(progress.uploadedBytes)} / {formatFileSize(progress.totalBytes)})
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            data-testid="upload-progress-percent"
            className="font-mono font-semibold tabular-nums"
          >
            {pct}%
          </span>

          {progress.canResume && onResume && (
            <button
              type="button"
              data-testid="upload-resume-btn"
              onClick={onResume}
              className="min-h-[30px] px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold inline-flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
              <span>Resume</span>
            </button>
          )}

          <button
            type="button"
            data-testid="upload-cancel-btn"
            onClick={onCancel}
            className="min-h-[30px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#121822] text-slate-700 dark:text-slate-200 hover:text-red-600 font-medium inline-flex items-center gap-1"
          >
            <X className="w-3 h-3" aria-hidden="true" />
            <span>Cancel</span>
          </button>
        </div>
      </div>

      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-label={`Upload progress for ${progress.fileName}`}
        className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden"
      >
        <div
          className={`h-full transition-all duration-150 ${
            isError ? 'bg-amber-500' : 'bg-blue-600'
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="text-[11px] opacity-90">{progress.statusText}</div>
    </div>
  );
}
