import {
  Activity,
  BookOpen,
  CheckSquare,
  Cpu,
  Database,
  GraduationCap,
  Settings,
  Terminal,
  Timer,
  Workflow,
} from 'lucide-react';
import type { WorkspaceTab } from './TopBar';

interface MobileNavBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
}

const MOBILE_ITEMS: Array<{
  id: WorkspaceTab;
  label: string;
  icon: typeof Terminal;
}> = [
  { id: 'command', label: 'Command', icon: Terminal },
  { id: 'focus', label: 'Focus', icon: Timer },
  { id: 'study', label: 'Study', icon: GraduationCap },
  { id: 'memory', label: 'Memory', icon: Database },
  { id: 'library', label: 'Library', icon: BookOpen },
  { id: 'agents', label: 'Agents', icon: Cpu },
  { id: 'tasks', label: 'Tasks', icon: CheckSquare },
  { id: 'routines', label: 'Routines', icon: Workflow },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'health', label: 'Health', icon: Activity },
];

export function MobileNavBar({ activeTab, onSelectTab }: MobileNavBarProps) {
  return (
    <nav
      aria-label="Mobile navigation"
      className="lg:hidden shrink-0 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0E131D]/95 backdrop-blur-md pb-safe"
    >
      <div className="flex items-center overflow-x-auto sm:grid sm:grid-cols-10">
        {MOBILE_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`min-h-[48px] min-w-[66px] sm:min-w-0 px-2 flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                isActive
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
