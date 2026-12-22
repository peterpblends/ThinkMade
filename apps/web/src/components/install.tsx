import { useEffect, useState } from 'react';
import { Share, SquarePlus, X } from 'lucide-react';
import { INSTALLED_KEY, recently, useInstall } from '../lib/install';
import { Logo } from './logo';
import { Button } from './ui';
import { Sheet } from './sheet';

/** Only for Apple browsers that can't open the share menu from a page: where to find Add to Home Screen. */
export function IOSInstallSheet({ open, onClose, action = 'Add to Home Screen' }: { open: boolean; onClose: () => void; action?: string }) {
  return (
    <Sheet open={open} onClose={onClose} title="Install ThinkMade">
      <ol className="flex flex-col gap-3 text-[0.98rem]">
        <li className="flex items-start gap-3">
          <Share aria-hidden className="mt-0.5 shrink-0 text-accent-ink" size={22} />
          <span>
            Tap the <strong>Share</strong> button.
          </span>
        </li>
        <li className="flex items-start gap-3">
          <SquarePlus aria-hidden className="mt-0.5 shrink-0 text-accent-ink" size={22} />
          <span>
            Choose <strong>{action}</strong>.
          </span>
        </li>
      </ol>
      <Button block className="mt-5" onClick={onClose}>
        Got it
      </Button>
    </Sheet>
  );
}

/** Starts installing: the browser's install dialog, or Apple's share menu with Add to Home Screen / Add to Dock in it. */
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
 * One tap installs (or, on Apple devices, opens the share menu where Add to Home Screen is). Dismissed, it comes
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

  const apple = action.path === 'share' || action.path === 'steps';
  const label = apple ? action.appleAction : 'Install app';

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
        <div className="flex items-center gap-3 rounded-2xl border border-line bg-surface py-2.5 pl-3 pr-1.5 shadow-lg">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-2" aria-hidden>
            <Logo size={22} />
          </span>
          <p className="min-w-0 flex-1 text-sm leading-snug text-ink">
            <strong className="block">Get the ThinkMade app</strong>
            <span className="text-muted">{apple ? `One tap, then ${action.appleAction}.` : 'Opens full screen, right from your home screen.'}</span>
          </p>
          <Button
            className="min-h-11 shrink-0 px-4 text-sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const result = await action.start();
                if (result === 'installed' || result === 'shared') setHidden(true);
              } finally {
                setBusy(false);
              }
            }}
          >
            {label}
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
