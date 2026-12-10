import { createHash } from 'node:crypto';
import { eq, lt, sql } from 'drizzle-orm';
import { queryRows, schema, type Db } from '@thinkmade/db';

/** A play is counted once someone has listened this long. */
export const PLAY_AFTER_SECONDS = 30;
/** How long the rows that stop double counting are kept: a play is counted once per listener per day. */
const KEEP_DAYS = 3;

/**
 * Who is listening, for counting plays: the account, or for someone signed out a one-way hash of their
 * connection and browser. The address itself is never stored.
 */
export function listenerKey(userId: string | null, ip: string, userAgent: string): string {
  if (userId) return `u:${userId}`;
  const salt = process.env.AUTH_SECRET ?? 'thinkmade';
  return `a:${createHash('sha256').update(`${salt}|${ip}|${userAgent}`).digest('hex').slice(0, 32)}`;
}

/** Counts a play unless this listener already played this episode today. Returns the episode's play count. */
export async function recordPlay(db: Db, episodeId: string, listener: string, now: Date): Promise<{ counted: boolean; playCount: number }> {
  const day = now.toISOString().slice(0, 10);
  const inserted = await db.insert(schema.episodePlay).values({ episodeId, listener, day }).onConflictDoNothing().returning({ episodeId: schema.episodePlay.episodeId });
  if (inserted.length) {
    const [row] = await queryRows<{ play_count: number }>(db, sql`update episode set play_count = play_count + 1 where id = ${episodeId} returning play_count`);
    // Now and then, forget the days that can no longer count twice.
    if (Math.random() < 0.02) await db.delete(schema.episodePlay).where(lt(schema.episodePlay.createdAt, new Date(now.getTime() - KEEP_DAYS * 86400_000))).catch(() => {});
    return { counted: true, playCount: Number(row?.play_count ?? 0) };
  }
  const [e] = await db.select({ playCount: schema.episode.playCount }).from(schema.episode).where(eq(schema.episode.id, episodeId));
  return { counted: false, playCount: e?.playCount ?? 0 };
}
