import { Download, Smartphone, X } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallControlProps {
  compact?: boolean;
}

export function PWAInstallControl({ compact = false }: PWAInstallControlProps) {
  const { isInstallable, isInstalled, instructions, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    if (compact) return null;
    return (
      <span
        data-testid="pwa-installed-badge"
        className="px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-medium inline-flex items-center gap-1.5"
      >
        <Smartphone className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Installed App</span>
      </span>
    );
  }

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (!accepted) {
        setShowGuide(true);
      }
      return;
    }
    setShowGuide(true);
  };

  const modalContent =
    showGuide && typeof document !== 'undefined'
      ? createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={instructions.title}
            data-testid="pwa-install-guide-modal"
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-4"
          >
            <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#121822] p-5 shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="p-2 rounded-xl bg-blue-500/15 text-blue-600 dark:text-blue-400">
                    <Smartphone className="w-5 h-5" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                      {instructions.title}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Launches PROJECT JARVIS in standalone dark mode
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Close install instructions"
                  className="min-h-[36px] min-w-[36px] rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 inline-flex items-center justify-center"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              <ol className="space-y-2 text-sm text-slate-700 dark:text-slate-200 list-decimal list-inside">
                {instructions.steps.map((step) => (
                  <li key={step} className="leading-relaxed">
                    {step}
                  </li>
                ))}
              </ol>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="min-h-[40px] px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium"
                >
                  Got it
                </button>
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        type="button"
        data-testid={compact ? 'pwa-install-topbar-btn' : 'pwa-install-btn'}
        onClick={() => void handleClick()}
        title={
          isInstallable
            ? 'Install PROJECT JARVIS as an app'
            : 'Add PROJECT JARVIS to Home screen'
        }
        aria-label={
          isInstallable
            ? 'Install app'
            : 'Add to Home screen instructions'
        }
        className={
          compact
            ? 'min-h-[40px] min-w-[40px] px-2.5 xl:px-3 py-2 rounded-lg border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500'
            : 'min-h-[44px] px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0'
        }
      >
        <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span className={compact ? 'hidden xl:inline' : ''}>Install app</span>
      </button>

      {modalContent}
    </>
  );
}
