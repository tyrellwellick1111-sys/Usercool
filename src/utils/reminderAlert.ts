import {
  buildIstUtcDate,
  formatIstDueLabel,
  getIstDateParts,
} from '../shared/reminderUtils';
import type { TaskItem } from '../shared/types';

export type BrowserNotificationPermissionState =
  | 'granted'
  | 'denied'
  | 'default'
  | 'unsupported';

export function getBrowserNotificationPermission(): BrowserNotificationPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<BrowserNotificationPermissionState> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const result = await Notification.requestPermission();
    return result;
  } catch {
    return Notification.permission ?? 'default';
  }
}

export function playReminderChime(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;

    const notes = [
      { freq: 880, start: 0, duration: 0.16 },
      { freq: 1174.66, start: 0.19, duration: 0.24 },
      { freq: 1318.51, start: 0.44, duration: 0.24 },
    ];

    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gain.gain.setValueAtTime(0.0001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(0.18, now + n.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(
        0.0001,
        now + n.start + n.duration
      );
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.duration + 0.02);
    }

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1000);
  } catch {
    // Ignore audio context autoplay restrictions cleanly
  }
}

export function showBrowserReminderNotification(
  task: TaskItem,
  repeatCount = 1
): boolean {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    Notification.permission !== 'granted'
  ) {
    return false;
  }
  try {
    const dueText = task.remindAt
      ? formatIstDueLabel(task.remindAt)
      : task.dueLabel;
    const options: NotificationOptions & { renotify?: boolean } = {
      body: task.notes ? `${dueText} — ${task.notes}` : `${dueText} (PROJECT JARVIS)`,
      tag: `jarvis-reminder-${task.id}`,
      requireInteraction: true,
      renotify: repeatCount > 1,
    };
    const n = new Notification(`Reminder: ${task.title}`, options);
    n.onclick = () => {
      try {
        window.focus();
      } catch {
        // ignore
      }
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}

/**
 * Web Worker heartbeat so reminder checks and 10s repeats keep firing accurately
 * even when browser throttles window.setInterval in background tabs.
 */
export function startBackgroundSafeInterval(
  onTick: () => void,
  intervalMs = 1000
): () => void {
  if (typeof window === 'undefined') return () => {};

  let worker: Worker | null = null;
  let blobUrl: string | null = null;
  let fallbackTimer: number | null = null;

  try {
    if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined') {
      const script = `
        const id = setInterval(() => self.postMessage('tick'), ${Math.max(250, intervalMs)});
        self.onmessage = (e) => {
          if (e.data === 'stop') {
            clearInterval(id);
            self.close();
          }
        };
      `;
      const blob = new Blob([script], { type: 'application/javascript' });
      blobUrl = URL.createObjectURL(blob);
      worker = new Worker(blobUrl);
      worker.onmessage = () => {
        onTick();
      };
      worker.onerror = () => {
        if (!fallbackTimer) {
          fallbackTimer = window.setInterval(onTick, intervalMs);
        }
      };
    }
  } catch {
    worker = null;
  }

  if (!worker) {
    fallbackTimer = window.setInterval(onTick, intervalMs);
  }

  const handleVisibility = () => {
    onTick();
  };
  document.addEventListener('visibilitychange', handleVisibility);

  return () => {
    document.removeEventListener('visibilitychange', handleVisibility);
    if (worker) {
      try {
        worker.postMessage('stop');
        worker.terminate();
      } catch {
        // ignore cleanup error
      }
    }
    if (blobUrl) {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // ignore
      }
    }
    if (fallbackTimer !== null) {
      window.clearInterval(fallbackTimer);
    }
  };
}

export function toIstDatetimeLocalValue(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = getIstDateParts(d);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}T${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function istDatetimeLocalToIso(localVal: string): string | null {
  const m = localVal.trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const d = buildIstUtcDate(year, month, day, hour, minute);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}
