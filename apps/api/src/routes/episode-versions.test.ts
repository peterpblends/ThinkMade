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

type Ep = { id: string; status: string; audioUrl: string | null; remaking?: boolean; remakeFailed?: boolean; previousVersion?: { replacedAt: string } | null };

/** A finished one-episode podcast. */
async function finishedEpisode() {
  ctx = await createTestContext();
  const app = createApp(ctx);
  const user = await signUpVerified(app, ctx, { email: 'listener@example.com' });
  const other = await signUpVerified(app, ctx, { email: 'other@example.com' });
  const h = (c: string) => ({ cookie: c, 'content-type': 'application/json', origin: ctx!.env.APP_URL });
  await app.request('/api/generations', { method: 'POST', headers: h(user), body: JSON.stringify({ topic: 'Patience in dating', customization: { lengthMinutes: 1, episodes: 1, speakerFormat: 'single', learningMode: 'explore' } }) });
  await runNextJob(ctx.worker!);
  const [ep] = await ctx.db.select().from(schema.episode);
  expect(ep!.status).toBe('ready');
  const episode = async () => (await ctx!.db.select().from(schema.episode).where(eq(schema.episode.id, ep!.id)))[0]!;
  const card = async () => ((await (await app.request(`/api/series/${ep!.seriesId}`, { headers: { cookie: user } })).json()) as { episodes: Ep[] }).episodes[0]!;
  const post = (path: string, cookie = user) => app.request(`/api/episodes/${ep!.id}/${path}`, { method: 'POST', headers: h(cookie), body: '{}' });
  return { app, user, other, h, id: ep!.id, seriesId: ep!.seriesId, episode, card, post };
}

describe('making an episode again, and going back', () => {
  it('keeps the current version playable while the new one is made, then lets the listener switch back and forth', async () => {
    const t = await finishedEpisode();
    const first = await t.episode();
    expect(await ctx!.storage.head(first.audioKey!)).not.toBeNull();

    expect((await t.post('regenerate')).status).toBe(202);
    // Meanwhile the version they had still plays.
    const during = await t.card();
    expect(during).toMatchObject({ remaking: true, audioUrl: `/api/episodes/${t.id}/audio?v=p1` });
    expect((await t.app.request(during.audioUrl!, { headers: { cookie: t.user } })).status).toBe(200);
    // One thing at a time.
    expect((await t.post('regenerate')).status).toBe(409);

    await runNextJob(ctx!.worker!);
    const second = await t.episode();
    expect(second).toMatchObject({ status: 'ready', version: 2 });
    expect(second.audioKey).not.toBe(first.audioKey);
    // Both recordings exist: the new one, and the one kept to go back to.
    expect(await ctx!.storage.head(second.audioKey!)).not.toBeNull();
    expect(await ctx!.storage.head(first.audioKey!)).not.toBeNull();
    const after = await t.card();
    expect(after.audioUrl).toBe(`/api/episodes/${t.id}/audio?v=2`);
    expect(after.previousVersion).toBeTruthy();

    expect((await t.post('revert')).status).toBe(200);
    expect(await t.episode()).toMatchObject({ status: 'ready', version: 1, audioKey: first.audioKey, transcript: first.transcript });
    expect((await t.card()).audioUrl).toBe(`/api/episodes/${t.id}/audio?v=1`);
    // And back to the newer one again.
    expect((await t.post('revert')).status).toBe(200);
    expect(await t.episode()).toMatchObject({ version: 2, audioKey: second.audioKey });

    // Made again a second time: the oldest recording is let go; the version numbers never repeat.
    expect((await t.post('regenerate')).status).toBe(202);
    await runNextJob(ctx!.worker!);
    const third = await t.episode();
    expect(third.version).toBe(3);
    expect(third.previousVersion?.audioKey).toBe(second.audioKey);
    expect(await ctx!.storage.head(first.audioKey!)).toBeNull();
  }, 180_000);

  it('goes back to the version it had when the new one is cancelled', async () => {
    const t = await finishedEpisode();
    const first = await t.episode();
    const { id: jobId } = (await (await t.post('regenerate')).json()) as { id: string };
    expect((await t.app.request(`/api/generations/${jobId}/cancel`, { method: 'POST', headers: t.h(t.user), body: '{}' })).status).toBe(200);
    expect(await t.episode()).toMatchObject({ status: 'ready', version: 1, audioKey: first.audioKey, previousVersion: null });
  }, 120_000);

  it("is only for the podcast's owner, and only when the switch is on", async () => {
    const t = await finishedEpisode();
    expect((await t.post('regenerate', t.other)).status).toBe(404);
    expect((await t.post('revert', t.other)).status).toBe(404);
    // Someone else never hears an earlier version.
    expect((await t.app.request(`/api/episodes/${t.id}/audio?v=p1`, { headers: { cookie: t.other } })).status).toBe(404);
    const [owner] = await ctx!.db.select().from(schema.user).where(eq(schema.user.email, 'listener@example.com'));
    await ctx!.settings.update({ features: { episodeRemake: false } }, { id: owner!.id });
    expect((await t.post('regenerate')).status).toBe(403);
    expect((await t.post('revert')).status).toBe(403);
  }, 120_000);

  it('has nothing to go back to before it has been made again', async () => {
    const t = await finishedEpisode();
    expect((await t.post('revert')).status).toBe(404);
    expect((await t.card()).previousVersion).toBeNull();
  }, 120_000);
});

describe('making several episodes again at once', () => {
  it('remakes the chosen episodes in one go, each keeping its own version to go back to', async () => {
    ctx = await createTestContext();
    const app = createApp(ctx);
    const user = await signUpVerified(app, ctx, { email: 'many@example.com' });
    const other = await signUpVerified(app, ctx, { email: 'someone@example.com' });
    const h = (c: string) => ({ cookie: c, 'content-type': 'application/json', origin: ctx!.env.APP_URL });
    await app.request('/api/generations', { method: 'POST', headers: h(user), body: JSON.stringify({ topic: 'Patience in dating', customization: { lengthMinutes: 1, episodes: 3, speakerFormat: 'single', learningMode: 'explore' } }) });
    await runNextJob(ctx.worker!);
    const eps = await ctx.db.select().from(schema.episode).orderBy(schema.episode.number);
    expect(eps.map((e) => e.status)).toEqual(['ready', 'ready', 'ready']);
    const seriesId = eps[0]!.seriesId;
    const remake = (ids: string[], cookie = user) => app.request(`/api/series/${seriesId}/regenerate`, { method: 'POST', headers: h(cookie), body: JSON.stringify({ episodeIds: ids }) });

    // Someone else's podcast, an episode from elsewhere, or nothing chosen: refused.
    expect((await remake([eps[0]!.id], other)).status).toBe(404);
    expect((await remake([eps[0]!.id, 'not-an-episode'])).status).toBe(404);
    expect((await remake([])).status).toBe(400);

    expect((await remake([eps[0]!.id, eps[2]!.id])).status).toBe(202);
    await runNextJob(ctx.worker!);
    const after = await ctx.db.select().from(schema.episode).orderBy(schema.episode.number);
    expect(after.map((e) => [e.status, e.version])).toEqual([['ready', 2], ['ready', 1], ['ready', 2]]);
    expect(after[0]!.previousVersion?.audioKey).toBe(eps[0]!.audioKey);
    expect(after[1]!.previousVersion).toBeNull();
    // Each goes back on its own.
    expect((await app.request(`/api/episodes/${eps[2]!.id}/revert`, { method: 'POST', headers: h(user), body: '{}' })).status).toBe(200);
    const [third] = await ctx.db.select().from(schema.episode).where(eq(schema.episode.id, eps[2]!.id));
    expect(third).toMatchObject({ version: 1, audioKey: eps[2]!.audioKey });
  }, 240_000);

  it('is refused when the switch is off', async () => {
    const t = await finishedEpisode();
    const [owner] = await ctx!.db.select().from(schema.user).where(eq(schema.user.email, 'listener@example.com'));
    await ctx!.settings.update({ features: { episodeRemake: false } }, { id: owner!.id });
    expect((await t.app.request(`/api/series/${t.seriesId}/regenerate`, { method: 'POST', headers: t.h(t.user), body: JSON.stringify({ episodeIds: [t.id] }) })).status).toBe(403);
  }, 120_000);
});
