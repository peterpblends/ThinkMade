import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

const INSTALLED_KEY = 'tm-installed';

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    remember(INSTALLED_KEY);
    changed();
  });
}

function remember(key: string) {
  try {
    localStorage.setItem(key, String(Date.now()));
  } catch {
    /* private mode: the banner simply shows again next time */
  }
}

/** Whether `key` was remembered within the last `days` days. */
export function recently(key: string, days: number): boolean {
  try {
    const at = Number(localStorage.getItem(key));
    return at > 0 && Date.now() - at < days * 86_400_000;
  } catch {
    return false;
  }
}

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** iPhone, iPad (which reports itself as a Mac) and iPod, in any browser: all add to the home screen from the share menu. */
export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /iphone|ipad|ipod/i.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

/** Safari on a Mac, which adds web apps to the Dock from its share menu (Safari 17 and later). */
export function isMacSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return ua.includes('Macintosh') && navigator.maxTouchPoints <= 1 && /Version\/(\d+).*Safari/.test(ua) && !/Chrome|Chromium|CriOS|Edg|Firefox|FxiOS|OPR/.test(ua) && Number(ua.match(/Version\/(\d+)/)?.[1]) >= 17;
}

/**
 * How this browser installs the app:
 * - `prompt`: the browser's own install dialog (Chrome, Edge, Samsung Internet; Android, Windows, macOS, ChromeOS, Linux).
 * - `steps`: Apple devices. Apple gives websites no way to install, and the share menu a page can open leaves out
 *   Add to Home Screen (only the browser's own Share button has it), so a short guide points to that button.
 * - `none`: already installed, or a browser that can't install web apps (Firefox on a computer).
 */
export type InstallPath = 'prompt' | 'steps' | 'none';

export function installPath(): InstallPath {
  if (isStandalone()) return 'none';
  if (deferred) return 'prompt';
  if (isIOS() || isMacSafari()) return 'steps';
  return 'none';
}

/** Install state and the one action that starts installing. */
export function useInstall() {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  // Opened from the home screen or Dock: remember, so the browser tab on this device stops suggesting it.
  useEffect(() => {
    if (isStandalone()) remember(INSTALLED_KEY);
  }, []);
  const path = installPath();
  const standalone = isStandalone();
  return {
    standalone,
    path,
    /** Apple devices: what the browser's share menu calls the option. */
    appleAction: isMacSafari() ? 'Add to Dock' : 'Add to Home Screen',
    canPrompt: path === 'prompt',
    needsIOSInstructions: path === 'steps',
    available: path !== 'none',
    /** Starts installing. Resolves to what happened, as far as the browser says. */
    async start(): Promise<'installed' | 'dismissed' | 'steps' | 'unavailable'> {
      if (deferred) {
        const e = deferred;
        await e.prompt();
        const { outcome } = await e.userChoice;
        deferred = null;
        if (outcome === 'accepted') remember(INSTALLED_KEY);
        changed();
        return outcome === 'accepted' ? 'installed' : 'dismissed';
      }
      if (path === 'steps') return 'steps';
      return 'unavailable';
    },
    async prompt() {
      return this.start();
    },
  };
}

export { INSTALLED_KEY };
