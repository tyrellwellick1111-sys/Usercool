import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectInstallPlatform,
  getAddToHomeScreenInstructions,
  isCacheableAppShellPath,
  PWA_MANIFEST_CONFIG,
} from './pwaUtils.ts';

test('PWA_MANIFEST_CONFIG satisfies standalone dark tablet configuration', () => {
  assert.equal(PWA_MANIFEST_CONFIG.name, 'PROJECT JARVIS');
  assert.equal(PWA_MANIFEST_CONFIG.display, 'standalone');
  assert.equal(PWA_MANIFEST_CONFIG.theme_color, '#0B0F17');
  assert.equal(PWA_MANIFEST_CONFIG.orientation, 'any');
});

test('detectInstallPlatform identifies Samsung Internet, Android Chrome, iOS, and Desktop', () => {
  assert.equal(
    detectInstallPlatform(
      'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 SamsungBrowser/25.0 Chrome/121.0.0.0 Safari/537.36'
    ),
    'samsung'
  );
  assert.equal(
    detectInstallPlatform(
      'Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36'
    ),
    'android-chrome'
  );
  assert.equal(
    detectInstallPlatform(
      'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1'
    ),
    'ios'
  );
  assert.equal(
    detectInstallPlatform(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36'
    ),
    'desktop'
  );
});

test('getAddToHomeScreenInstructions returns platform-specific Add to Home screen steps', () => {
  const samsung = getAddToHomeScreenInstructions('samsung');
  assert.equal(samsung.title.includes('Samsung'), true);
  assert.equal(samsung.steps.some((s) => s.includes('Home screen')), true);

  const chrome = getAddToHomeScreenInstructions('android-chrome');
  assert.equal(chrome.steps.some((s) => s.includes('Add to Home screen')), true);

  const ios = getAddToHomeScreenInstructions('ios');
  assert.equal(ios.steps.some((s) => s.includes('Add to Home Screen')), true);
});

test('isCacheableAppShellPath allows app shell assets and strictly blocks /api/* endpoints', () => {
  assert.equal(isCacheableAppShellPath('/'), true);
  assert.equal(isCacheableAppShellPath('/index.html'), true);
  assert.equal(isCacheableAppShellPath('/manifest.webmanifest'), true);
  assert.equal(isCacheableAppShellPath('/assets/index-abc123.js'), true);
  assert.equal(isCacheableAppShellPath('/pwa-512x512.png'), true);

  // Never cache API endpoints, keys, or private workspace data
  assert.equal(isCacheableAppShellPath('/api'), false);
  assert.equal(isCacheableAppShellPath('/api/workspace'), false);
  assert.equal(isCacheableAppShellPath('/api/auth/login'), false);
  assert.equal(isCacheableAppShellPath('https://jarvis.local/api/memories?q=secret'), false);
});
