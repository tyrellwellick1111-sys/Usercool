export const PWA_MANIFEST_CONFIG = {
  id: '/',
  name: 'PROJECT JARVIS',
  short_name: 'JARVIS',
  description:
    'Personal AI command workspace with Hindi/English voice I/O, IST reminders, persistent memory, and multimodal attachments.',
  theme_color: '#0B0F17',
  background_color: '#0B0F17',
  display: 'standalone' as const,
  orientation: 'any' as const,
  start_url: '/',
  scope: '/',
};

export type InstallPlatform = 'samsung' | 'android-chrome' | 'ios' | 'desktop';

export function detectInstallPlatform(userAgent: string): InstallPlatform {
  const ua = (userAgent || '').toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) {
    return 'ios';
  }
  if (/samsungbrowser/.test(ua)) {
    return 'samsung';
  }
  if (/android/.test(ua)) {
    return 'android-chrome';
  }
  return 'desktop';
}

export function getAddToHomeScreenInstructions(platform: InstallPlatform): {
  title: string;
  steps: string[];
} {
  switch (platform) {
    case 'samsung':
      return {
        title: 'Install on Samsung Galaxy Tab (Samsung Internet)',
        steps: [
          'Tap the Menu icon (≡) or the Install (+) icon in the address bar.',
          'Select "Add page to" → "Home screen".',
          'Tap "Add" to launch PROJECT JARVIS in standalone app mode.',
        ],
      };
    case 'android-chrome':
      return {
        title: 'Install on Android Tablet / Chrome',
        steps: [
          'Tap the browser menu (⋮) in the top-right corner.',
          'Tap "Add to Home screen" or "Install app".',
          'Confirm "Install" to add PROJECT JARVIS to your home screen.',
        ],
      };
    case 'ios':
      return {
        title: 'Install on iPad / iOS Safari',
        steps: [
          'Tap the Share button in Safari.',
          'Scroll down and tap "Add to Home Screen".',
          'Tap "Add" in the top-right corner.',
        ],
      };
    default:
      return {
        title: 'Add to Home Screen or Desktop',
        steps: [
          'Open your browser menu (⋮) or look for the Install icon in the address bar.',
          'Choose "Install PROJECT JARVIS" or "Add to Home screen".',
        ],
      };
  }
}

/**
 * Ensures Service Worker caching strictly covers static app-shell assets
 * and NEVER caches /api/* responses, auth tokens, or private user data.
 */
export function isCacheableAppShellPath(urlOrPath: string): boolean {
  try {
    const pathname = urlOrPath.startsWith('http')
      ? new URL(urlOrPath).pathname
      : urlOrPath.split('?')[0];
    if (!pathname) return false;
    if (pathname.startsWith('/api/') || pathname === '/api') {
      return false;
    }
    if (pathname === '/' || pathname === '/index.html' || pathname === '/manifest.webmanifest') {
      return true;
    }
    return /\.(?:js|css|html|ico|png|svg|woff2?|json)$/i.test(pathname);
  } catch {
    return false;
  }
}
