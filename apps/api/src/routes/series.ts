import { Readable } from 'node:stream';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { schema, type Db } from '@thinkmade/db';
import type { AppContext } from '../create-context';
import { z } from 'zod';
import { FollowUpError, startFollowUp, type FollowUp } from '../generation/follow-up';
import { adminAccess, requireSession, requireVerified, type AppVariables } from '../middleware/session';
import { inLanguage, languageView, LanguageSwitchError, switchLanguage } from '../generation/translation';
import { dailyLimitMessage } from './generation';
import { RegenerateError, regenerateSeries } from '../generation/regenerate';
import { revertEpisode, RevertError } from '../generation/episode-versions';
import { requireTerms } from '../terms';
import { feedbackRequired, feedbackRequiredBody } from '../feedback';
import { listenerKey, recordPlay } from '../plays';
import { clientIp } from '../middleware/rate-limit';
import { coverLook, coverSvg } from '@thinkmade/brand/cover';
import { artworkOf, MAX_ARTWORK_REGENERATIONS } from '@thinkmade/shared';

/** Owner, or anyone when the series is public. Returns null otherwise so callers answer 404. */
export async function readableSeries(db: Db, seriesId: string, userId: string | null) {
  const [s] = await db
    .select()
    .from(schema.podcastSeries)
    .where(
      and(
        eq(schema.podcastSeries.id, seriesId),
        userId ? or(eq(schema.podcastSeries.userId, userId), eq(schema.podcastSeries.visibility, 'public')) : eq(schema.podcastSeries.visibility, 'public'),
      ),
    );
  return s ?? null;
}

/**
 * A series this person may see, or, for an administrator, any series (to listen to and moderate everyone's
 * podcasts). Their normal access is checked first, so most requests need no extra lookup.
 */
export async function viewableSeries(ctx: AppContext, seriesId: string, userId: string | null) {
  const s = await readableSeries(ctx.db, seriesId, userId);
  if (s || !userId) return s;
  if ((await adminAccess(ctx.db, ctx.env, userId)) !== 'ok') return null;
  const [any] = await ctx.db.select().from(schema.podcastSeries).where(eq(schema.podcastSeries.id, seriesId));
  return any ?? null;
}

export async function episodeDetails(db: Db, episodeIds: string[]) {
  if (!episodeIds.length) return new Map<string, { models: Array<{ slug: string; name: string; summary: string; role: string }>; sources: Array<{ title: string; url: string | null; verifiedVia: string | null; kind: string }> }>();
  const models = await db
    .select({ episodeId: schema.episodeMentalModel.episodeId, role: schema.episodeMentalModel.role, slug: schema.mentalModel.slug, name: schema.mentalModel.name, summary: schema.mentalModel.summary })
    .from(schema.episodeMentalModel)
    .innerJoin(schema.mentalModel, eq(schema.mentalModel.id, schema.episodeMentalModel.mentalModelId))
    .where(inArray(schema.episodeMentalModel.episodeId, episodeIds));
  const sources = await db
    .select({ episodeId: schema.episodeSource.episodeId, title: schema.source.title, url: schema.source.url, verifiedVia: schema.source.verifiedVia, kind: schema.source.kind })
    .from(schema.episodeSource)
    .innerJoin(schema.source, eq(schema.source.id, schema.episodeSource.sourceId))
    .where(inArray(schema.episodeSource.episodeId, episodeIds));
  const out = new Map<string, { models: typeof models; sources: typeof sources }>();
  for (const id of episodeIds) out.set(id, { models: models.filter((m) => m.episodeId === id), sources: sources.filter((s) => s.episodeId === id) });
  return out as never;
}

/** An episode being made again: its earlier version plays meanwhile. */
const IN_PROGRESS = new Set(['pending', 'scripting', 'validating', 'synthesizing']);

export function serialiseEpisode(
  e: typeof schema.episode.$inferSelect,
  details: { models: Array<{ slug: string; name: string; summary: string; role: string }>; sources: Array<{ title: string; url: string | null; verifiedVia: string | null; kind: string }> } | undefined,
  opts: { transcript?: boolean; owner?: boolean } = {},
) {
  const primary = details?.models.find((m) => m.role === 'primary') ?? null;
  const current = e.status === 'ready' && !!e.audioKey;
  // While a new version is made (or if it didn't make it), the version before stays playable.
  const fallback = !current && !!e.previousVersion;
  const prev = e.previousVersion;
  return {
    id: e.id,
    seriesId: e.seriesId,
    number: e.number,
    title: e.title,
    description: e.description,
    status: e.status,
    learningObjective: e.learningObjective,
    speakerFormat: e.speakerFormat,
    hosts: ((fallback ? prev!.hosts : e.hosts) ?? []).map((h) => ({ name: h.name })),
    plannedMinutes: e.plannedMinutes,
    durationSeconds: fallback ? prev!.durationSeconds : e.durationSeconds,
    playCount: e.playCount,
    outcomes: e.outcomes,
    keyTakeaways: e.keyTakeaways,
    examples: e.examples,
    primaryModel: primary && { slug: primary.slug, name: primary.name, summary: primary.summary },
    supportingModels: (details?.models ?? []).filter((m) => m.role !== 'primary').map((m) => ({ slug: m.slug, name: m.name })),
    sources: (details?.sources ?? []).map((s) => ({ title: s.title, url: s.url, kind: s.kind, verifiedVia: s.verifiedVia })),
    // The version is part of the address, so a browser never plays a cached copy of another version.
    audioUrl: current ? `/api/episodes/${e.id}/audio?v=${e.version}` : fallback ? `/api/episodes/${e.id}/audio?v=p${prev!.version}` : null,
    /** A new version is being made; the earlier one plays meanwhile. */
    remaking: fallback && IN_PROGRESS.has(e.status),
    /** The new version didn't make it; the earlier one is still the one heard. */
    remakeFailed: fallback && !IN_PROGRESS.has(e.status),
    // The version the owner can go back to (not while a new one is still being made).
    ...(opts.owner ? { previousVersion: prev && !IN_PROGRESS.has(e.status) ? { replacedAt: prev.replacedAt, durationSeconds: prev.durationSeconds } : null } : {}),
    ...(opts.transcript ? { transcript: fallback ? prev!.transcript : e.transcript } : {}),
  };
}

function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const m = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return 'invalid';
  let start = m[1] ? Number(m[1]) : NaN;
  let end = m[2] ? Number(m[2]) : size - 1;
  if (Number.isNaN(start)) {
    start = Math.max(0, size - end);
    end = size - 1;
  }
  if (start > end || start >= size) return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}

export function seriesRoutes(ctx: AppContext) {
  const r = new Hono<{ Variables: AppVariables }>();

  r.get('/series', requireSession(), async (c) => {
    const userId = c.var.session!.user.id;
    const rows = await ctx.db
      .select({
        id: schema.podcastSeries.id,
        // In the language the owner chose to show it in.
        title: sql<string>`coalesce((select t.title from series_translation t where t.series_id = "podcast_series"."id" and t.language = "podcast_series"."language"), "podcast_series"."title")`,
        description: sql<string>`coalesce((select t.description from series_translation t where t.series_id = "podcast_series"."id" and t.language = "podcast_series"."language"), "podcast_series"."description")`,
        status: schema.podcastSeries.status,
        visibility: schema.podcastSeries.visibility,
        createdAt: schema.podcastSeries.createdAt,
        // The artwork version in use, so the app asks for the right cover.
        art: sql<number>`coalesce(("podcast_series"."artwork"->>'selected')::int, 0)`,
        // Episodes a reviewer rejected are never shown to the listener.
        episodeCount: sql<number>`(select count(*)::int from episode e where e.series_id = "podcast_series"."id" and e.status <> 'rejected')`,
        readyCount: sql<number>`(select count(*)::int from episode e where e.series_id = "podcast_series"."id" and e.status = 'ready')`,
        totalSeconds: sql<number>`(select coalesce(sum(e.duration_seconds), 0)::float from episode e where e.series_id = "podcast_series"."id" and e.status = 'ready')`,
      })
      .from(schema.podcastSeries)
      .where(
        and(
          eq(schema.podcastSeries.userId, userId),
          // A series whose every episode was rejected has nothing to show.
          // Parenthesised so the OR never escapes the owner condition above.
          sql`(not exists (select 1 from episode e where e.series_id = "podcast_series"."id" and e.status = 'rejected')
              or exists (select 1 from episode e where e.series_id = "podcast_series"."id" and e.status <> 'rejected'))`,
        ),
      )
      .orderBy(desc(schema.podcastSeries.createdAt));
    return c.json({ series: rows });
  });

  // Show artwork: a square cover with the show's title. The app adds ?v=<title hash>&a=<artwork version>, so a
  // renamed show or new artwork refreshes; ?art=<n> draws one of the owner's artwork versions to choose from.
  r.get('/series/:id/cover.svg', async (c) => {
    const { features } = (await ctx.settings.getActive()).settings;
    if (!features.showArtwork) return c.json({ error: 'not_found' }, 404);
    const s = await viewableSeries(ctx, c.req.param('id'), c.var.session?.user.id ?? null);
    if (!s) return c.json({ error: 'not_found' }, 404);
    const { seeds, selected } = artworkOf(s);
    const asked = c.req.query('art');
    const n = asked !== undefined && /^\d+$/.test(asked) && Number(asked) < seeds.length ? Number(asked) : selected;
    // The title in the language the series is shown in (the seed keeps its art the same in every language).
    const { title } = await languageView(ctx, s, []);
    // A versioned address never changes; an unversioned one may (new artwork), so it is kept only briefly.
    const versioned = c.req.query('a') !== undefined || asked !== undefined;
    return c.body(coverSvg({ title, seed: seeds[n]! }), 200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': `${s.visibility === 'public' ? 'public' : 'private'}, max-age=${versioned ? 86400 : 300}`,
    });
  });

  /** The artwork versions as the app shows them. */
  const artworkView = (s: { id: string; artwork?: { seeds: string[]; selected: number } | null }, isOwner: boolean) => {
    const { seeds, selected } = artworkOf(s);
    return { selected, count: seeds.length, ...(isOwner ? { regenerationsLeft: Math.max(0, MAX_ARTWORK_REGENERATIONS + 1 - seeds.length) } : {}) };
  };

  // The owner makes new artwork for the show (a few times), which is then used.
  r.post('/series/:id/artwork', requireVerified(), async (c) => {
    const { features } = (await ctx.settings.getActive()).settings;
    if (!features.showArtwork) return c.json({ error: 'feature_off', message: 'Show artwork is turned off right now.' }, 403);
    const [s] = await ctx.db.select().from(schema.podcastSeries).where(and(eq(schema.podcastSeries.id, c.req.param('id')), eq(schema.podcastSeries.userId, c.var.session!.user.id)));
    if (!s) return c.json({ error: 'not_found' }, 404);
    const { seeds } = artworkOf(s);
    if (seeds.length > MAX_ARTWORK_REGENERATIONS) {
      return c.json({ error: 'limit_reached', message: `You've made new artwork ${MAX_ARTWORK_REGENERATIONS} times for this show. You can still switch between the versions you have.` }, 409);
    }
    // New art should look new: a different style and palette from every version so far, where one can be found.
    const looks = seeds.map(coverLook);
    let seed = crypto.randomUUID();
    for (let i = 0; i < 50; i++) {
      const look = coverLook(seed);
      if (!looks.some((l) => l.style === look.style || l.palette === look.palette)) break;
      seed = crypto.randomUUID();
    }
    const artwork = { seeds: [...seeds, seed], selected: seeds.length };
    await ctx.db.update(schema.podcastSeries).set({ artwork }).where(eq(schema.podcastSeries.id, s.id));
    return c.json(artworkView({ id: s.id, artwork }, true), 201);
  });

  // The owner picks which artwork version the show uses.
  r.put('/series/:id/artwork', requireVerified(), async (c) => {
    const body = z.strictObject({ selected: z.number().int().min(0) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);
    const [s] = await ctx.db.select().from(schema.podcastSeries).where(and(eq(schema.podcastSeries.id, c.req.param('id')), eq(schema.podcastSeries.userId, c.var.session!.user.id)));
    if (!s) return c.json({ error: 'not_found' }, 404);
    const { seeds } = artworkOf(s);
    if (body.data.selected >= seeds.length) return c.json({ error: 'invalid_request' }, 400);
    const artwork = { seeds, selected: body.data.selected };
    await ctx.db.update(schema.podcastSeries).set({ artwork }).where(eq(schema.podcastSeries.id, s.id));
    return c.json(artworkView({ id: s.id, artwork }, true));
  });

  r.get('/series/:id', async (c) => {
    const s = await viewableSeries(ctx, c.req.param('id'), c.var.session?.user.id ?? null);
    if (!s) return c.json({ error: 'not_found' }, 404);
    const isOwner = s.userId === c.var.session?.user.id;
    // Other people only see finished episodes of a public series.
    // Rejected episodes are hidden from everyone.
    const eps = (await ctx.db.select().from(schema.episode).where(eq(schema.episode.seriesId, s.id)).orderBy(schema.episode.number)).filter((e) => (isOwner ? e.status !== 'rejected' : e.status === 'ready'));
    const details = await episodeDetails(ctx.db, eps.map((e) => e.id));
    const owner = isOwner
      ? {
          // Episodes a reviewer removed: only their place in the series is shown, so the owner can replace them.
          removedEpisodes: (await ctx.db.select({ id: schema.episode.id, number: schema.episode.number }).from(schema.episode).where(and(eq(schema.episode.seriesId, s.id), eq(schema.episode.status, 'rejected')))).sort((a, b) => a.number - b.number),
          activeGenerationId:
            (
              await ctx.db
                .select({ id: schema.generationJob.id })
                .from(schema.generationJob)
                // Voicing another language runs in the background and doesn't hold the series up.
                .where(and(eq(schema.generationJob.seriesId, s.id), inArray(schema.generationJob.status, ['queued', 'running']), sql`not (${schema.generationJob.options} ? 'translate')`))
                .limit(1)
            )[0]?.id ?? null,
          maxEpisodes: (await ctx.settings.getActive()).settings.podcast.maxEpisodesPerSeries,
        }
      : {};
    const view = await languageView(ctx, s, eps.map((e) => e.id));
    return c.json({
      ...owner,
      id: s.id,
      title: view.title,
      description: view.description,
      status: s.status,
      visibility: s.visibility,
      publicSlug: s.publicSlug,
      isOwner: s.userId === c.var.session?.user.id,
      createdAt: s.createdAt,
      language: view.language,
      originalLanguage: view.originalLanguage,
      languages: view.languages,
      artwork: artworkView(s, isOwner),
      episodes: eps.map((e) => inLanguage(serialiseEpisode(e, details.get(e.id), { owner: isOwner }), view.episodes.get(e.id), view.originalLanguage)),
    });
  });

  // The owner switches the language the series is shown and played in.
  r.put('/series/:id/language', requireVerified(), async (c) => {
    const body = z.strictObject({ language: z.string().min(2).max(10) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);
    const [s] = await ctx.db.select().from(schema.podcastSeries).where(and(eq(schema.podcastSeries.id, c.req.param('id')), eq(schema.podcastSeries.userId, c.var.session!.user.id)));
    if (!s) return c.json({ error: 'not_found' }, 404);
    try {
      const { voicing } = await switchLanguage(ctx, s, body.data.language);
      return c.json({ language: body.data.language, voicing });
    } catch (err) {
      if (err instanceof LanguageSwitchError) return c.json({ error: err.code, message: err.message }, err.status);
      throw err;
    }
  });

  const followUp = async (c: { var: AppVariables; json: (b: unknown, s?: number) => Response }, seriesId: string, req: FollowUp) => {
    try {
      return c.json({ id: await startFollowUp(ctx, seriesId, c.var.session!.user.id, req), status: 'queued' }, 202);
    } catch (err) {
      if (err instanceof FollowUpError) return c.json({ error: err.code, message: err.message }, err.status);
      throw err;
    }
  };

  // More episodes at the end of an existing series.
  r.post('/series/:id/episodes', requireVerified(), async (c) => {
    const body = z.strictObject({ count: z.number().int().min(1).max(20) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_request', message: 'Choose how many episodes to add.' }, 400);
    if (await feedbackRequired(ctx.db, c.var.session!.user)) return c.json(feedbackRequiredBody, 403);
    const { settings } = await ctx.settings.getActive();
    const limited = await dailyLimitMessage(ctx, c.var.session!.user, settings.limits.perUserDailyJobs);
    if (limited) return c.json({ error: 'daily_limit', message: limited }, 429);
    return followUp(c, c.req.param('id'), { kind: 'extend', count: body.data.count });
  });

  // A new episode in place of one a reviewer rejected.
  r.post('/series/:id/episodes/:episodeId/replace', requireVerified(), (c) => followUp(c, c.req.param('id'), { kind: 'replace', episodeId: c.req.param('episodeId') }));

  /** The owner's own episode, when making episodes again is switched on. */
  const ownEpisode = async (c: { var: AppVariables; req: { param: (k: 'id') => string } }) => {
    if (!(await ctx.settings.getActive()).settings.features.episodeRemake) return { error: { error: 'feature_off', message: 'Making an episode again is switched off.' }, status: 403 as const };
    const [e] = await ctx.db.select().from(schema.episode).where(eq(schema.episode.id, c.req.param('id')));
    const [s] = e ? await ctx.db.select().from(schema.podcastSeries).where(and(eq(schema.podcastSeries.id, e.seriesId), eq(schema.podcastSeries.userId, c.var.session!.user.id))) : [];
    if (!e || !s || e.status === 'rejected') return { error: { error: 'not_found', message: 'This episode was not found.' }, status: 404 as const };
    const busy = await ctx.db
      .select({ id: schema.generationJob.id })
      .from(schema.generationJob)
      .where(and(eq(schema.generationJob.seriesId, s.id), inArray(schema.generationJob.status, ['queued', 'running']), sql`not (${schema.generationJob.options} ? 'translate')`))
      .limit(1);
    if (busy.length) return { error: { error: 'busy', message: 'This podcast is still being worked on. Please wait until it has finished.' }, status: 409 as const };
    return { e, s };
  };

  // The owner makes several episodes of a podcast again in one go; each keeps its current version to go back to.
  r.post('/series/:id/regenerate', requireVerified(), requireTerms(ctx.db), async (c) => {
    if (!(await ctx.settings.getActive()).settings.features.episodeRemake) return c.json({ error: 'feature_off', message: 'Making an episode again is switched off.' }, 403);
    const body = z.strictObject({ episodeIds: z.array(z.string().min(1)).min(1).max(50) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'invalid_request', message: 'Choose at least one episode.' }, 400);
    const [s] = await ctx.db.select().from(schema.podcastSeries).where(and(eq(schema.podcastSeries.id, c.req.param('id')), eq(schema.podcastSeries.userId, c.var.session!.user.id)));
    if (!s) return c.json({ error: 'not_found', message: 'This podcast was not found.' }, 404);
    const ids = [...new Set(body.data.episodeIds)];
    const eps = await ctx.db.select().from(schema.episode).where(and(eq(schema.episode.seriesId, s.id), inArray(schema.episode.id, ids)));
    if (eps.length !== ids.length || eps.some((e) => e.status === 'rejected')) return c.json({ error: 'not_found', message: 'One of these episodes was not found.' }, 404);
    if (eps.some((e) => !['ready', 'failed', 'needs_review'].includes(e.status))) return c.json({ error: 'busy', message: 'One of these episodes is still being made.' }, 409);
    const busy = await ctx.db
      .select({ id: schema.generationJob.id })
      .from(schema.generationJob)
      .where(and(eq(schema.generationJob.seriesId, s.id), inArray(schema.generationJob.status, ['queued', 'running']), sql`not (${schema.generationJob.options} ? 'translate')`))
      .limit(1);
    if (busy.length) return c.json({ error: 'busy', message: 'This podcast is still being worked on. Please wait until it has finished.' }, 409);
    const { settings } = await ctx.settings.getActive();
    const limited = await dailyLimitMessage(ctx, c.var.session!.user, settings.limits.perUserDailyJobs);
    if (limited) return c.json({ error: 'daily_limit', message: limited }, 429);
    try {
      const id = await regenerateSeries(ctx, s.id, ids, { requirePlan: true });
      return c.json({ id, status: 'queued' }, 202);
    } catch (err) {
      if (err instanceof RegenerateError) return c.json({ error: err.code, message: err.message }, err.status);
      throw err;
    }
  });

  // The owner makes one episode again: a fresh script and recording. The current version is kept to go back to.
  r.post('/episodes/:id/regenerate', requireVerified(), requireTerms(ctx.db), async (c) => {
    const own = await ownEpisode(c);
    if ('error' in own) return c.json(own.error, own.status);
    if (!['ready', 'failed', 'needs_review'].includes(own.e.status)) return c.json({ error: 'busy', message: 'This episode is still being made.' }, 409);
    const { settings } = await ctx.settings.getActive();
    const limited = await dailyLimitMessage(ctx, c.var.session!.user, settings.limits.perUserDailyJobs);
    if (limited) return c.json({ error: 'daily_limit', message: limited }, 429);
    try {
      const id = await regenerateSeries(ctx, own.s.id, [own.e.id], { requirePlan: true });
      return c.json({ id, status: 'queued' }, 202);
    } catch (err) {
      if (err instanceof RegenerateError) return c.json({ error: err.code, message: err.message }, err.status);
      throw err;
    }
  });

  // The owner goes back to the episode's previous version (and can switch back again the same way).
  r.post('/episodes/:id/revert', requireVerified(), async (c) => {
    const own = await ownEpisode(c);
    if ('error' in own) return c.json(own.error, own.status);
    try {
      await revertEpisode(ctx, own.e);
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof RevertError) return c.json({ error: err.code, message: err.message }, err.status);
      throw err;
    }
  });

  r.get('/episodes/:id', async (c) => {
    const [e] = await ctx.db.select().from(schema.episode).where(eq(schema.episode.id, c.req.param('id')));
    if (!e) return c.json({ error: 'not_found' }, 404);
    const s = await viewableSeries(ctx, e.seriesId, c.var.session?.user.id ?? null);
    if (!s) return c.json({ error: 'not_found' }, 404);
    const details = await episodeDetails(ctx.db, [e.id]);
    const view = await languageView(ctx, s, [e.id]);
    const t = view.episodes.get(e.id);
    const ep = inLanguage(serialiseEpisode(e, details.get(e.id), { transcript: true, owner: s.userId === c.var.session?.user.id }), t, view.originalLanguage);
    // The transcript in the shown language once that version is voiced.
    return c.json({ ...ep, ...(t?.status === 'ready' && t.transcript ? { transcript: t.transcript } : {}), seriesTitle: view.title, isOwner: s.userId === c.var.session?.user.id });
  });

  // A play: the player calls this once someone has listened for 30 seconds. Counted once per listener per day.
  r.post('/episodes/:id/play', async (c) => {
    const [e] = await ctx.db.select({ id: schema.episode.id, seriesId: schema.episode.seriesId, status: schema.episode.status, previousVersion: schema.episode.previousVersion }).from(schema.episode).where(eq(schema.episode.id, c.req.param('id')));
    if (!e || (e.status !== 'ready' && !e.previousVersion)) return c.json({ error: 'not_found' }, 404);
    const userId = c.var.session?.user.id ?? null;
    if (!(await viewableSeries(ctx, e.seriesId, userId))) return c.json({ error: 'not_found' }, 404);
    const result = await recordPlay(ctx.db, e.id, listenerKey(userId, clientIp(c), c.req.header('user-agent') ?? ''), ctx.now());
    return c.json(result);
  });

  r.get('/episodes/:id/audio', async (c) => {
    const [e] = await ctx.db.select().from(schema.episode).where(eq(schema.episode.id, c.req.param('id')));
    if (!e) return c.json({ error: 'not_found' }, 404);
    // ?v=p<n>: the earlier version, which plays while a new one is made (or if the new one didn't make it).
    const wantsPrevious = c.req.query('v')?.startsWith('p') ?? false;
    const ready = e.status === 'ready' && !!e.audioKey;
    const key = wantsPrevious ? (e.previousVersion?.audioKey ?? null) : ready ? e.audioKey : null;
    if (!key) return c.json({ error: 'not_found' }, 404);
    const s = await viewableSeries(ctx, e.seriesId, c.var.session?.user.id ?? null);
    if (!s) return c.json({ error: 'not_found' }, 404);
    // Only the owner hears an earlier version.
    if (wantsPrevious && s.userId !== c.var.session?.user.id) return c.json({ error: 'not_found' }, 404);
    // ?lang=es: the episode voiced in another language, once it is ready.
    let audioKey = key;
    const lang = c.req.query('lang');
    if (lang && lang !== s.originalLanguage) {
      const [t] = await ctx.db.select().from(schema.episodeTranslation).where(and(eq(schema.episodeTranslation.episodeId, e.id), eq(schema.episodeTranslation.language, lang)));
      if (!t?.audioKey || t.status !== 'ready') return c.json({ error: 'not_found' }, 404);
      audioKey = t.audioKey;
    }
    const cache = s.visibility === 'public' ? 'public, max-age=86400' : 'private, max-age=3600';
    if (ctx.storage.presignGet) {
      c.header('Cache-Control', 'private, no-store');
      return c.redirect(await ctx.storage.presignGet(audioKey, 3600), 302);
    }
    const head = await ctx.storage.head(audioKey);
    if (!head) return c.json({ error: 'not_found' }, 404);
    const range = parseRange(c.req.header('range'), head.size);
    if (range === 'invalid') {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${head.size}` } });
    }
    const obj = await ctx.storage.get(audioKey, range ?? undefined);
    const headers: Record<string, string> = {
      'Content-Type': 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(obj.size),
      'Cache-Control': cache,
    };
    if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${head.size}`;
    return new Response(Readable.toWeb(obj.stream) as ReadableStream, { status: range ? 206 : 200, headers });
  });

  return r;
}
