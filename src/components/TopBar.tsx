import { EyeOff, Lock, Plus } from 'lucide-react';
import { PWAInstallControl } from './PWAInstallControl';

export type WorkspaceTab =
  | 'command'
  | 'focus'
  | 'study'
  | 'memory'
  | 'library'
  | 'agents'
  | 'tasks'
  | 'routines'
  | 'settings'
  | 'health';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  onNewSession: () => void;
  onLockWorkspace?: () => void;
  privateMode?: boolean;
  onTogglePrivateMode?: () => void;
  isBusy?: boolean;
}

const NAV_ITEMS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'command', label: 'Command' },
  { id: 'focus', label: 'Focus' },
  { id: 'study', label: 'Study' },
  { id: 'memory', label: 'Memory' },
  { id: 'library', label: 'Library' },
  { id: 'agents', label: 'Agents' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'routines', label: 'Routines' },
  { id: 'settings', label: 'Settings' },
  { id: 'health', label: 'Health' },
];

export function TopBar({
  activeTab,
  onSelectTab,
  onNewSession,
  onLockWorkspace,
  privateMode = false,
  onTogglePrivateMode,
  isBusy = false,
}: TopBarProps) {
  return (
    <header className="shrink-0 h-14 px-3 sm:px-4 md:px-6 border-b border-slate-200 dark:border-slate-800/90 bg-white/95 dark:bg-[#0E131D]/95 backdrop-blur-md flex items-center justify-between gap-3 md:gap-4">
      <div className="flex items-center gap-2.5 min-w-0 shrink-0">
        <button
          type="button"
          onClick={() => onSelectTab('command')}
          className="font-display text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-500"
        >
          Project Jarvis
        </button>

        {privateMode && (
          <span
            data-testid="private-mode-badge"
            className="px-2 py-0.5 rounded-md border border-purple-500/50 bg-purple-500/15 text-purple-700 dark:text-purple-300 text-[11px] font-semibold uppercase tracking-wide whitespace-nowrap shrink-0"
          >
            Private
          </span>
        )}
      </div>

      <nav
        aria-label="Primary sections"
        className="hidden lg:flex items-center gap-2.5 xl:gap-4"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative py-4 text-[13px] xl:text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-500 ${
                isActive
                  ? 'text-slate-900 dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {item.label}
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-0 left-0 right-0 h-0.5 bg-blue-600 dark:bg-blue-500"
                />
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <PWAInstallControl compact />
        {onTogglePrivateMode && (
          <button
            type="button"
            onClick={onTogglePrivateMode}
            disabled={isBusy}
            aria-pressed={privateMode}
            aria-label={privateMode ? 'Disable Private Mode' : 'Enable Private Mode'}
            title="Private Mode: nothing saved to memory, tasks, or history"
            className={`min-h-[40px] min-w-[40px] px-2.5 xl:px-3 py-2 rounded-lg border text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 ${
              privateMode
                ? 'border-purple-500/50 bg-purple-500/15 text-purple-700 dark:text-purple-200'
                : 'border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800/70 text-slate-700 dark:text-slate-200'
            }`}
          >
            <EyeOff className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="hidden xl:inline">
              {privateMode ? 'Private ON' : 'Private'}
            </span>
          </button>
        )}

        {onLockWorkspace && (
          <button
            type="button"
            onClick={onLockWorkspace}
            disabled={isBusy}
            aria-label="Lock workspace"
            title="Lock workspace"
            className="min-h-[40px] min-w-[40px] px-2.5 sm:px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800/70 disabled:opacity-50 text-slate-700 dark:text-slate-200 text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
          >
            <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="hidden md:inline lg:hidden xl:inline">Lock</span>
          </button>
        )}

        <button
          type="button"
          onClick={onNewSession}
          disabled={isBusy}
          className="min-h-[40px] px-3 sm:px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
        >
          <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">New Thread</span>
          <span className="sm:hidden">New</span>
        </button>
      </div>
    </header>
  );
}
