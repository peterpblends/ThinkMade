import webpush from 'web-push';
import { and, eq, gte, sql } from 'drizzle-orm';
import { schema, type Db } from '@thinkmade/db';
import { createEmailSender, type EmailSender } from '@thinkmade/ai';

/** What a listener is told, on their devices and (if they asked) by email. */
export interface ListenerNotice {
  userId: string;
  title: string;
  body: string;
  /** Path in the app to open, e.g. /series/abc. */
  url: string;
  /** Notices with the same tag replace each other on a device (one per podcast). */
  tag: string;
}

/** A device that has failed this many sends in a row is dropped. */
const MAX_FAILURES = 5;
const KEY_ID = 'vapid';

/** The server's Web Push key pair, made the first time it is needed and kept for good. */
export async function pushKeys(db: Db): Promise<{ publicKey: string; privateKey: string }> {
  const [found] = await db.select().from(schema.pushKey).where(eq(schema.pushKey.id, KEY_ID));
  if (found) return found;
  const fresh = webpush.generateVAPIDKeys();
  // Two servers making keys at once: whichever is saved first is the one everyone uses.
  await db.insert(schema.pushKey).values({ id: KEY_ID, ...fresh }).onConflictDoNothing();
  const [saved] = await db.select().from(schema.pushKey).where(eq(schema.pushKey.id, KEY_ID));
  return saved!;
}

export type PushSend = (sub: { endpoint: string; p256dh: string; auth: string }, payload: string, keys: { publicKey: string; privateKey: string }) => Promise<{ ok: true } | { ok: false; gone: boolean; error: string }>;

const sendWebPush: PushSend = async (sub, payload, keys) => {
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
      vapidDetails: { subject: process.env.APP_URL ?? 'https://thinkmade.zicaworld.com', publicKey: keys.publicKey, privateKey: keys.privateKey },
      TTL: 24 * 60 * 60,
      urgency: 'normal',
      timeout: 10_000,
    });
    return { ok: true };
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    // 404/410: the device unsubscribed or the app was removed.
    return { ok: false, gone: status === 404 || status === 410, error: err instanceof Error ? err.message : String(err) };
  }
};

/** Sends a notice to every device of the listener, and by email when they asked for that. Never throws. */
export function createListenerNotifier(db: Db, opts: { send?: PushSend; email?: EmailSender; env?: Record<string, string | undefined>; log?: (m: string, extra?: Record<string, unknown>) => void } = {}) {
  const send = opts.send ?? sendWebPush;
  const env = opts.env ?? process.env;
  const log = opts.log ?? (() => {});
  return async (notice: ListenerNotice): Promise<{ devices: number; emailed: boolean }> => {
    let devices = 0;
    let emailed = false;
    try {
      const subs = await db.select().from(schema.pushSubscription).where(eq(schema.pushSubscription.userId, notice.userId));
      if (subs.length) {
        const keys = await pushKeys(db);
        const payload = JSON.stringify({ title: notice.title, body: notice.body, url: notice.url, tag: notice.tag });
        for (const s of subs) {
          const r = await send(s, payload, keys);
          if (r.ok) {
            devices++;
            await db.update(schema.pushSubscription).set({ failures: 0, lastSentAt: new Date() }).where(eq(schema.pushSubscription.id, s.id));
          } else if (r.gone) {
            await db.delete(schema.pushSubscription).where(eq(schema.pushSubscription.id, s.id));
          } else {
            await db
              .update(schema.pushSubscription)
              .set({ failures: sql`${schema.pushSubscription.failures} + 1` })
              .where(eq(schema.pushSubscription.id, s.id));
            log('push failed', { error: r.error.slice(0, 200) });
          }
        }
        await db.delete(schema.pushSubscription).where(and(eq(schema.pushSubscription.userId, notice.userId), gte(schema.pushSubscription.failures, MAX_FAILURES)));
      }
    } catch (err) {
      log('push notices failed', { message: err instanceof Error ? err.message : String(err) });
    }
    try {
      const [pref] = await db.select().from(schema.notificationPreference).where(eq(schema.notificationPreference.userId, notice.userId));
      if (pref?.emailWhenReady) {
        const [u] = await db.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, notice.userId));
        if (u?.email) {
          const sender = opts.email ?? createEmailSender(env);
          const link = `${(env.APP_URL ?? 'https://thinkmade.zicaworld.com').replace(/\/$/, '')}${notice.url}`;
          const subject = `${notice.title}: ${notice.body}`.slice(0, 150);
          const text = `${notice.body}\n\nListen: ${link}\n\nYou asked ThinkMade to email you when a podcast is ready. You can turn this off in Settings.`;
          const r = await sender.send({ to: u.email, subject, text });
          emailed = r.ok;
          await db
            .insert(schema.emailDelivery)
            .values({ to: u.email, subject, kind: 'podcast_ready', provider: sender.provider, status: r.ok ? 'sent' : 'failed', providerId: r.ok ? r.id : null, error: r.ok ? null : r.error })
            .catch(() => {});
        }
      }
    } catch (err) {
      log('ready email failed', { message: err instanceof Error ? err.message : String(err) });
    }
    return { devices, emailed };
  };
}

/**
 * Push services browsers use. A device's address must be one of these: the server sends to it, so anything
 * else (a private address, say) is refused.
 */
const PUSH_HOSTS = [/(^|\.)fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
}

/** Sends one notice to one device (for "send a test"). */
export async function pushToDevice(db: Db, sub: { endpoint: string; p256dh: string; auth: string }, notice: Omit<ListenerNotice, 'userId'>, send: PushSend = sendWebPush) {
  const keys = await pushKeys(db);
  return send(sub, JSON.stringify({ title: notice.title, body: notice.body, url: notice.url, tag: notice.tag }), keys);
}
