import { and, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { schema, type Db } from '@thinkmade/db';
import { requireSession, type AppVariables } from './middleware/session';

export const FEEDBACK_REQUIRED_MESSAGE = 'Before you make more, please tell us how ThinkMade is working for you. It takes a minute.';

/** Whether an account has administrator privileges (roles are comma-separated). */
export const isAdminRole = (role: string | null | undefined) => (role ?? '').split(',').map((r) => r.trim()).includes('admin');
const isAdmin = (user: { role?: string | null }) => isAdminRole(user.role);

/**
 * Whether this person must give feedback before making another podcast or more episodes: once they have a
 * finished podcast (at least one episode ready), until they have given feedback. Administrators never are.
 */
export async function feedbackRequired(db: Db, user: { id: string; role?: string | null }): Promise<boolean> {
  if (isAdmin(user)) return false;
  const [given] = await db.select({ id: schema.appFeedback.id }).from(schema.appFeedback).where(eq(schema.appFeedback.userId, user.id)).limit(1);
  if (given) return false;
  const [made] = await db
    .select({ id: schema.episode.id })
    .from(schema.episode)
    .innerJoin(schema.podcastSeries, eq(schema.podcastSeries.id, schema.episode.seriesId))
    .where(and(eq(schema.podcastSeries.userId, user.id), eq(schema.episode.status, 'ready')))
    .limit(1);
  return !!made;
}

/** The answer for routes that make podcasts or episodes, when feedback is still owed. */
export const feedbackRequiredBody = { error: 'feedback_required', message: FEEDBACK_REQUIRED_MESSAGE } as const;

const feedbackSchema = z.strictObject({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(10, 'Please write at least a sentence.').max(4000),
});

/** Whether feedback is owed, and giving it. */
export function feedbackRoutes(db: Db) {
  return new Hono<{ Variables: AppVariables }>()
    .get('/me/feedback', requireSession(), async (c) => {
      const user = c.var.session!.user;
      const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.appFeedback).where(eq(schema.appFeedback.userId, user.id));
      return c.json({ required: await feedbackRequired(db, user), given: n > 0 });
    })
    .post('/me/feedback', requireSession(), async (c) => {
      const body = feedbackSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: 'invalid_request', message: body.error.issues[0]?.message ?? 'Please choose a rating and write a few words.' }, 400);
      await db.insert(schema.appFeedback).values({ userId: c.var.session!.user.id, rating: body.data.rating, comment: body.data.comment });
      return c.json({ required: false, given: true }, 201);
    });
}
