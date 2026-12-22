import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { LlmError } from '@thinkmade/ai';
import { streamLiveReply, type LiveReplyIo } from './live-reply';

/** Runs a live reply through a real route and returns the events the app receives. */
async function events(run: (io: LiveReplyIo) => Promise<unknown>, opts: { budgetMs?: number; pingMs?: number; retryWhenMsLeft?: number } = {}) {
  const app = new Hono();
  app.post('/r', (c) => streamLiveReply(c, { run, failure: () => ({ body: { error: 'x_failed', message: 'Could not answer.' } }), sleep: async () => {}, ...opts }));
  const res = await app.request('/r', { method: 'POST' });
  const text = await res.text();
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => (block.startsWith(':') ? 'ping' : `${/event: (\w+)/.exec(block)?.[1]}:${/data: (.*)/.exec(block)?.[1]}`));
}

describe('streamLiveReply', () => {
  it('sends the reply and a finished event', async () => {
    const out = await events(async ({ delta }) => {
      delta('Hello ');
      delta('there.');
      return { reply: 'Hello there.' };
    });
    expect(out).toEqual(['delta:{"text":"Hello "}', 'delta:{"text":"there."}', 'done:{"reply":"Hello there."}']);
  });

  it('tries once more when no model answered, clearing what was shown, and finishes', async () => {
    let tries = 0;
    const attempts: number[] = [];
    const out = await events(async ({ delta, attempt }) => {
      attempts.push(attempt);
      if (tries++ === 0) {
        delta('Half');
        throw new LlmError('all models failed', 502);
      }
      delta('Whole.');
      return { reply: 'Whole.' };
    });
    expect(attempts).toEqual([0, 1]);
    expect(out).toEqual(['delta:{"text":"Half"}', 'reset:{}', 'delta:{"text":"Whole."}', 'done:{"reply":"Whole."}']);
  });

  it('ends with an error the app can show (never silence) when the second try fails too', async () => {
    const out = await events(async () => {
      throw new LlmError('down', 502);
    });
    expect(out).toEqual(['error:{"error":"x_failed","message":"Could not answer."}']);
  });

  it('keeps a slow reply alive with a heartbeat, and ends it with an error when its time runs out', async () => {
    const out = await events(
      ({ signal }) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(new LlmError('aborted')))),
      { budgetMs: 200, pingMs: 40 },
    );
    expect(out.filter((e) => e === 'ping').length).toBeGreaterThanOrEqual(2);
    expect(out.at(-1)).toBe('error:{"error":"x_failed","message":"Could not answer."}');
  });
});
