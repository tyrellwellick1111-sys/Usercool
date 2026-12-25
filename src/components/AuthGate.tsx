import { Eye, EyeOff, KeyRound, Lock, Moon, ShieldCheck, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { OfflineBanner } from './OfflineBanner';
import { PWAInstallControl } from './PWAInstallControl';

function formatRemainingLockout(totalSeconds: number): string {
  const safe = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

interface AuthGateProps {
  setupRequired: boolean;
  source: 'env' | 'claimed' | 'none';
  isDark: boolean;
  initialRetryAfterSec?: number;
  onToggleTheme: () => void;
  onAuthenticated: (token: string, source: 'env' | 'claimed') => void;
}

export function AuthGate({
  setupRequired,
  source,
  isDark,
  initialRetryAfterSec = 0,
  onToggleTheme,
  onAuthenticated,
}: AuthGateProps) {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockoutRemainingSec, setLockoutRemainingSec] = useState<number>(() =>
    Math.max(0, Math.ceil(initialRetryAfterSec))
  );

  useEffect(() => {
    const incoming = Math.max(0, Math.ceil(initialRetryAfterSec));
    if (incoming > 0) {
      setLockoutRemainingSec(incoming);
    }
  }, [initialRetryAfterSec]);

  useEffect(() => {
    if (lockoutRemainingSec <= 0) return;
    const timer = window.setInterval(() => {
      setLockoutRemainingSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockoutRemainingSec > 0]);

  const isLocked = !setupRequired && lockoutRemainingSec > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLocked) return;
    setError(null);

    const trimmed = passcode.trim();
    if (setupRequired) {
      if (trimmed.length < 8) {
        setError('Passcode must be at least 8 characters long.');
        return;
      }
      if (trimmed.length > 128) {
        setError('Passcode must be 128 characters or fewer.');
        return;
      }
      if (trimmed !== confirmPasscode.trim()) {
        setError('Passcodes do not match.');
        return;
      }
    } else if (!trimmed) {
      setError('Enter your workspace passcode.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = setupRequired ? '/api/auth/setup' : '/api/auth/login';
      const payload = setupRequired
        ? { passcode: trimmed, confirmPasscode: confirmPasscode.trim() }
        : { passcode: trimmed };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as {
        token?: string;
        source?: 'env' | 'claimed';
        error?: string;
        locked?: boolean;
        retryAfterSec?: number;
        remainingAttempts?: number;
      };

      if (!res.ok || !data.token) {
        if (data.locked && typeof data.retryAfterSec === 'number' && data.retryAfterSec > 0) {
          setLockoutRemainingSec(Math.max(1, Math.ceil(data.retryAfterSec)));
          setError(null);
          return;
        }
        if (
          res.status === 401 &&
          typeof data.remainingAttempts === 'number' &&
          data.remainingAttempts > 0
        ) {
          const attemptsLabel =
            data.remainingAttempts === 1 ? '1 attempt' : `${data.remainingAttempts} attempts`;
          setError(
            `${data.error || 'Invalid workspace passcode.'} ${attemptsLabel} remaining before a 15-minute lockout.`
          );
          return;
        }
        setError(data.error || 'Authentication failed. Please try again.');
        return;
      }

      setLockoutRemainingSec(0);
      setPasscode('');
      setConfirmPasscode('');
      onAuthenticated(data.token, data.source ?? (source === 'env' ? 'env' : 'claimed'));
    } catch {
      setError('Unable to reach Project Jarvis authentication server.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh flex flex-col bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      <header className="shrink-0 h-14 px-4 md:px-6 border-b border-slate-200 dark:border-slate-800/90 bg-white/95 dark:bg-[#0E131D]/95 backdrop-blur-md flex items-center justify-between">
        <span className="font-display text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Project Jarvis
        </span>

        <div className="flex items-center gap-2">
          <PWAInstallControl compact />
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
            className="min-h-[40px] min-w-[40px] rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60 inline-flex items-center justify-center transition-colors"
          >
            {isDark ? (
              <Sun className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>
      <OfflineBanner />

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#121822] p-6 sm:p-8 shadow-sm space-y-6">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-blue-600/10 border border-blue-500/25 flex items-center justify-center shrink-0">
              {setupRequired ? (
                <KeyRound className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              ) : (
                <Lock className="w-5 h-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              )}
            </div>
            <div>
              <h1 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
                {setupRequired ? 'Initialize Workspace Passcode' : 'Unlock Project Jarvis'}
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                {setupRequired
                  ? 'Set a workspace passcode (8+ characters) to protect persistent memory, agents, and API access.'
                  : 'Enter your workspace passcode to unlock commands, memory vault, and specialist agents.'}
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {isLocked && (
              <div
                role="alert"
                data-testid="auth-lockout-banner"
                className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/40 text-xs text-amber-800 dark:text-amber-200"
              >
                Too many wrong passcode attempts. Login is temporarily blocked. Try again in{' '}
                <span className="font-mono font-semibold tabular-nums">
                  {formatRemainingLockout(lockoutRemainingSec)}
                </span>
                .
              </div>
            )}

            {!isLocked && error && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300"
              >
                {error}
              </div>
            )}

            <div>
              <label
                htmlFor="auth-passcode"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
              >
                {setupRequired ? 'New Passcode' : 'Workspace Passcode'}
              </label>
              <div className="relative">
                <input
                  id="auth-passcode"
                  type={showPasscode ? 'text' : 'password'}
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  disabled={submitting || isLocked}
                  autoComplete={setupRequired ? 'new-password' : 'current-password'}
                  autoFocus
                  placeholder={setupRequired ? 'Minimum 8 characters' : 'Enter passcode'}
                  className="w-full min-h-[44px] pl-3.5 pr-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100 disabled:opacity-60 focus:outline-2 focus:outline-blue-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPasscode((prev) => !prev)}
                  disabled={isLocked}
                  aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] rounded-lg text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 disabled:opacity-50 inline-flex items-center justify-center"
                >
                  {showPasscode ? (
                    <EyeOff className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <Eye className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {setupRequired && (
              <div>
                <label
                  htmlFor="auth-confirm-passcode"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Confirm Passcode
                </label>
                <input
                  id="auth-confirm-passcode"
                  type={showPasscode ? 'text' : 'password'}
                  value={confirmPasscode}
                  onChange={(e) => setConfirmPasscode(e.target.value)}
                  autoComplete="new-password"
                  placeholder="Re-enter passcode"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0E131D] text-sm text-slate-900 dark:text-slate-100 focus:outline-2 focus:outline-blue-500"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || isLocked}
              className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors"
            >
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              <span>
                {isLocked
                  ? `Locked (${formatRemainingLockout(lockoutRemainingSec)})`
                  : submitting
                    ? setupRequired
                      ? 'Saving Passcode...'
                      : 'Unlocking...'
                    : setupRequired
                      ? 'Save Passcode & Unlock'
                      : 'Unlock Workspace'}
              </span>
            </button>
          </form>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 space-y-1">
            <p>
              Sessions stay unlocked in memory only and automatically require re-entry when locked or refreshed.
            </p>
            {setupRequired && (
              <p>
                Tip: Setting <code className="font-mono text-slate-700 dark:text-slate-300">ADMIN_PASSCODE</code> in Settings → Secrets overrides first-run passcode setup.
              </p>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
