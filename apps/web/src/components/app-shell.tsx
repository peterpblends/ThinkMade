import { TermsGate } from './terms-gate';
import { FeedbackGate } from './feedback-gate';
import { useEffect } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router';
import { useSession } from '../lib/auth-client';
import { BottomNav } from './bottom-nav';
import { TopBar } from './top-bar';
import { UpdatePrompt } from './update-prompt';
import { MiniPlayer } from '../player/mini-player';
import { useOptionalPlayer } from '../player/player-context';
import { useOnline } from '../offline/hooks';

/** A tapped "ready" notification while the app is open: go to the podcast without reloading. */
function useOpenFromNotifications() {
  const navigate = useNavigate();
  useEffect(() => {
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (!sw) return;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; url?: string } | null;
      if (data?.type !== 'thinkmade:open' || typeof data.url !== 'string') return;
      const url = new URL(data.url, window.location.origin);
      if (url.origin === window.location.origin) void navigate(url.pathname + url.search + url.hash);
    };
    sw.addEventListener('message', onMessage);
    return () => sw.removeEventListener('message', onMessage);
  }, [navigate]);
}

export function AppShell() {
  useOpenFromNotifications();
  const location = useLocation();
  const player = useOptionalPlayer();
  const showMini = !!player?.current && location.pathname !== '/player';
  const online = useOnline();
  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2">
        Skip to content
      </a>
      <TopBar />
      {!online && (
        <div role="status" className="bg-sage-soft px-4 py-2 text-center text-sm text-ink">
          You're offline. Downloaded episodes still play, and your progress will sync later.
        </div>
      )}
      <main id="main" className={`px-safe mx-auto w-full max-w-xl flex-1 pt-6 ${showMini ? 'pb-[calc(10.5rem+env(safe-area-inset-bottom))]' : 'pb-[calc(6rem+env(safe-area-inset-bottom))]'}`}>
        <Outlet />
      </main>
      {showMini && <MiniPlayer />}
      <BottomNav />
      <UpdatePrompt />
      <TermsGate />
      <FeedbackGate />
    </div>
  );
}

/** Redirects to sign-in, remembering where the user was going. */
export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, isPending } = useSession();
  const location = useLocation();
  if (isPending) return <p className="text-muted" role="status">Loading…</p>;
  if (!user) return <Navigate to={`/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}
