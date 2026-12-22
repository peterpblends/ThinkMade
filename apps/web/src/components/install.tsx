import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Share, X } from 'lucide-react';
import { INSTALLED_KEY, recently, useInstall } from '../lib/install';
import { Button } from './ui';

/** Where the browser's own Share button is: the only share menu on Apple devices that has Add to Home Screen. */
export type SharePlace = { at: 'bottom' | 'bottom-right' | 'top-right'; tap: string };

export function sharePlace(
  ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  touch: number = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints,
): SharePlace {
  // Chrome, Edge and Firefox on iPhone and iPad: Share is in the address bar, top right.
  if (/CriOS|EdgiOS|FxiOS/.test(ua)) return { at: 'top-right', tap: 'Tap Share above' };
  // iPad (which reports itself as a Mac) and Safari on a Mac: Share is in the toolbar, top right.
  if (/iPad/.test(ua) || /Macintosh/.test(ua)) return { at: 'top-right', tap: touch > 1 || /iPad/.test(ua) ? 'Tap Share above' : 'Click Share above' };
  // Safari 26 on iPhone keeps Share under the ••• button, bottom right; earlier versions have it bottom centre.
  if (Number(ua.match(/Version\/(\d+)/)?.[1] ?? 0) >= 26) return { at: 'bottom-right', tap: 'Tap ••• below, then Share' };
  return { at: 'bottom', tap: 'Tap Share below' };
}

const ARROW_POSITION: Record<SharePlace['at'], string> = {
  bottom: 'bottom-[calc(0.5rem+env(safe-area-inset-bottom))] inset-x-3 items-center',
  'bottom-right': 'bottom-[calc(0.5rem+env(safe-area-inset-bottom))] inset-x-3 items-end',
  'top-right': 'top-[calc(0.5rem+env(safe-area-inset-top))] inset-x-3 items-end',
};

/**
 * Apple devices: Apple lets no website install itself or open the browser's own Share menu, so this dims the page
 * and points a large arrow at the Share button, where Add to Home Screen (or Add to Dock) is. Tap anywhere to close.
 */
export function IOSInstallSheet({ open, onClose, action = 'Add to Home Screen' }: { open: boolean; onClose: () => void; action?: string }) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open, onClose]);
  if (!open) return null;
  const place = sharePlace();
  const up = place.at === 'top-right';
  const Arrow = up ? ArrowUp : ArrowDown;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`How to ${action.toLowerCase().replace('add to', 'add ThinkMade to your')}`}
      className="fixed inset-0 z-[60] bg-black/80 text-white"
      onClick={onClose}
    >
      <div className={`absolute flex gap-2 ${ARROW_POSITION[place.at]} ${up ? 'flex-col-reverse' : 'flex-col'}`}>
        <p className="w-full max-w-sm self-center rounded-2xl bg-surface px-4 py-3 text-center text-[1.05rem] font-semibold leading-snug text-ink shadow-lg">
          {place.tap.split('Share').map((part, i) => (
            <span key={i}>
              {i > 0 && (
                <>
                  <span className="whitespace-nowrap">
                    <Share aria-hidden className="mx-0.5 -mt-1 inline text-accent-ink" size={20} />
                    Share
                  </span>
                </>
              )}
              {part}
            </span>
          ))}
          <span className="block font-normal text-muted">then {action}</span>
          <span className="mt-2 block text-xs font-normal text-muted">Tap anywhere to close</span>
        </p>
        <Arrow aria-hidden strokeWidth={3} size={56} className={`drop-shadow-lg motion-safe:animate-bounce ${place.at === 'bottom' ? '' : 'mr-1'}`} />
      </div>
    </div>
  );
}

/** Starts installing: the browser's install dialog, or on Apple devices an arrow to the Share button, where Add to Home Screen / Add to Dock is. */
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
 * One tap installs (or, on Apple devices, points at the Share button, where Add to Home Screen is). Dismissed, it comes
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
