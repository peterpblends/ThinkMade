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

async function withEpisode() {
  ctx = await createTestContext();
  const app = createApp(ctx);
  const cookie = await signUpVerified(app, ctx, { email: 'plays@example.com' });
  const headers = { cookie, 'content-type': 'application/json', origin: ctx.env.APP_URL };
  await app.request('/api/generations', { method: 'POST', headers, body: JSON.stringify({ topic: 'Plays topic', customization: ONE }) });
  await runNextJob(ctx.worker!);
  const [ep] = await ctx.db.select().from(schema.episode);
  return { app, headers, ep: ep! };
}

const play = (app: ReturnType<typeof createApp>, id: string, headers: Record<string, string>) => app.request(`/api/episodes/${id}/play`, { method: 'POST', headers, body: '{}' });

describe('episode plays', () => {
  it('counts a play once per listener per day, and shows the count on the episode', async () => {
    const { app, headers, ep } = await withEpisode();
    expect(await (await play(app, ep.id, headers)).json()).toEqual({ counted: true, playCount: 1 });
    // Listening again the same day doesn't count twice.
    expect(await (await play(app, ep.id, headers)).json()).toEqual({ counted: false, playCount: 1 });
    const detail = (await (await app.request(`/api/episodes/${ep.id}`, { headers })).json()) as { playCount: number };
    expect(detail.playCount).toBe(1);
    const series = (await (await app.request(`/api/series/${ep.seriesId}`, { headers })).json()) as { episodes: Array<{ playCount: number }> };
    expect(series.episodes[0]!.playCount).toBe(1);
  });

  it('counts the next day again', async () => {
    const { app, headers, ep } = await withEpisode();
    await play(app, ep.id, headers);
    const tomorrow = new Date(ctx!.now().getTime() + 86400_000);
    ctx!.now = () => tomorrow;
    // A fresh app picks up the moved clock.
    expect(await (await play(createApp(ctx!), ep.id, headers)).json()).toEqual({ counted: true, playCount: 2 });
  });

  it('counts signed-out listeners of a public podcast, but not of a private one', async () => {
    const { app, headers, ep } = await withEpisode();
    const anon = { 'content-type': 'application/json', origin: ctx!.env.APP_URL, 'x-forwarded-for': '203.0.113.7', 'user-agent': 'Phone' };
    expect((await play(app, ep.id, anon)).status).toBe(404);
    await ctx!.db.update(schema.podcastSeries).set({ visibility: 'public' }).where(eq(schema.podcastSeries.id, ep.seriesId));
    expect(await (await play(app, ep.id, anon)).json()).toEqual({ counted: true, playCount: 1 });
    expect(await (await play(app, ep.id, anon)).json()).toEqual({ counted: false, playCount: 1 });
    // Another listener (the owner) adds a play.
    expect(await (await play(app, ep.id, headers)).json()).toEqual({ counted: true, playCount: 2 });
    // The address itself is never stored.
    const rows = await ctx!.db.select().from(schema.episodePlay);
    expect(rows.some((r) => r.listener.includes('203.0.113.7'))).toBe(false);
  });

  it('does not count an episode that does not exist', async () => {
    const { app, headers } = await withEpisode();
    expect((await play(app, 'nope', headers)).status).toBe(404);
  });
});
