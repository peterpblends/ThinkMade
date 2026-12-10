import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { pruneEvictedDownloads } from './downloads';
import { announceDownloadsChanged } from './hooks';
import { startSyncTriggers } from './sync';
import { setSignedIn } from './player-adapters';
import { useSession } from '../lib/auth-client';
import { PLAY_COUNTED_EVENT } from '../player/player-context';

/** Starts background sync for the life of the app and refreshes server data after changes are sent. */
export function SyncManager() {
  const qc = useQueryClient();
  const { user, isPending } = useSession();
  useEffect(() => {
    // Offline the session cannot be checked; keep recording so the listener's progress is not lost.
    if (!isPending) setSignedIn(!!user || navigator.onLine === false);
  }, [user, isPending]);
  // A counted play shows at once wherever the episode is on screen.
  useEffect(() => {
    const onPlay = (e: Event) => {
      const { episodeId, playCount } = (e as CustomEvent<{ episodeId: string; playCount: number }>).detail;
      const withCount = (data: unknown) => {
        if (!data || typeof data !== 'object') return data;
        const d = data as { id?: string; episodes?: Array<{ id: string }> };
        if (d.id === episodeId && !d.episodes) return { ...d, playCount };
        if (Array.isArray(d.episodes) && d.episodes.some((x) => x.id === episodeId)) return { ...d, episodes: d.episodes.map((x) => (x.id === episodeId ? { ...x, playCount } : x)) };
        return data;
      };
      qc.setQueriesData({ queryKey: ['episode', episodeId] }, withCount);
      qc.setQueriesData({ queryKey: ['series'] }, withCount);
      qc.setQueriesData({ queryKey: ['public'] }, withCount);
    };
    window.addEventListener(PLAY_COUNTED_EVENT, onPlay);
    return () => window.removeEventListener(PLAY_COUNTED_EVENT, onPlay);
  }, [qc]);
  useEffect(() => {
    void pruneEvictedDownloads().then((n) => n && announceDownloadsChanged());
    return startSyncTriggers(() => {
      void qc.invalidateQueries({ queryKey: ['library'] });
      void qc.invalidateQueries({ queryKey: ['playback'] });
    });
  }, [qc]);
  return null;
}
