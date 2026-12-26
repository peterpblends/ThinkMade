/**
 * Standalone worker process (an always-on server, your Mac, or GitHub Actions). Requires DATABASE_URL.
 * WORKER_DRAIN=true runs queued jobs until the queue is empty, then exits (for on-demand runners).
 */
import { createDb, runMigrations } from '@thinkmade/db';
import { createEmbedServer } from './embed-server';
import { secondsUntilNextJob } from './queue';
import { cleanupExpiredUploads, createWorkerDeps, reindexPublicSeries, runNextJob, startWorker } from './index';
import { ensureVoiceSamples } from './voice-samples';
import { recoverBudgetStops, releaseVoiceWaits } from './recover';
import { harmoniseSeriesVoices, seriesWithMixedVoices } from './harmonise';

if (!process.env.DATABASE_URL) {
  console.error('[worker] DATABASE_URL is required. Locally, the API runs the worker in-process instead.');
  process.exit(1);
}
const handle = await createDb({ databaseUrl: process.env.DATABASE_URL });
if (process.env.WORKER_MIGRATE === 'true') await runMigrations(handle);
const deps = await createWorkerDeps(handle.db);
const recovered = await recoverBudgetStops(handle.db).catch((err) => (console.warn('[worker] recovery failed', String(err)), 0));
if (recovered) console.info(`[worker] ${recovered} podcast(s) stopped by the old token budget started again`);
const released = await releaseVoiceWaits(handle.db).catch((err) => (console.warn('[worker] voice wait release failed', String(err)), 0));
if (released) console.info(`[worker] ${released} podcast(s) waiting for the voice allowance released`);
/**
 * Podcasts made before every episode kept the same voices: their earlier episodes are recorded again in the
 * podcast's stand-in voices (a few each run, after the queue, so new podcasts never wait for it).
 */
async function harmoniseOlderPodcasts(): Promise<number> {
  let n = 0;
  for (const id of await seriesWithMixedVoices(deps)) {
    if (n >= Number(process.env.WORKER_HARMONISE_LIMIT ?? 12)) break;
    n += await harmoniseSeriesVoices(deps, id, { limit: Number(process.env.WORKER_HARMONISE_LIMIT ?? 12) - n }).catch((err) => (console.warn('[worker] voice harmonising failed', id, String(err)), 0));
  }
  return n;
}
if (process.env.WORKER_DRAIN === 'true') {
  let jobs = 0;
  const deadline = Date.now() + Number(process.env.WORKER_DRAIN_MINUTES ?? 300) * 60_000;
  // Jobs due within WORKER_DRAIN_WAIT_SECONDS (a retry or rate-limit pause) are waited for, as long as there is
  // still time to work on them before the deadline; later ones are left for the next run. Scheduled runs can
  // be hours apart, so leaving a paused podcast for the next one would stall it for that long.
  while (Date.now() < deadline) {
    if (await runNextJob(deps)) {
      jobs++;
      continue;
    }
    const workTime = Number(process.env.WORKER_DRAIN_WORK_SECONDS ?? 1200);
    const within = Math.min(Number(process.env.WORKER_DRAIN_WAIT_SECONDS ?? 600), (deadline - Date.now()) / 1000 - workTime);
    const wait = within > 0 ? await secondsUntilNextJob(handle.db, Math.floor(within)) : null;
    if (wait === null) break;
    await new Promise((r) => setTimeout(r, Math.max(5, wait) * 1000));
  }
  const harmonised = await harmoniseOlderPodcasts().catch((err) => (console.warn('[worker] voice harmonising failed', String(err)), 0));
  if (harmonised) console.info(`[worker] ${harmonised} episode(s) recorded again so each podcast keeps the same voices`);
  await cleanupExpiredUploads(deps).catch((err) => console.warn('[worker] cleanup failed', String(err)));
  // Samples listeners can play when picking voices: only voices without one yet, after the podcasts are done.
  const samples = await ensureVoiceSamples(deps, 10 * 60_000).catch((err) => (console.warn('[worker] voice samples failed', String(err)), 0));
  if (samples) console.info(`[worker] ${samples} voice sample(s) rendered`);
  const indexed = await reindexPublicSeries(deps).catch((err) => (console.warn('[worker] indexing failed', String(err)), 0));
  console.info(`[worker] queue drained: ${jobs} job(s) run, ${indexed} series indexed`);
  await handle.close();
  process.exit(0);
}
const worker = startWorker(deps);
console.info('[worker] started');
// Optional: serve search-query embeddings to the API (see docs/worker.md).
const embedServer =
  process.env.EMBED_SERVER_PORT && deps.embedder
    ? createEmbedServer(deps.embedder, { token: process.env.EMBED_SERVER_TOKEN ?? '', log: (m) => console.warn(`[embed] ${m}`) }).listen(Number(process.env.EMBED_SERVER_PORT), () =>
        console.info(`[embed] serving ${deps.embedder!.name} on port ${process.env.EMBED_SERVER_PORT}`),
      )
    : null;
const shutdown = async () => {
  console.info('[worker] stopping after the current job…');
  embedServer?.close();
  await worker.stop();
  await handle.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
