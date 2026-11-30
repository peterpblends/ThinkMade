import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@thinkmade/db';
import { runNextJob } from '@thinkmade/worker';
import { createApp } from '../app';
import { createTestContext, signUpVerified } from '../test-helpers';

let ctx: Awaited<ReturnType<typeof createTestContext>> | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

const ONE = { lengthMinutes: 1, episodes: 1, speakerFormat: 'single', learningMode: 'explore' };

async function setup() {
  ctx = await createTestContext();
  const app = createApp(ctx);
  const admin = await signUpVerified(app, ctx, { email: 'root@example.com', role: 'admin', twoFactorEnabled: true });
  const user = await signUpVerified(app, ctx, { email: 'listener@example.com' });
  const [root] = await ctx.db.select().from(schema.user).where(eq(schema.user.email, 'root@example.com'));
  await ctx.settings.update({ limits: { perUserDailyJobs: 100 } }, { id: root!.id });
  const h = (c: string) => ({ cookie: c, 'content-type': 'application/json', origin: ctx!.env.APP_URL });
  const create = (cookie: string, customization: Record<string, unknown> = ONE) => app.request('/api/generations', { method: 'POST', headers: h(cookie), body: JSON.stringify({ topic: 'Patience in dating', customization }) });
  const addEpisodes = (cookie: string, seriesId: string, count: number) => app.request(`/api/series/${seriesId}/episodes`, { method: 'POST', headers: h(cookie), body: JSON.stringify({ count }) });
  const status = async (cookie: string) => (await (await app.request('/api/me/feedback', { headers: { cookie } })).json()) as { required: boolean; given: boolean };
  const give = (cookie: string, body: unknown) => app.request('/api/me/feedback', { method: 'POST', headers: h(cookie), body: JSON.stringify(body) });
  return { app, admin, user, h, create, addEpisodes, status, give };
}

async function seriesOf(email: string) {
  const [u] = await ctx!.db.select().from(schema.user).where(eq(schema.user.email, email));
  return (await ctx!.db.select().from(schema.podcastSeries).where(eq(schema.podcastSeries.userId, u!.id)))[0]!;
}

describe('feedback after the first podcast', () => {
  it('is needed before another podcast or more episodes, and then never again', async () => {
    const t = await setup();
    // The first podcast needs none.
    expect(await t.status(t.user)).toEqual({ required: false, given: false });
    expect((await t.create(t.user)).status).toBe(202);
    await runNextJob(ctx!.worker!);
    expect(await t.status(t.user)).toEqual({ required: true, given: false });

    const s = await seriesOf('listener@example.com');
    const blocked = await t.create(t.user);
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ error: 'feedback_required' });
    expect((await t.addEpisodes(t.user, s.id, 1)).status).toBe(403);

    // A rating and a few words are needed.
    expect((await t.give(t.user, { rating: 5 })).status).toBe(400);
    expect((await t.give(t.user, { rating: 6, comment: 'Really enjoying the stories.' })).status).toBe(400);
    expect((await t.give(t.user, { rating: 4, comment: 'ok' })).status).toBe(400);
    expect((await t.give(t.user, { rating: 4, comment: 'Love the stories; the voices could sound warmer.' })).status).toBe(201);
    expect(await t.status(t.user)).toEqual({ required: false, given: true });

    expect((await t.addEpisodes(t.user, s.id, 1)).status).toBe(202);
    await runNextJob(ctx!.worker!);
    expect((await t.create(t.user)).status).toBe(202);
  }, 240_000);

  it('is never asked of administrators', async () => {
    const t = await setup();
    expect((await t.create(t.admin)).status).toBe(202);
    await runNextJob(ctx!.worker!);
    expect((await t.status(t.admin)).required).toBe(false);
    expect((await t.create(t.admin)).status).toBe(202);
  }, 240_000);

  it('can be read by administrators only', async () => {
    const t = await setup();
    await t.give(t.user, { rating: 3, comment: 'Good start, but the coach is slow.' });
    await t.give(t.user, { rating: 5, comment: 'The new voices sound great now.' });
    expect((await t.app.request('/api/admin/feedback', { headers: { cookie: t.user } })).status).toBe(403);
    const res = (await (await t.app.request('/api/admin/feedback', { headers: { cookie: t.admin } })).json()) as { count: number; average: number; feedback: Array<{ rating: number; email: string }> };
    expect(res.count).toBe(2);
    expect(res.average).toBe(4);
    expect(res.feedback[0]!.email).toBe('listener@example.com');
  }, 120_000);
});

describe('no limit on episodes for an existing podcast', () => {
  it('lets a podcast grow past the per-series maximum', async () => {
    const t = await setup();
    const [root] = await ctx!.db.select().from(schema.user).where(eq(schema.user.email, 'root@example.com'));
    await ctx!.settings.update({ podcast: { maxEpisodesPerSeries: 2, defaultEpisodes: 1 } }, { id: root!.id });
    expect((await t.create(t.user, { ...ONE, episodes: 2 })).status).toBe(202);
    await runNextJob(ctx!.worker!);
    await t.give(t.user, { rating: 4, comment: 'Enjoying it; want more episodes.' });
    const s = await seriesOf('listener@example.com');
    expect((await t.addEpisodes(t.user, s.id, 3)).status).toBe(202);
    await runNextJob(ctx!.worker!);
    const eps = await ctx!.db.select().from(schema.episode).where(eq(schema.episode.seriesId, s.id));
    expect(eps.filter((e) => e.status === 'ready')).toHaveLength(5);
  }, 300_000);

  it('lets an administrator start a podcast with more episodes than the maximum', async () => {
    const t = await setup();
    const [root] = await ctx!.db.select().from(schema.user).where(eq(schema.user.email, 'root@example.com'));
    await ctx!.settings.update({ podcast: { maxEpisodesPerSeries: 2, defaultEpisodes: 1 } }, { id: root!.id });
    expect((await t.create(t.user, { ...ONE, episodes: 3 })).status).toBe(400);
    expect((await t.create(t.admin, { ...ONE, episodes: 3 })).status).toBe(202);
  }, 120_000);
});

describe('several learning modes', () => {
  it('takes one, two or all three modes for a podcast, and an older single mode too', async () => {
    const t = await setup();
    const res = await t.create(t.user, { ...ONE, learningMode: undefined, learningModes: ['reinforce', 'explore'] });
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    const [job] = await ctx!.db.select().from(schema.generationJob).where(eq(schema.generationJob.id, id));
    expect(job!.options).toMatchObject({ learningMode: 'explore', learningModes: ['explore', 'reinforce'] });
    const [req] = await ctx!.db.select().from(schema.learningRequest).where(eq(schema.learningRequest.id, job!.learningRequestId));
    expect(req!.learningMode).toBe('explore,reinforce');
    // A request from an older app with one mode still works.
    const old = await t.create(t.admin, { ...ONE, learningMode: 'deepen' });
    const [oldJob] = await ctx!.db.select().from(schema.generationJob).where(eq(schema.generationJob.id, ((await old.json()) as { id: string }).id));
    expect(oldJob!.options).toMatchObject({ learningMode: 'deepen', learningModes: ['deepen'] });
    // Nothing chosen, or an unknown mode, is refused.
    expect((await t.create(t.admin, { ...ONE, learningModes: [] })).status).toBe(400);
    expect((await t.create(t.admin, { ...ONE, learningModes: ['wander'] })).status).toBe(400);
  }, 120_000);
});
