import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@thinkmade/db';
import { runNextJob } from './index';
import type { ListenerNotice } from '@thinkmade/notify';
import { makeWorld } from './testing/fixtures';

let world: Awaited<ReturnType<typeof makeWorld>> | undefined;
afterEach(async () => {
  await world?.handle.close();
  world = undefined;
});

describe('telling listeners their podcast is ready', () => {
  it('tells the listener when the first episode is ready, then when the whole podcast is', async () => {
    world = await makeWorld();
    const told: ListenerNotice[] = [];
    world.deps.notifyListener = async (n) => void told.push(n);
    const job = await world.enqueue('Why do projects in my team always run late?');
    await runNextJob(world.deps);
    const [j] = await world.db.select().from(schema.generationJob).where(eq(schema.generationJob.id, job.id));
    expect(j!.status).toBe('succeeded');
    expect(told.map((n) => n.title)).toEqual(['Episode 1 is ready', 'Your podcast is ready']);
    expect(told[0]!.body).toMatch(/^“Thinking It Through”: .+\. Episode 2 is on the way\.$/);
    expect(told[1]).toMatchObject({ userId: 'u1', body: 'All 2 episodes of “Thinking It Through” are ready to listen.', url: `/series/${j!.seriesId}`, tag: `podcast-${j!.seriesId}` });
  });
});
