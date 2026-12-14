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

describe('podcast text people read', () => {
  it('is served as natural writing, even for podcasts made before the clean-up', async () => {
    ctx = await createTestContext();
    const app = createApp(ctx);
    const cookie = await signUpVerified(app, ctx, { email: 'natural@example.com' });
    const headers = { cookie, 'content-type': 'application/json', origin: ctx.env.APP_URL };
    await app.request('/api/generations', { method: 'POST', headers, body: JSON.stringify({ topic: 'Natural text', customization: { lengthMinutes: 1, episodes: 1, speakerFormat: 'single', learningMode: 'explore' } }) });
    await runNextJob(ctx.worker!);
    const [ep] = await ctx.db.select().from(schema.episode);
    // Text an older model wrote with markdown, stored as it was.
    await ctx.db.update(schema.podcastSeries).set({ title: '**Heart‑Faith** — Dating', description: '## About\n- One idea\n- *Another* idea' }).where(eq(schema.podcastSeries.id, ep!.seriesId));
    await ctx.db.update(schema.episode).set({ title: '*Seeing* the whole', description: 'Why it matters — and how', keyTakeaways: ['- **Small** wins', 'Think in systems'] }).where(eq(schema.episode.id, ep!.id));

    const series = (await (await app.request(`/api/series/${ep!.seriesId}`, { headers })).json()) as { title: string; description: string; episodes: Array<{ title: string; description: string; keyTakeaways: string[] }> };
    expect(series.title).toBe('Heart-Faith, Dating');
    expect(series.description).toBe('About\nOne idea\nAnother idea');
    expect(series.episodes[0]).toMatchObject({ title: 'Seeing the whole', description: 'Why it matters, and how', keyTakeaways: ['Small wins', 'Think in systems'] });

    const list = (await (await app.request('/api/series', { headers })).json()) as { series: Array<{ title: string }> };
    expect(list.series[0]!.title).toBe('Heart-Faith, Dating');
    const one = (await (await app.request(`/api/episodes/${ep!.id}`, { headers })).json()) as { title: string };
    expect(one.title).toBe('Seeing the whole');
  });
});
