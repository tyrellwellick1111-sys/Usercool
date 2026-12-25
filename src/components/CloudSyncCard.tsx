import { Cloud, CloudOff, Download, LogOut, RefreshCw, Shield } from 'lucide-react';
import type { CloudSyncState } from '../hooks/useCloudSync';

interface CloudSyncCardProps {
  cloudSync: CloudSyncState;
  privateMode: boolean;
}

export function CloudSyncCard({ cloudSync, privateMode }: CloudSyncCardProps) {
  const { user, busy, lastCounts, lastSyncedAt, notice, error, signIn, signOut, syncNow, restoreFromCloud } =
    cloudSync;

  return (
    <section
      aria-label="Cloud Persistence with Firestore"
      data-testid="cloud-sync-card"
      className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          {user ? (
            <Cloud className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
          ) : (
            <CloudOff className="w-5 h-5 text-slate-500 dark:text-slate-400 shrink-0" aria-hidden="true" />
          )}
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Persistent Cloud Sync (Firestore Starter Tier — Free)
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              Keeps memories, tasks, reminders, notes, routines, chats, and settings safe across Cloud Run restarts. No billing or paid services. API keys and passcodes are never synced.
            </p>
          </div>
        </div>
        <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
          Last synced: {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString() : 'Never'}
        </span>
      </div>

      {privateMode && (
        <div
          role="status"
          className="px-3 py-2 rounded-xl border border-purple-500/40 bg-purple-500/10 text-purple-800 dark:text-purple-200 text-xs flex items-center gap-2"
        >
          <Shield className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Private Mode is ON — Cloud Firestore sync is paused so nothing leaves this device.</span>
        </div>
      )}

      {!user ? (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy || privateMode}
            onClick={() => void signIn()}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-2"
          >
            <Cloud className="w-4 h-4" aria-hidden="true" />
            <span>{busy ? 'Connecting...' : 'Sign in with Google to Enable Cloud Sync'}</span>
          </button>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Free tier: 50k reads/day, 40k writes/day (resets midnight Pacific).
          </span>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
            <span>
              Signed in as <strong className="font-medium text-slate-900 dark:text-white">{user.displayName || user.email || 'Google Account'}</strong>
              {lastCounts && (
                <span className="ml-2 text-slate-500 dark:text-slate-400">
                  ({lastCounts.memories} memories, {lastCounts.tasks} tasks, {lastCounts.notes} notes, {lastCounts.routines} routines)
                </span>
              )}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={busy || privateMode}
              onClick={() => void syncNow()}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-2"
            >
              <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{busy ? 'Syncing...' : 'Sync now'}</span>
            </button>

            <button
              type="button"
              disabled={busy || privateMode}
              onClick={() => void restoreFromCloud()}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:border-blue-500/60 disabled:opacity-50 text-slate-800 dark:text-slate-100 text-sm font-medium inline-flex items-center gap-2"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>Restore &amp; merge from cloud</span>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void signOut()}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-slate-700 dark:text-slate-200 text-sm font-medium inline-flex items-center gap-2"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="px-3 py-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 text-xs"
        >
          {notice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="px-3 py-2 rounded-xl border border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300 text-xs"
        >
          {error}
        </div>
      )}
    </section>
  );
}
