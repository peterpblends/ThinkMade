import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { and, desc, eq, sql } from 'drizzle-orm';
import { assembleEpisode } from '@thinkmade/ai';
import { schema, queryRows } from '@thinkmade/db';
import { DEFAULT_APP_SETTINGS, DEFAULT_PRODUCTION, fallbackVoices, isGeminiVoice, type GenerationOptions } from '@thinkmade/shared';
import type { WorkerDeps } from './deps';
import { storageTakeCache } from './take-cache';

type Episode = typeof schema.episode.$inferSelect;
type Person = { id: string; name: string; voice: string };
interface PodcastVoices {
  /** Gemini voice → the stand-in it is heard in, for the whole podcast. */
  voiceFallback: Record<string, string>;
  /** The podcast's hosts, with the voices they were cast with. */
  hosts?: Person[];
  /** Each episode's guest (by episode number), with the voice they were cast with. */
  episodeGuests?: Record<string, Person>;
  /** Every episode is in the podcast's stand-in voices (Pocket's while it was running). */
  voicesMatched?: boolean;
}

/** Whether Pocket TTS (the most natural free stand-ins) is running on this machine. */
const pocketReady = (deps: Pick<WorkerDeps, 'tts'>) => deps.tts.handles?.('pocket:jane') === true;

/**
 * A podcast's voices are the same in every episode. Once Gemini's allowance runs out part-way through a podcast,
 * its later episodes are recorded with stand-in voices; its earlier episodes are recorded again here with the same
 * stand-ins (from their saved scripts), so a host never changes voice from one episode to the next. A podcast
 * whose stand-ins are older, less natural voices moves to Pocket's when Pocket is running. Each person is
 * recognised by who they are in the podcast's cast (not by the voice they were last recorded in), so a move that
 * takes several runs carries on where it stopped. Returns how many episodes were recorded again.
 */
export async function harmoniseSeriesVoices(deps: WorkerDeps, seriesId: string, opts: { limit?: number; signal?: AbortSignal; onProgress?: () => Promise<void> } = {}): Promise<number> {
  const { db } = deps;
  // The podcast's own job (not one voicing a translation) holds its cast and stand-in voices.
  const jobs = await db.select().from(schema.generationJob).where(eq(schema.generationJob.seriesId, seriesId)).orderBy(desc(schema.generationJob.createdAt));
  const job = jobs.find((j) => !(j.options as { translate?: unknown }).translate && (j.state as Partial<PodcastVoices> | null)?.voiceFallback);
  if (!job) return 0;
  const state = job.state as unknown as PodcastVoices;
  if (!Object.keys(state.voiceFallback).length) return 0;
  const options = job.options as unknown as GenerationOptions;
  const usable = (v: string) => deps.tts.handles?.(v) !== false;
  const pool = options.voicePool ?? DEFAULT_APP_SETTINGS.voices.available;
  const pocket = pocketReady(deps);
  const save = async (extra: Record<string, unknown> = {}) =>
    db.execute(
      sql`update generation_job set state = (state || ${JSON.stringify({ voiceFallback: state.voiceFallback, ...extra })}::jsonb) where series_id = ${seriesId} and state ? 'voiceFallback'`,
    );
  if (pocket && Object.values(state.voiceFallback).some((v) => !v.startsWith('pocket:'))) {
    // Moved to Pocket's voices; a podcast with more guests than Pocket has voices keeps an older one for the rest.
    const kept = Object.fromEntries(Object.entries(state.voiceFallback).filter(([, v]) => v.startsWith('pocket:')));
    const moved = fallbackVoices(Object.keys(state.voiceFallback), { pool, existing: kept, usable });
    if (Object.keys(moved).some((k) => moved[k] !== state.voiceFallback[k])) {
      state.voiceFallback = moved;
      await save();
      deps.log?.('podcast moved to Pocket TTS voices', { seriesId, voices: state.voiceFallback });
    }
  }
  // The voice someone was cast with: the podcast's host, or this episode's guest.
  const castVoice = (e: Episode, h: Person) =>
    state.hosts?.find((x) => x.id === h.id && x.name === h.name)?.voice ?? (state.episodeGuests?.[String(e.number)]?.name === h.name ? state.episodeGuests[String(e.number)]!.voice : undefined) ?? h.voice;
  // The voice someone should be heard in: a Gemini voice is always heard in the podcast's stand-in.
  const heardIn = (e: Episode, h: Person) => {
    const cast = castVoice(e, h);
    return isGeminiVoice(cast) ? (state.voiceFallback[cast] ?? cast) : cast;
  };
  const [series] = await db.select().from(schema.podcastSeries).where(eq(schema.podcastSeries.id, seriesId));
  if (!series) return 0;
  const mixed = (await db.select().from(schema.episode).where(and(eq(schema.episode.seriesId, seriesId), eq(schema.episode.status, 'ready'))).orderBy(schema.episode.number)).filter(
    (e) => !!e.script?.length && (e.hosts ?? []).some((h) => isGeminiVoice(h.voice) || heardIn(e, h) !== h.voice),
  );
  const todo = mixed.slice(0, opts.limit ?? Infinity);
  for (const e of todo) {
    opts.signal?.throwIfAborted();
    await revoice(deps, e, series.originalLanguage ?? 'en', options, state, castVoice, usable, save, opts.onProgress);
  }
  // Every episode done: the podcast isn't looked at again (unless Pocket wasn't running, to move it later).
  if (todo.length === mixed.length && (pocket || !Object.values(state.voiceFallback).length)) await save({ voicesMatched: true });
  return todo.length;
}

async function revoice(
  deps: WorkerDeps,
  e: Episode,
  language: string,
  options: GenerationOptions,
  state: PodcastVoices,
  castVoice: (e: Episode, h: Person) => string,
  usable: (v: string) => boolean,
  save: () => Promise<unknown>,
  onProgress?: () => Promise<void>,
) {
  const { db } = deps;
  // Each person as cast (Gemini's voice), whatever they were last recorded in.
  const hosts = (e.hosts ?? []).map((h) => ({ ...h, voice: castVoice(e, h) }));
  // Stand-ins this podcast already uses are kept; a voice it hasn't mapped yet (a guest) gets its own.
  const map = fallbackVoices(
    hosts.map((h) => h.voice),
    { pool: options.voicePool ?? DEFAULT_APP_SETTINGS.voices.available, existing: state.voiceFallback, others: hosts.filter((h) => !isGeminiVoice(h.voice)).map((h) => h.voice), usable },
  );
  if (Object.keys(map).some((k) => state.voiceFallback[k] !== map[k])) {
    state.voiceFallback = map;
    await save();
  }
  const voiceOf = (id: string) => {
    const v = hosts.find((h) => h.id === id)?.voice ?? hosts[0]?.voice ?? '';
    return map[v] ?? v;
  };
  const nameOf = (id: string) => hosts.find((h) => h.id === id)?.name ?? 'Host';
  const production = { ...DEFAULT_PRODUCTION, ...options.production };
  const workDir = join(deps.workDir, `harmonise-${e.id}`);
  mkdirSync(workDir, { recursive: true });
  const outFile = join(workDir, `${e.id}.mp3`);
  try {
    const audio = await assembleEpisode({
      takeCache: storageTakeCache(deps.storage),
      turns: e.script!.map((s) => ({ voice: voiceOf(s.speaker), speaker: nameOf(s.speaker), text: s.text })),
      pacing: production.pacing,
      expressiveness: production.expressiveness,
      natural: options.naturalDelivery === true,
      language,
      tts: deps.tts,
      outFile,
      workDir,
      bitrateKbps: options.bitrateKbps,
      ...(onProgress ? { onProgress } : {}),
    });
    // A new version number gives the new recording its own address, so no one hears a cached copy of the old.
    const version = Math.max(e.version, e.previousVersion?.version ?? 0) + 1;
    const audioKey = `audio/${e.seriesId}/${e.id}-v${version}.mp3`;
    await deps.storage.putFile(audioKey, outFile, 'audio/mpeg');
    await db
      .update(schema.episode)
      .set({ version, audioKey, audioBytes: audio.bytes, durationSeconds: audio.durationSeconds, hosts: hosts.map((h) => ({ ...h, voice: map[h.voice] ?? h.voice })) })
      .where(eq(schema.episode.id, e.id));
    if (e.audioKey && e.audioKey !== e.previousVersion?.audioKey) await deps.storage.delete(e.audioKey).catch(() => {});
    deps.log?.("episode recorded again with the podcast's stand-in voices", { episode: e.number, seriesId: e.seriesId, voices: hosts.map((h) => `${h.name}=${map[h.voice] ?? h.voice}`) });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Podcasts that have stand-in voices and may still have episodes in other voices: not yet marked as all matching
 * (while Pocket TTS is running), or with an episode still in Gemini's voices.
 */
export async function seriesWithMixedVoices(deps: Pick<WorkerDeps, 'db' | 'tts'>): Promise<string[]> {
  const pocket = pocketReady(deps);
  const rows = await queryRows<{ series_id: string }>(
    deps.db,
    sql`select distinct e.series_id from episode e
        join generation_job j on j.series_id = e.series_id and j.state ? 'voiceFallback' and j.state->'voiceFallback' <> '{}'::jsonb
        where e.status = 'ready' and e.script is not null
          and (e.hosts::text like '%gemini:%'
               or (${pocket} and not exists (select 1 from generation_job k where k.series_id = e.series_id and k.state ? 'voicesMatched')))`,
  );
  return rows.map((r) => r.series_id);
}
