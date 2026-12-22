import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/usePWAInstall';

export function OfflineBanner() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pwa-offline-banner"
      className="shrink-0 px-4 py-2 bg-amber-500/15 border-b border-amber-500/40 text-amber-900 dark:text-amber-200 text-xs font-medium flex items-center justify-center gap-2 text-center"
    >
      <WifiOff className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <span>
        You are offline — app shell loaded. Reconnect to send messages, run Gemini tools, or sync data.
      </span>
    </div>
  );
}
