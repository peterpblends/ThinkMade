import { Hono } from 'hono';
import { z } from 'zod';

/**
 * Short, content-free reports of requests that failed on a listener's device (the app could not reach the
 * server, or a reply could not be read). Written to the platform log so a failure people see can be traced,
 * even when the database is the thing that is down: nothing here touches the database.
 */
const reportSchema = z
  .object({
    where: z.string().max(60),
    kind: z.enum(['network', 'server', 'storage', 'parse', 'app']),
    name: z.string().max(60).optional(),
    status: z.number().int().optional(),
    request: z.string().max(120).transform((p) => p.split(/[?#]/)[0]!).optional(),
    attempts: z.number().int().max(10).optional(),
    online: z.boolean().optional(),
    standalone: z.boolean().optional(),
    appVersion: z.string().max(40).optional(),
    userAgent: z.string().max(200).optional(),
  })
  .strip();

const WINDOW_MS = 60_000;
const PER_WINDOW = 120;
let windowStart = 0;
let inWindow = 0;

export function clientErrorRoutes() {
  return new Hono().post('/client-errors', async (c) => {
    const parsed = reportSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.body(null, 204);
    const now = Date.now();
    if (now - windowStart > WINDOW_MS) {
      windowStart = now;
      inWindow = 0;
    }
    if (++inWindow <= PER_WINDOW) console.warn(`[client-error] ${JSON.stringify(parsed.data)}`);
    return c.body(null, 204);
  });
}
