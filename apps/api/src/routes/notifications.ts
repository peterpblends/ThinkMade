import { and, count, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { schema } from '@thinkmade/db';
import { isPushEndpoint, pushKeys, pushToDevice, type PushSend } from '@thinkmade/worker/notify';
import type { AppContext } from '../create-context';
import { requireSession, type AppVariables } from '../middleware/session';

const deviceSchema = z.object({
  endpoint: z.string().max(1000).refine(isPushEndpoint, 'Not a push service address.'),
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
});

/** A listener's ways of hearing that a podcast is ready: this device (Web Push) and email. */
export function notificationRoutes(ctx: AppContext, opts: { send?: PushSend } = {}) {
  const r = new Hono<{ Variables: AppVariables }>();

  r.get('/notifications', requireSession(), async (c) => {
    const userId = c.var.session!.user.id;
    const [pref] = await ctx.db.select().from(schema.notificationPreference).where(eq(schema.notificationPreference.userId, userId));
    const [devices] = await ctx.db.select({ n: count() }).from(schema.pushSubscription).where(eq(schema.pushSubscription.userId, userId));
    return c.json({ publicKey: (await pushKeys(ctx.db)).publicKey, emailWhenReady: pref?.emailWhenReady ?? false, devices: devices?.n ?? 0 });
  });

  r.patch('/notifications', requireSession(), async (c) => {
    const parsed = z.object({ emailWhenReady: z.boolean() }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ message: 'Invalid request.' }, 400);
    const userId = c.var.session!.user.id;
    await ctx.db
      .insert(schema.notificationPreference)
      .values({ userId, emailWhenReady: parsed.data.emailWhenReady })
      .onConflictDoUpdate({ target: schema.notificationPreference.userId, set: { emailWhenReady: parsed.data.emailWhenReady, updatedAt: new Date() } });
    return c.json({ emailWhenReady: parsed.data.emailWhenReady });
  });

  /** This device wants notifications. Signing in on a shared device moves its notifications to the new account. */
  r.post('/notifications/devices', requireSession(), async (c) => {
    const parsed = deviceSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ message: 'This device could not be set up for notifications.' }, 400);
    const userId = c.var.session!.user.id;
    const { endpoint, keys } = parsed.data;
    const [{ n } = { n: 0 }] = await ctx.db.select({ n: count() }).from(schema.pushSubscription).where(eq(schema.pushSubscription.userId, userId));
    if (n >= 20) return c.json({ message: 'Too many devices have notifications on. Turn them off on a device you no longer use.' }, 409);
    await ctx.db
      .insert(schema.pushSubscription)
      .values({ userId, endpoint, p256dh: keys.p256dh, auth: keys.auth })
      .onConflictDoUpdate({ target: schema.pushSubscription.endpoint, set: { userId, p256dh: keys.p256dh, auth: keys.auth, failures: 0 } });
    return c.json({ ok: true });
  });

  r.delete('/notifications/devices', requireSession(), async (c) => {
    const parsed = z.object({ endpoint: z.string().max(1000) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ message: 'Invalid request.' }, 400);
    await ctx.db.delete(schema.pushSubscription).where(and(eq(schema.pushSubscription.endpoint, parsed.data.endpoint), eq(schema.pushSubscription.userId, c.var.session!.user.id)));
    return c.json({ ok: true });
  });

  /** Sends a test notice to this device, so the listener can see notifications work. */
  r.post('/notifications/test', requireSession(), async (c) => {
    const parsed = z.object({ endpoint: z.string().max(1000) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ message: 'Invalid request.' }, 400);
    const [sub] = await ctx.db
      .select()
      .from(schema.pushSubscription)
      .where(and(eq(schema.pushSubscription.endpoint, parsed.data.endpoint), eq(schema.pushSubscription.userId, c.var.session!.user.id)));
    if (!sub) return c.json({ message: 'Notifications are not on for this device.' }, 404);
    const result = await pushToDevice(ctx.db, sub, { title: 'Notifications are on', body: "We'll let you know here when a podcast is ready to listen.", url: '/library', tag: 'test' }, opts.send);
    if (!result.ok) {
      if (result.gone) await ctx.db.delete(schema.pushSubscription).where(eq(schema.pushSubscription.id, sub.id));
      return c.json({ message: "The test notification couldn't be sent. Try turning notifications off and on again." }, 502);
    }
    return c.json({ ok: true });
  });

  return r;
}
