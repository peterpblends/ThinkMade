import { Hono, type Context } from 'hono';
import type { AppContext } from './create-context';
import { clientIp, rateLimit } from './middleware/rate-limit';
import { securityHeaders } from './middleware/security-headers';

import { originCheck } from './middleware/origin-check';
import { loadSession, requireAdmin, type AppVariables } from './middleware/session';
import { adminRoutes } from './routes/admin';
import { healthRoutes } from './routes/health';
import { meRoutes } from './routes/me';
import { coachImageRoutes } from './routes/coach-images';
import { termsRoutes } from './terms';
import { feedbackRoutes } from './feedback';
import { publicSettingsRoutes } from './routes/settings';
import { accountRoutes } from './routes/account';
import { testOnlyRoutes } from './routes/test-only';
import { bugReportRoutes } from './routes/bug-reports';
import { clientErrorRoutes } from './routes/client-errors';
import { generationRoutes } from './routes/generation';
import { seriesRoutes } from './routes/series';
import { transcribeRoutes } from './routes/transcribe';
import { uploadRoutes } from './routes/uploads';
import { libraryRoutes } from './routes/library';
import { coachRoutes } from './routes/coach';
import { plannerRoutes } from './routes/planner';
import { notificationRoutes } from './routes/notifications';
import { discoverRoutes, sharePageRoutes } from './routes/discover';
import { isDatabaseUnavailable, unavailableResponse } from './unavailable';

/** Requests per person (or address) per 15 minutes across the API. */
export const API_READ_LIMIT = 3000;
export const API_WRITE_LIMIT = 300;

export function createApp(ctx: AppContext) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use('*', securityHeaders());

  // Auth: throttle credential-bearing POSTs per IP, then hand everything to Better Auth.
  const authLimiter = rateLimit({
    db: ctx.db,
    name: 'auth',
    key: clientIp,
    limit: ctx.env.AUTH_RATE_LIMIT,
    windowSeconds: 15 * 60,
    now: ctx.now,
  });
  app.on('POST', '/api/auth/*', authLimiter);
  // Better Auth's admin plugin authorises on role alone. Require a verified admin with two-step
  // verification, read from the database, exactly as for /api/admin.
  app.on(['GET', 'POST'], '/api/auth/admin/*', loadSession(ctx.auth), requireAdmin(ctx.db, ctx.env));
  app.on(['GET', 'POST'], '/api/auth/*', (c) => ctx.auth.handler(c.req.raw));

  const api = new Hono<{ Variables: AppVariables }>();
  api.use('*', originCheck(ctx.env.TRUSTED_ORIGINS));
  api.use('*', loadSession(ctx.auth));
  // Reads and writes are counted apart. Reads are generous: an open progress screen, a library of covers
  // and a playing episode add up, and a busy listener must never be told the server is unreachable.
  // Expensive actions keep their own, tighter limits.
  const apiKey = (c: Context) => (c.var as AppVariables).session?.user.id ?? clientIp(c);
  const readLimit = rateLimit({ db: ctx.db, name: 'api-read', key: apiKey, limit: API_READ_LIMIT, windowSeconds: 15 * 60, now: ctx.now });
  const writeLimit = rateLimit({ db: ctx.db, name: 'api', key: apiKey, limit: API_WRITE_LIMIT, windowSeconds: 15 * 60, now: ctx.now });
  api.use('*', (c, next) => (c.req.method === 'GET' || c.req.method === 'HEAD' ? readLimit(c, next) : writeLimit(c, next)));
  api.route('/', healthRoutes(ctx));
  api.route('/', meRoutes());
  api.route('/', termsRoutes(ctx.db));
  api.route('/', feedbackRoutes(ctx.db));
  api.route('/', publicSettingsRoutes(ctx));
  api.route('/', accountRoutes(ctx));
  api.route('/', bugReportRoutes(ctx));
  api.route('/', clientErrorRoutes());
  api.route('/', generationRoutes(ctx));
  api.route('/', seriesRoutes(ctx));
  api.route('/', transcribeRoutes(ctx));
  api.route('/', uploadRoutes(ctx));
  api.route('/', libraryRoutes(ctx));
  api.route('/', coachRoutes(ctx));
  api.route('/', coachImageRoutes(ctx));
  api.route('/', plannerRoutes(ctx));
  api.route('/', notificationRoutes(ctx));
  api.route('/', discoverRoutes(ctx));
  if (ctx.env.NODE_ENV === 'test') api.route('/_test', testOnlyRoutes(ctx));
  api.route('/admin', adminRoutes(ctx));
  api.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.route('/api', api);
  app.route('/', sharePageRoutes(ctx));

  app.onError((err, c) => {
    console.error('[api] unhandled error', err);
    if (isDatabaseUnavailable(err)) return unavailableResponse();
    return c.json({ error: 'internal_error' }, 500);
  });
  return app;
}

export type App = ReturnType<typeof createApp>;
