import { useEffect, useState } from 'react';
import { Share, SquarePlus, X } from 'lucide-react';
import { INSTALLED_KEY, recently, useInstall } from '../lib/install';
import { Button } from './ui';
import { Sheet } from './sheet';

/** Where the browser's own Share button is: the only share menu on Apple devices that has Add to Home Screen. */
export function shareButtonPlace(ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  if (/CriOS|EdgiOS|FxiOS/.test(ua)) return 'at the top, beside the address bar';
  if (/Macintosh/.test(ua) && !/iPad/.test(ua) && (typeof navigator === 'undefined' || navigator.maxTouchPoints <= 1)) return 'in the toolbar, or choose File in the menu bar';
  return 'at the bottom of the screen (on newer iPhones, tap ••• first)';
}

/** Apple devices: Apple lets no website install itself, so this shows exactly where Add to Home Screen is. */
export function IOSInstallSheet({ open, onClose, action = 'Add to Home Screen' }: { open: boolean; onClose: () => void; action?: string }) {
  const dock = action === 'Add to Dock';
  return (
    <Sheet open={open} onClose={onClose} title={dock ? 'Add ThinkMade to your Dock' : 'Add ThinkMade to your Home Screen'}>
      <ol className="flex flex-col gap-4 text-[0.98rem] leading-snug">
        <li className="flex items-start gap-3">
          <Share aria-hidden className="mt-0.5 shrink-0 text-accent-ink" size={22} />
          <span>
            Tap your browser&rsquo;s <strong>Share</strong> button, {shareButtonPlace()}.
          </span>
        </li>
        <li className="flex items-start gap-3">
          <SquarePlus aria-hidden className="mt-0.5 shrink-0 text-accent-ink" size={22} />
          <span>
            Choose <strong>{action}</strong>{dock ? '' : ' (scroll down the list if you don\u2019t see it)'}, then <strong>Add</strong>.
          </span>
        </li>
      </ol>
      <Button block className="mt-6" onClick={onClose}>
        Got it
      </Button>
    </Sheet>
  );
}

/** Starts installing: the browser's install dialog, or on Apple devices the guide to Add to Home Screen / Add to Dock. */
export function useInstallAction() {
  const install = useInstall();
  const [stepsOpen, setStepsOpen] = useState(false);
  return {
    available: install.available,
    path: install.path,
    appleAction: install.appleAction,
    start: async () => {
      const result = await install.start();
      if (result === 'steps') setStepsOpen(true);
      return result;
    },
    sheet: <IOSInstallSheet open={stepsOpen} onClose={() => setStepsOpen(false)} action={install.appleAction} />,
  };
}

const DISMISS_KEY = 'tm-install-dismissed';
/** Wait a moment after the page opens, so the banner doesn't land on top of what the visitor came to see. */
const SHOW_AFTER_MS = 1500;

/**
 * Offers to put ThinkMade on the home screen or desktop, on every page, whenever it isn't installed on this device.
 * One tap installs (or, on Apple devices, shows where Add to Home Screen is). Dismissed, it comes
 * back after a week; after installing, it stays away.
 */
export function InstallBanner({ delayMs = SHOW_AFTER_MS }: { delayMs?: number }) {
  const action = useInstallAction();
  const [ready, setReady] = useState(delayMs === 0);
  const [hidden, setHidden] = useState(() => recently(DISMISS_KEY, 7) || recently(INSTALLED_KEY, 90));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (delayMs === 0) return;
    const t = setTimeout(() => setReady(true), delayMs);
    return () => clearTimeout(t);
  }, [delayMs]);

  if (!action.available || hidden || !ready) return action.sheet;


  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      /* ignore */
    }
  };

  return (
    <>
      <div
        role="region"
        aria-label="Install ThinkMade"
        className="px-safe fixed inset-x-0 top-[calc(3.75rem+env(safe-area-inset-top))] z-40 mx-auto max-w-xl px-3"
      >
        <div className="flex items-center gap-2 rounded-2xl border border-line bg-surface py-2 pl-4 pr-1.5 shadow-lg">
          <p className="min-w-0 flex-1 text-sm font-semibold leading-snug text-ink">Get the ThinkMade app</p>
          <Button
            className="min-h-11 shrink-0 whitespace-nowrap px-4 text-sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const result = await action.start();
                if (result === 'installed') setHidden(true);
              } finally {
                setBusy(false);
              }
            }}
          >
            Install
          </Button>
          <button type="button" className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-muted hover:text-ink" onClick={dismiss} aria-label="Not now">
            <X size={18} aria-hidden />
          </button>
        </div>
      </div>
      {action.sheet}
    </>
  );
}
