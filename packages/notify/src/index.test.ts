import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations, schema, type DbHandle } from '@thinkmade/db';
import { memoryEmailSender } from '@thinkmade/ai';
import { createListenerNotifier, isPushEndpoint, pushKeys, type ListenerNotice, type PushSend } from './index';

let handle: DbHandle;
beforeEach(async () => {
  handle = await createDb({ pgliteDir: ':memory:' });
  await runMigrations(handle);
  await handle.db.insert(schema.user).values({ id: 'u1', name: 'Ada', email: 'ada@example.com', emailVerified: true });
});
afterEach(async () => {
  await handle.close();
});
const world = { get db() { return handle.db; } };

const notice: ListenerNotice = { userId: 'u1', title: 'Your podcast is ready', body: '“Calm decisions” is ready to listen.', url: '/series/s1', tag: 'podcast-s1' };

async function subscribe(endpoint: string) {
  await handle.db.insert(schema.pushSubscription).values({ userId: 'u1', endpoint, p256dh: 'key', auth: 'secret' });
}

describe('listener notices', () => {
  it('sends to every device, forgets devices that are gone, and gives up on ones that keep failing', async () => {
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
    const a = await pushKeys(world.db);
    const b = await pushKeys(world.db);
    expect(a.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(b).toEqual(a);
  });

  it('accepts only push service addresses', () => {
    expect(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isPushEndpoint('https://web.push.apple.com/QGv1')).toBe(true);
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
    expect(isPushEndpoint('https://localhost/x')).toBe(false);
    expect(isPushEndpoint('https://fcm.googleapis.com.evil.example/x')).toBe(false);
    expect(isPushEndpoint('not a url')).toBe(false);
  });
});
