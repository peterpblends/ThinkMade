import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { BookOpen, ChevronLeft, CircleCheck, Heart, MessageCircleQuestion, Pause, Play, RotateCcw, RotateCw, Share2, SkipForward, Star } from 'lucide-react';
import { api } from '../lib/api';
import { formatClock, formatPlays } from '../lib/format';
import type { EpisodeSummary } from '../lib/types';
import { LogoSymbol } from '../components/logo';
import { Notice } from '../components/ui';
import { RATES, usePlayer } from './player-context';
import { DownloadButton } from '../offline/download-button';
import { getDownload } from '../offline/downloads';
import { db } from '../offline/db';
import { flushOutbox, queueFavorite, queueRating } from '../offline/sync';
import { useFeatures } from '../lib/features';
import { ShowArt } from '../components/show-art';
import { publicSlugFor, SHARE_NOTE, shareTarget } from '../lib/share';

interface PlaybackInfo {
  positionMs: number;
  status: 'not_started' | 'in_progress' | 'completed';
  favorite: boolean;
  rating: number | null;
}

function Stars({ value, onChange }: { value: number | null; onChange: (n: number) => void }) {
  return (
    <div role="radiogroup" aria-label="Rate this episode" className="flex gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          aria-label={`${n} star${n > 1 ? 's' : ''}`}
          onClick={() => onChange(n)}
          className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-surface-2"
        >
          <Star aria-hidden size={22} className={value && n <= value ? 'fill-accent text-accent' : 'text-muted'} />
        </button>
      ))}
    </div>
  );
}

export function PlayerScreen() {
  const features = useFeatures();
  const p = usePlayer();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const id = p.current?.id;
  const detail = useQuery({
    queryKey: ['episode', id],
    queryFn: async () => {
      try {
        return await api<EpisodeSummary & { isOwner: boolean }>(`/api/episodes/${id}`);
      } catch (err) {
        const d = await getDownload(id!);
        if (d?.detail) return d.detail as EpisodeSummary & { isOwner: boolean };
        throw err;
      }
    },
    enabled: !!id,
  });
  const info = useQuery({
    queryKey: ['playback', id],
    queryFn: async () => {
      const local = await db.prefs.get(id!).catch(() => undefined);
      const server = await api<PlaybackInfo & { clientUpdatedAt: string | null }>(`/api/playback/${id}`).catch(() => null);
      const lp = await db.playback.get(id!).catch(() => undefined);
      // The newer of this device's record and the server's wins, matching the sync rules.
      const useLocal = !!lp && (!server || Date.parse(lp.clientUpdatedAt ?? '0') >= Date.parse(server.clientUpdatedAt ?? '0'));
      return {
        positionMs: useLocal ? lp!.positionMs : (server?.positionMs ?? 0),
        status: useLocal ? lp!.status : (server?.status ?? 'not_started'),
        favorite: local?.favorite ?? server?.favorite ?? false,
        rating: local?.rating ?? server?.rating ?? null,
      } satisfies PlaybackInfo;
    },
    enabled: !!id,
    retry: false,
  });
  const [shareNote, setShareNote] = useState<string | null>(null);

  if (!p.current) {
    return (
      <div className="flex flex-col items-center gap-4 pt-10 text-center">
        <p className="text-muted">Nothing is playing.</p>
        <Link to="/library" className="font-semibold text-accent-ink underline">Go to My Library</Link>
      </div>
    );
  }
  const ep = p.current;
  const remaining = Math.max(0, p.duration - p.position);
  // Favourites and ratings apply on this device at once and sync when online.
  const setFav = async (on: boolean) => {
    await queueFavorite(ep.id, on);
    await qc.invalidateQueries({ queryKey: ['playback', ep.id] });
    await flushOutbox();
    await qc.invalidateQueries({ queryKey: ['library'] });
  };
  const setRating = async (n: number) => {
    await queueRating(ep.id, n);
    await qc.invalidateQueries({ queryKey: ['playback', ep.id] });
    await flushOutbox();
  };
  // Shares this episode's own link (not the podcast's). The owner of a private podcast can make it public to share.
  const share = async () => {
    setShareNote(null);
    const series = await api<{ id: string; title: string; visibility: string; publicSlug: string | null; isOwner: boolean }>(`/api/series/${ep.seriesId}`).catch(() => null);
    if (!series) {
      setShareNote('Sharing needs a connection.');
      return;
    }
    if (series.visibility !== 'public' && !series.isOwner) {
      setShareNote('This podcast is private, so it can’t be shared.');
      return;
    }
    try {
      const slug = await publicSlugFor(series);
      if (!slug) return;
      const r = await shareTarget({ kind: 'episode', title: ep.title, seriesTitle: ep.seriesTitle, slug, number: ep.number });
      setShareNote(SHARE_NOTE[r]);
    } catch {
      setShareNote('Could not share this episode. Please try again.');
    }
  };
  const status = info.data?.status;

  return (
    <div className="flex flex-col gap-6">
      <Link to={`/series/${ep.seriesId}`} aria-label={`Back to the podcast: ${ep.seriesTitle}`} className="-mb-2 inline-flex min-h-11 max-w-full items-center gap-1 self-start rounded-full pr-3 text-[0.95rem] font-semibold text-accent-ink hover:bg-surface-2">
        <ChevronLeft aria-hidden size={20} className="shrink-0" />
        <span className="truncate">
          {ep.seriesTitle}
        </span>
      </Link>
      <div className="flex flex-col items-center gap-4 text-center">
        <ShowArt
          seriesId={ep.seriesId}
          title={ep.seriesTitle}
          decorative
          className="w-56 rounded-[2rem] shadow-card"
          fallback={
            <div className="flex h-44 w-44 items-center justify-center rounded-[2rem] bg-accent-strong text-[#F7F4EE] shadow-card">
              <LogoSymbol size={110} decorative />
            </div>
          }
        />
        {ep.primaryModelName && (
          <p className="rounded-full bg-sage-soft px-4 py-1.5 text-sm font-semibold text-sage-ink">
            Mental model: {ep.primaryModelName}
          </p>
        )}
        <div>
          <h1 className="text-2xl">{ep.title}</h1>
          <p className="text-muted">
            <Link to={`/series/${ep.seriesId}`} className="underline-offset-4 hover:underline">{ep.seriesTitle}</Link> · Episode {ep.number}
          </p>
          {detail.data && <p className="mt-1 text-sm text-muted">{formatPlays(detail.data.playCount)}</p>}
        </div>
      </div>

      {p.error && <Notice tone="error" role="alert">{p.error}</Notice>}

      <div>
        <label htmlFor="seek" className="sr-only">Position</label>
        <input
          id="seek"
          type="range"
          min={0}
          max={Math.max(1, Math.floor(p.duration))}
          step={1}
          value={Math.floor(p.position)}
          onChange={(e) => p.seek(Number(e.target.value))}
          aria-valuetext={`${formatClock(p.position)} of ${formatClock(p.duration)}`}
          className="h-11 w-full accent-[var(--tm-accent-strong)]"
        />
        <div className="flex justify-between text-sm tabular-nums text-muted">
          <span>{formatClock(p.position)}</span>
          <span aria-label={`${formatClock(remaining)} remaining`}>-{formatClock(remaining)}</span>
        </div>
      </div>

      <div className="flex items-center justify-center gap-4">
        <button type="button" onClick={() => p.skip(-15)} aria-label="Back 15 seconds" className="flex h-14 w-14 items-center justify-center rounded-full hover:bg-surface-2">
          <RotateCcw aria-hidden size={28} />
          <span aria-hidden className="absolute text-[0.6rem] font-bold">15</span>
        </button>
        <button type="button" onClick={p.toggle} aria-label={p.playing ? 'Pause' : 'Play'} className="flex h-20 w-20 items-center justify-center rounded-full bg-accent-strong text-on-accent shadow-card">
          {p.playing ? <Pause aria-hidden size={34} /> : <Play aria-hidden size={34} />}
        </button>
        <button type="button" onClick={() => p.skip(15)} aria-label="Forward 15 seconds" className="flex h-14 w-14 items-center justify-center rounded-full hover:bg-surface-2">
          <RotateCw aria-hidden size={28} />
          <span aria-hidden className="absolute text-[0.6rem] font-bold">15</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => p.setRate(RATES[(RATES.indexOf(p.rate as (typeof RATES)[number]) + 1) % RATES.length]!)}
          aria-label={`${p.rate}× playback speed`}
          className="min-h-11 rounded-full border border-line px-4 text-sm font-semibold tabular-nums"
        >
          {p.rate}×
        </button>
        {p.hasNext && (
          <button type="button" onClick={p.next} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line px-4 text-sm font-semibold">
            <SkipForward aria-hidden size={18} /> Next episode
          </button>
        )}
        <button
          type="button"
          aria-pressed={!!info.data?.favorite}
          onClick={() => void setFav(!info.data?.favorite)}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line px-4 text-sm font-semibold"
        >
          <Heart aria-hidden size={18} className={info.data?.favorite ? 'fill-accent text-accent' : ''} /> {info.data?.favorite ? 'Favorited' : 'Favorite'}
        </button>
        <button type="button" onClick={() => void share()} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line px-4 text-sm font-semibold">
          <Share2 aria-hidden size={18} /> Share
        </button>
        <button
          type="button"
          onClick={() => {
            p.markStatus(status === 'completed' ? 'not_started' : 'completed');
            setTimeout(() => void qc.invalidateQueries({ queryKey: ['playback', ep.id] }), 400);
          }}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line px-4 text-sm font-semibold"
        >
          <CircleCheck aria-hidden size={18} /> {status === 'completed' ? 'Mark as not started' : 'Mark as completed'}
        </button>
      </div>
      <div className="flex justify-center">
        <DownloadButton ep={ep} loadDetail={() => api(`/api/episodes/${ep.id}`)} />
      </div>
      {shareNote && <Notice>{shareNote}</Notice>}

      <div className="flex flex-col items-center gap-1">
        <Stars value={info.data?.rating ?? null} onChange={(n) => void setRating(n)} />
      </div>

      {features.coach && (
        <button
          type="button"
          onClick={() => navigate(`/coach/${ep.id}`)}
          className="inline-flex min-h-14 items-center justify-center gap-2 rounded-full border-2 border-accent-strong px-5 text-[1.05rem] font-semibold text-accent-ink"
        >
          <MessageCircleQuestion aria-hidden size={22} /> Coach Me
        </button>
      )}
      {features.coach && <p className="-mt-3 text-center text-sm text-muted">Talk this episode through with an AI coach: ask questions, role-play a situation, or practise applying it to your life.</p>}

      {detail.data && (
        <section className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5">
          {detail.data.keyTakeaways.length > 0 && (
            <div>
              <h2 className="text-lg">Key takeaways</h2>
              <ul className="mt-1 list-disc pl-5">{detail.data.keyTakeaways.map((k) => <li key={k}>{k}</li>)}</ul>
            </div>
          )}
          {detail.data.sources.length > 0 && (
            <div>
              <h2 className="flex items-center gap-1.5 text-lg"><BookOpen aria-hidden size={18} /> Books and sources</h2>
              <ul className="mt-1 flex flex-col gap-1">
                {detail.data.sources.map((s) => (
                  <li key={s.title}>{s.url ? <a className="text-accent-ink underline underline-offset-4" href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a> : s.title}</li>
                ))}
              </ul>
            </div>
          )}
          {detail.data.transcript && (
            <details>
              <summary className="min-h-11 cursor-pointer py-2 font-semibold text-accent-ink">Transcript</summary>
              <div className="whitespace-pre-line pt-2 text-[0.95rem] leading-relaxed">{detail.data.transcript}</div>
            </details>
          )}
        </section>
      )}
    </div>
  );
}
