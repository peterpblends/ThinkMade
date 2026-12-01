import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { and, desc, eq, sql } from 'drizzle-orm';
import { assembleEpisode } from '@thinkmade/ai';
import { schema, queryRows } from '@thinkmade/db';
import { DEFAULT_APP_SETTINGS, DEFAULT_PRODUCTION, fallbackVoices, isGeminiVoice, type GenerationOptions } from '@thinkmade/shared';
import type { WorkerDeps } from './deps';
import { storageTakeCache } from './take-cache';

type Episode = typeof schema.episode.$inferSelect;

/**
 * A podcast's voices are the same in every episode. Once Gemini's allowance runs out part-way through a podcast,
 * its later episodes are recorded with stand-in voices; its earlier episodes, recorded with Gemini's voices, are
 * recorded again here with the same stand-ins (from their saved scripts), so a host never changes voice from
 * one episode to the next. Returns how many episodes were recorded again.
 */
export async function harmoniseSeriesVoices(deps: WorkerDeps, seriesId: string, opts: { limit?: number; signal?: AbortSignal; onProgress?: () => Promise<void> } = {}): Promise<number> {
  const { db } = deps;
  // The podcast's own job (not one voicing a translation) holds its stand-in voices.
  const jobs = await db.select().from(schema.generationJob).where(eq(schema.generationJob.seriesId, seriesId)).orderBy(desc(schema.generationJob.createdAt));
  const job = jobs.find((j) => !(j.options as { translate?: unknown }).translate && (j.state as { voiceFallback?: Record<string, string> } | null)?.voiceFallback);
  if (!job) return 0;
  const state = job.state as { voiceFallback: Record<string, string> };
  if (!Object.keys(state.voiceFallback).length) return 0;
  const options = job.options as unknown as GenerationOptions;
  const [series] = await db.select().from(schema.podcastSeries).where(eq(schema.podcastSeries.id, seriesId));
  if (!series) return 0;
  const mixed = (await db.select().from(schema.episode).where(and(eq(schema.episode.seriesId, seriesId), eq(schema.episode.status, 'ready'))).orderBy(schema.episode.number)).filter(
    (e) => !!e.script?.length && (e.hosts ?? []).some((h) => isGeminiVoice(h.voice)),
  );
  let done = 0;
  for (const e of mixed.slice(0, opts.limit ?? Infinity)) {
    opts.signal?.throwIfAborted();
    await revoice(deps, e, series.originalLanguage ?? 'en', options, state, job.id, opts.onProgress);
    done++;
  }
  return done;
}

async function revoice(deps: WorkerDeps, e: Episode, language: string, options: GenerationOptions, state: { voiceFallback: Record<string, string> }, jobId: string, onProgress?: () => Promise<void>) {
  const { db } = deps;
  const hosts = e.hosts ?? [];
  // Stand-ins this podcast already uses are kept; a voice it hasn't mapped yet (a guest) gets its own.
  const map = fallbackVoices(
    hosts.map((h) => h.voice),
    { pool: options.voicePool ?? DEFAULT_APP_SETTINGS.voices.available, existing: state.voiceFallback, others: hosts.filter((h) => !isGeminiVoice(h.voice)).map((h) => h.voice) },
  );
  if (Object.keys(map).some((k) => state.voiceFallback[k] !== map[k])) {
    state.voiceFallback = map;
    await db.execute(sql`update generation_job set state = jsonb_set(state, '{voiceFallback}', ${JSON.stringify(map)}::jsonb) where id = ${jobId}`);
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
    deps.log?.('episode recorded again with the podcast\'s stand-in voices', { episode: e.number, seriesId: e.seriesId, voices: hosts.map((h) => `${h.name}=${map[h.voice] ?? h.voice}`) });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

/** Podcasts that have stand-in voices but still have episodes in Gemini's voices (made before this fix). */
export async function seriesWithMixedVoices(deps: Pick<WorkerDeps, 'db'>): Promise<string[]> {
  const rows = await queryRows<{ series_id: string }>(
    deps.db,
    sql`select distinct e.series_id from episode e
        where e.status = 'ready' and e.script is not null and e.hosts::text like '%gemini:%'
          and exists (select 1 from generation_job j where j.series_id = e.series_id and j.state ? 'voiceFallback' and j.state->'voiceFallback' <> '{}'::jsonb)`,
  );
  return rows.map((r) => r.series_id);
}
