import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@thinkmade/db';
import { memoryEmailSender } from '@thinkmade/ai';
import { runNextJob } from './index';
import { createListenerNotifier, pushKeys, type ListenerNotice, type PushSend } from './notify';
import { makeWorld } from './testing/fixtures';

let world: Awaited<ReturnType<typeof makeWorld>> | undefined;
afterEach(async () => {
  await world?.handle.close();
  world = undefined;
});

const notice: ListenerNotice = { userId: 'u1', title: 'Your podcast is ready', body: '“Calm decisions” is ready to listen.', url: '/series/s1', tag: 'podcast-s1' };

async function subscribe(endpoint: string) {
  await world!.db.insert(schema.pushSubscription).values({ userId: 'u1', endpoint, p256dh: 'key', auth: 'secret' });
}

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

  it('sends to every device, forgets devices that are gone, and gives up on ones that keep failing', async () => {
    world = await makeWorld();
    await subscribe('https://push.example/ok');
    await subscribe('https://push.example/gone');
    await subscribe('https://push.example/flaky');
    const payloads: string[] = [];
    const send: PushSend = async (sub, payload) => {
      if (sub.endpoint.endsWith('ok')) {
        payloads.push(payload);
        return { ok: true };
      }
      return { ok: false, gone: sub.endpoint.endsWith('gone'), error: 'nope' };
    };
    const notify = createListenerNotifier(world.db, { send });
    expect(await notify(notice)).toEqual({ devices: 1, emailed: false });
    expect(JSON.parse(payloads[0]!)).toEqual({ title: notice.title, body: notice.body, url: '/series/s1', tag: 'podcast-s1' });
    let left = await world.db.select().from(schema.pushSubscription);
    expect(left.map((s) => s.endpoint).sort()).toEqual(['https://push.example/flaky', 'https://push.example/ok']);

    for (let i = 0; i < 4; i++) await notify(notice);
    left = await world.db.select().from(schema.pushSubscription);
    expect(left.map((s) => s.endpoint)).toEqual(['https://push.example/ok']);
  });

  it('emails only listeners who asked for it', async () => {
    world = await makeWorld();
    const email = memoryEmailSender();
    const notify = createListenerNotifier(world.db, { send: vi.fn(), email, env: { APP_URL: 'https://app.example' } });
    expect((await notify(notice)).emailed).toBe(false);
    await world.db.insert(schema.notificationPreference).values({ userId: 'u1', emailWhenReady: true });
    expect((await notify(notice)).emailed).toBe(true);
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]).toMatchObject({ to: 'ada@example.com' });
    expect(email.sent[0]!.text).toContain('Listen: https://app.example/series/s1');
    const [logged] = await world.db.select().from(schema.emailDelivery);
    expect(logged).toMatchObject({ kind: 'podcast_ready', status: 'sent' });
  });

  it('keeps one push key pair for good', async () => {
    world = await makeWorld();
    const a = await pushKeys(world.db);
    const b = await pushKeys(world.db);
    expect(a.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(b).toEqual(a);
  });
});
