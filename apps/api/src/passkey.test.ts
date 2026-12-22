import { afterEach, describe, expect, it } from 'vitest';
import { schema } from '@thinkmade/db';
import { createApp } from './app';
import { createTestContext, signUpVerified } from './test-helpers';

let ctx: Awaited<ReturnType<typeof createTestContext>> | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

describe('adding a passkey', () => {
  it('needs a recent sign-in: a day-old session is refused until the password is confirmed again', async () => {
    ctx = await createTestContext();
    const app = createApp(ctx);
    const email = 'passkey-fresh@example.com';
    // Only the session token, not the 5-minute cached copy, so the server reads the session row as production does after 5 minutes.
    const cookie = (await signUpVerified(app, ctx, { email })).split('; ').filter((c) => !c.includes('session_data')).join('; ');
    const headers = { cookie, origin: ctx.env.APP_URL };
    expect((await app.request('/api/auth/passkey/generate-register-options', { headers })).status).toBe(200);

    // Signed in on this phone two days ago, as people usually are.
    await ctx.db.update(schema.session).set({ createdAt: new Date(Date.now() - 2 * 24 * 3600_000) });
    const stale = await app.request('/api/auth/passkey/generate-register-options', { headers });
    expect(stale.status).toBe(403);
    expect(((await stale.json()) as { code: string }).code).toBe('SESSION_NOT_FRESH');

    // Confirming the password (what Settings now asks for) makes adding a passkey possible again.
    const again = await app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'correct-horse-battery' }),
    });
    expect(again.status).toBe(200);
    const fresh = again.headers.getSetCookie().map((c) => c.split(';')[0] ?? '').filter((c) => !c.includes('session_data')).join('; ');
    expect((await app.request('/api/auth/passkey/generate-register-options', { headers: { cookie: fresh, origin: ctx.env.APP_URL } })).status).toBe(200);
  });
});
