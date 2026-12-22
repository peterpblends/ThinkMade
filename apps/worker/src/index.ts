import { hostname } from 'node:os';
import { join } from 'node:path';
import {
  createGeminiTts,
  createKokoroTts,
  createPhononTts,
  createPocketTts,
  createVoiceRouterTts,
  createLlm,
  createStorage,
  createEmailSender,
  createEmbedder,
  createStt,
  createToneTts,
  setFakeResponder,
  verifyBook,
  describeBook,
  type TtsEngine,
} from '@thinkmade/ai';
import { defaultStageModel, getActiveAppSettings, getStageModel, indexSeriesEmbedding, seriesNeedingIndex, schema, seedModelConfig, type Db } from '@thinkmade/db';
import type { WorkerDeps } from './deps';
import { runJob } from './pipeline';
import { createListenerNotifier } from '@thinkmade/notify';
import { and, desc, eq } from 'drizzle-orm';
import { claimNextJob } from './queue';
import { cleanupExpiredUploads } from './media';
import { fakeResponder, fakeVerifyBook } from './testing/fake-responder';

export { cleanSpeakerLabels, episodeTokenAllowance, runJob, splitLongLines } from './pipeline';
export { recoverBudgetStops, releaseVoiceWaits } from './recover';
export { cleanupExpiredUploads } from './media';
export { ensureVoiceSamples } from './voice-samples';
export { claimNextJob } from './queue';
export { createListenerNotifier, pushKeys, type ListenerNotice, type PushSend } from '@thinkmade/notify';
export type { WorkerDeps } from './deps';
export { fakeResponder, fakeVerifyBook, setFakeValidation } from './testing/fake-responder';

type Env = Record<string, string | undefined>;

/** One model for every stage from env (a local model, or fake in tests); null means the free per-stage defaults. */
export function defaultModel(env: Env): { provider: string; model: string } | null {
  if (env.DEFAULT_LLM_PROVIDER && env.DEFAULT_LLM_MODEL) return { provider: env.DEFAULT_LLM_PROVIDER, model: env.DEFAULT_LLM_MODEL };
  if (env.DEFAULT_LLM_PROVIDER === 'fake' || (!env.DEFAULT_LLM_PROVIDER && env.NODE_ENV === 'test')) return { provider: 'fake', model: 'fake' };
  return null;
}

/** Phonon voices go to Phonon (Kokoro if it fails); Kokoro voices go to Kokoro. `tone` is for tests. */
export function createTts(env: Env): TtsEngine {
  const provider = env.TTS_PROVIDER ?? (env.NODE_ENV === 'test' ? 'tone' : 'phonon');
  if (provider === 'tone') {
    if (env.NODE_ENV === 'production') throw new Error('The tone test voice is not allowed in production.');
    return createToneTts();
  }
  const kokoro = createKokoroTts({ dtype: (env.KOKORO_DTYPE as 'q8' | 'fp32' | undefined) ?? 'q8' });
  if (provider === 'kokoro') return createVoiceRouterTts({ kokoro }); // Phonon voices map to the closest Kokoro ones
  // Gemini's voices are the most natural; used whenever the key can speak with them (TTS_GEMINI=off turns them off).
  const gemini = env.GEMINI_API_KEY && env.TTS_GEMINI !== 'off' ? createGeminiTts({ apiKey: env.GEMINI_API_KEY }) : undefined;
  // Pocket TTS (natural, free, the same voice every time) when its local server runs (POCKET_TTS_URL).
  const pocket = env.POCKET_TTS_URL ? createPocketTts({ url: env.POCKET_TTS_URL }) : undefined;
  return createVoiceRouterTts({ gemini, pocket, phonon: createPhononTts(env.MODEL_CACHE_DIR ? { cacheDir: join(env.MODEL_CACHE_DIR, 'phonon') } : {}), kokoro });
}

/** Builds worker dependencies from environment variables. */
export async function createWorkerDeps(db: Db, env: Env = process.env, overrides: Partial<WorkerDeps> = {}): Promise<WorkerDeps> {
  const fake = env.NODE_ENV !== 'production' && (env.DEFAULT_LLM_PROVIDER === 'fake' || (!env.DEFAULT_LLM_PROVIDER && env.NODE_ENV === 'test'));
  if (fake) setFakeResponder(fakeResponder);
  await seedModelConfig(db, defaultModel(env));
  return {
    db,
    llm: async (stage) => {
      const cfg = (await getStageModel(db, stage)) ?? defaultStageModel(stage, defaultModel(env));
      return createLlm(cfg, env);
    },
    tts: createTts(env),
    stt: createStt(env),
    embedder: createEmbedder(await getStageModel(db, 'embed'), env),
    notifyAdmins: async (subject, text) => {
      const to = (await getActiveAppSettings(db)).bugReports.email;
      if (!to || env.NODE_ENV === 'test') return false;
      const sender = createEmailSender(env);
      const r = await sender.send({ to, subject, text });
      await db
        .insert(schema.emailDelivery)
        .values({ to, subject, kind: 'quality_hold', provider: sender.provider, status: r.ok ? 'sent' : 'failed', providerId: r.ok ? r.id : null, error: r.ok ? null : r.error })
        .catch(() => {});
      return r.ok;
    },
    ...(env.NODE_ENV === 'test' ? {} : { notifyListener: createListenerNotifier(db, { env, log: (message, extra) => console.info(`[worker] ${message}`, extra ?? '') }) }),
    storage: createStorage(env),
    verifyBook: env.BOOK_VERIFIER === 'fake' || (fake && env.BOOK_VERIFIER !== 'live') ? fakeVerifyBook : (claim) => verifyBook(claim),
    ...(env.BOOK_VERIFIER === 'fake' || (fake && env.BOOK_VERIFIER !== 'live') ? {} : { describeBook: (book) => describeBook(book) }),
    workDir: env.WORK_DIR ?? join('.data', 'work'),
    workerId: `${hostname()}:${process.pid}`,
    leaseSeconds: 600,
    log: (message, extra) => console.info(`[worker] ${message}`, extra ?? ''),
    ...overrides,
  };
}

/**
 * Gives public series a search vector from the current embedder: new ones the API couldn't index,
 * and older ones made by a previous embedder. Returns how many were indexed.
 */
export async function reindexPublicSeries(deps: Pick<WorkerDeps, 'db' | 'embedder'>, limit = 20): Promise<number> {
  if (!deps.embedder) return 0;
  const ids = await seriesNeedingIndex(deps.db, deps.embedder.name, limit);
  for (const id of ids) await indexSeriesEmbedding(deps.db, deps.embedder, id);
  return ids.length;
}

/**
 * With the automatic quality editor switched on, episodes still held for a person go to it instead: each podcast
 * with held episodes has its job resumed once (from its saved drafts, with a fresh token allowance and the editor
 * on). Returns how many podcasts were resumed.
 */
export async function sendHeldEpisodesToEditor(db: Db, log: (message: string, extra?: Record<string, unknown>) => void = (m, e) => console.info(`[worker] ${m}`, e ?? '')): Promise<number> {
  const held = await db.selectDistinct({ seriesId: schema.episode.seriesId }).from(schema.episode).where(eq(schema.episode.status, 'needs_review'));
  let resumed = 0;
  for (const { seriesId } of held) {
    if (!seriesId) continue;
    const [job] = await db.select().from(schema.generationJob).where(eq(schema.generationJob.seriesId, seriesId)).orderBy(desc(schema.generationJob.createdAt)).limit(1);
    if (!job || !['failed', 'partial', 'succeeded', 'cancelled'].includes(job.status)) continue;
    const prior = (job.state ?? {}) as Record<string, unknown> & { editorResumed?: boolean; scripts?: Record<string, { tokens?: number }> };
    if (prior.editorResumed) continue;
    // A fresh start, as when a person retries it: the rate-limit wait, automatic restarts and token allowances too.
    const { rateLimitRetries: _r, rateLimitedSince: _s, autoRestarts: _a, tokens: _t, ...state } = prior;
    if (state.scripts) state.scripts = Object.fromEntries(Object.entries(state.scripts).map(([k, v]) => [k, { ...v, tokens: 0 }]));
    const updated = await db
      .update(schema.generationJob)
      .set({
        status: 'queued',
        attempts: 0,
        error: null,
        finishedAt: null,
        cancelRequested: 0,
        runAfter: new Date(),
        options: { ...(job.options as Record<string, unknown>), qualityAgent: true },
        state: { ...state, editorResumed: true },
      })
      .where(and(eq(schema.generationJob.id, job.id), eq(schema.generationJob.status, job.status)))
      .returning({ id: schema.generationJob.id });
    if (!updated.length) continue;
    await db.update(schema.podcastSeries).set({ status: 'generating' }).where(eq(schema.podcastSeries.id, seriesId));
    log('held episodes sent to the quality editor', { jobId: job.id, seriesId });
    resumed++;
  }
  return resumed;
}

/** Claims and runs one job. Returns false when the queue is empty. */
export async function runNextJob(deps: WorkerDeps): Promise<boolean> {
  const settings = await getActiveAppSettings(deps.db);
  if (settings.features.qualityAgent) await sendHeldEpisodesToEditor(deps.db, deps.log).catch((e) => deps.log?.('could not send held episodes to the quality editor', { error: String(e) }));
  const job = await claimNextJob(deps.db, deps.workerId, { leaseSeconds: deps.leaseSeconds ?? 600, concurrency: settings.limits.generationConcurrency });
  if (!job) return false;
  await runJob(job, deps);
  return true;
}

/** Polls the queue until stopped. Runs jobs one at a time per worker process. */
export function startWorker(deps: WorkerDeps, opts: { pollMs?: number } = {}) {
  let stopped = false;
  let wake: (() => void) | null = null;
  let lastCleanup = 0;
  let lastIndex = 0;
  const loop = (async () => {
    while (!stopped) {
      if (Date.now() - lastCleanup > 30 * 60_000) {
        lastCleanup = Date.now();
        await cleanupExpiredUploads(deps).catch((err) => deps.log?.('cleanup failed', { message: String(err) }));
      }
      if (Date.now() - lastIndex > 5 * 60_000) {
        lastIndex = Date.now();
        await reindexPublicSeries(deps).catch((err) => deps.log?.('search indexing failed', { message: String(err) }));
      }
      let worked = false;
      try {
        worked = await runNextJob(deps);
      } catch (err) {
        deps.log?.('worker loop error', { message: err instanceof Error ? err.message : String(err) });
      }
      if (!worked && !stopped) {
        await new Promise<void>((r) => {
          wake = r;
          setTimeout(r, opts.pollMs ?? 2000);
        });
        wake = null;
      }
    }
  })();
  return {
    /** Ask the loop to check the queue now (e.g. right after a job is created in-process). */
    poke: () => wake?.(),
    stop: async () => {
      stopped = true;
      wake?.();
      await loop;
    },
  };
}
