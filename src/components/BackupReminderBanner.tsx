import { useState } from 'react';
import { Download, HardDrive } from 'lucide-react';
import { getDaysSinceLastBackup } from '../shared/backupUtils';

interface BackupReminderBannerProps {
  lastBackupAt: string | null;
  nowMs: number;
  onDownloadBackup: () => Promise<{
    ok: boolean;
    filename?: string;
    error?: string;
  }>;
  onSnooze: () => void;
}

export function BackupReminderBanner({
  lastBackupAt,
  nowMs,
  onDownloadBackup,
  onSnooze,
}: BackupReminderBannerProps) {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const daysAgo = getDaysSinceLastBackup(lastBackupAt, nowMs);
  const message =
    daysAgo === null
      ? 'No full backup has been downloaded yet.'
      : `Last full backup was ${daysAgo} ${daysAgo === 1 ? 'day' : 'days'} ago.`;

  const handleDownload = async () => {
    setDownloading(true);
    setError(null);
    const res = await onDownloadBackup();
    setDownloading(false);
    if (!res.ok) {
      setError(res.error || 'Could not download full backup.');
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="weekly-backup-reminder"
      className="shrink-0 px-4 py-2 bg-blue-500/10 border-b border-blue-500/30 text-slate-800 dark:text-slate-100 text-xs flex flex-wrap items-center justify-between gap-2"
    >
      <div className="flex items-center gap-2 min-w-0">
        <HardDrive
          className="w-4 h-4 shrink-0 text-blue-600 dark:text-blue-400"
          aria-hidden="true"
        />
        <span className="font-medium">{message}</span>
        {error && (
          <span
            role="alert"
            className="text-red-600 dark:text-red-400 font-medium"
          >
            {error}
          </span>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled={downloading}
          onClick={() => void handleDownload()}
          className="min-h-[32px] px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium inline-flex items-center gap-1.5"
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{downloading ? 'Downloading...' : 'Download backup'}</span>
        </button>
        <button
          type="button"
          disabled={downloading}
          onClick={onSnooze}
          className="min-h-[32px] px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-600 hover:bg-slate-200/70 dark:hover:bg-slate-700/70 disabled:opacity-50 text-slate-700 dark:text-slate-200 font-medium"
        >
          Later
        </button>
      </div>
    </div>
  );
}
