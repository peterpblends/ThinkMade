import { afterEach, describe, expect, it } from 'vitest';
import { schema } from '@thinkmade/db';
import { createApp } from '../app';
import { createTestContext, signUpVerified } from '../test-helpers';

let ctx: Awaited<ReturnType<typeof createTestContext>> | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

const device = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } };

describe('ready notifications', () => {
  it('signs a device up, keeps the email choice, and lets the listener turn both off', async () => {
    ctx = await createTestContext();
    const app = createApp(ctx);
    const cookie = await signUpVerified(app, ctx, { email: 'notify@example.com' });
    const headers = { cookie, 'content-type': 'application/json', origin: ctx.env.APP_URL };

    const first = (await (await app.request('/api/notifications', { headers })).json()) as { publicKey: string; emailWhenReady: boolean; devices: number };
    expect(first).toMatchObject({ emailWhenReady: false, devices: 0 });
    expect(first.publicKey.length).toBeGreaterThan(80);

    expect((await app.request('/api/notifications/devices', { method: 'POST', headers, body: JSON.stringify(device) })).status).toBe(200);
    // Signing up the same device again doesn't add a second one.
    expect((await app.request('/api/notifications/devices', { method: 'POST', headers, body: JSON.stringify(device) })).status).toBe(200);
    expect((await app.request('/api/notifications/devices', { method: 'POST', headers, body: JSON.stringify({ ...device, endpoint: 'https://web.push.apple.com/QGv1' }) })).status).toBe(200);

    expect((await app.request('/api/notifications', { method: 'PATCH', headers, body: JSON.stringify({ emailWhenReady: true }) })).status).toBe(200);
    const after = (await (await app.request('/api/notifications', { headers })).json()) as { emailWhenReady: boolean; devices: number };
    expect(after).toMatchObject({ emailWhenReady: true, devices: 2 });

    expect((await app.request('/api/notifications/devices', { method: 'DELETE', headers, body: JSON.stringify({ endpoint: device.endpoint }) })).status).toBe(200);
    expect((await (await app.request('/api/notifications', { headers })).json()) as { devices: number }).toMatchObject({ devices: 1 });
  });

  it('refuses addresses that are not a push service, and needs a signed-in listener', async () => {
    ctx = await createTestContext();
    const app = createApp(ctx);
    const cookie = await signUpVerified(app, ctx, { email: 'notify2@example.com' });
    const headers = { cookie, 'content-type': 'application/json', origin: ctx.env.APP_URL };
    for (const endpoint of ['http://fcm.googleapis.com/fcm/send/x', 'https://169.254.169.254/latest', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x']) {
      expect((await app.request('/api/notifications/devices', { method: 'POST', headers, body: JSON.stringify({ ...device, endpoint }) })).status).toBe(400);
    }
    expect(await ctx.db.select().from(schema.pushSubscription)).toHaveLength(0);
    expect((await app.request('/api/notifications', { headers: { origin: ctx.env.APP_URL } })).status).toBe(401);
    // A test can only go to one of this listener's own devices.
    expect((await app.request('/api/notifications/test', { method: 'POST', headers, body: JSON.stringify({ endpoint: device.endpoint }) })).status).toBe(404);
  });
});
