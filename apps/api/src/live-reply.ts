import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { ProviderNotConfiguredError } from '@thinkmade/ai';

/** What a streamed reply gets to write with. */
export interface LiveReplyIo {
  /** Ends when the listener leaves or the time for this reply runs out. */
  signal: AbortSignal;
  /** Sends the next piece of the reply. */
  delta: (text: string) => void;
  /** The reply is starting again from the beginning: the app clears what it showed so far. */
  restart: () => void;
  /** 0 for the first try, 1 for the second (which also tries models that were set aside). */
  attempt: number;
}

export interface LiveReplyOptions<T> {
  /** Writes the reply and returns what the app gets when it is finished. Called again for a second try. */
  run: (io: LiveReplyIo) => Promise<T>;
  /** The error the app shows when no model could answer. */
  failure: (err: unknown) => { body: Record<string, unknown> };
  /** All the time a reply may take, every model and try included; kept under the function's 60-second limit. */
  budgetMs?: number;
  /** How often a quiet connection is told the server is still working, so the app knows not to give up. */
  pingMs?: number;
  /** Shortest time left that is worth a second try. */
  retryWhenMsLeft?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const BUDGET_MS = 50_000;
const PING_MS = 5_000;
const RETRY_WHEN_MS_LEFT = 15_000;

/**
 * Streams a live AI reply (the coach, planning a podcast) so that it always ends in an answer or a clear
 * error, never silence: the connection gets a heartbeat while the models think, a reply that breaks off
 * starts again with the next model, every model gets one more try if the first round failed and there is
 * time, and the whole reply ends within the server's time limit with an error event the app can act on.
 */
export function streamLiveReply<T>(c: Context, opts: LiveReplyOptions<T>): Response {
  const budget = opts.budgetMs ?? BUDGET_MS;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  return streamSSE(c, async (stream) => {
    const left = new AbortController();
    stream.onAbort(() => left.abort());
    const outOfTime = new AbortController();
    const deadline = setTimeout(() => outOfTime.abort(), budget);
    const signal = AbortSignal.any([left.signal, outOfTime.signal]);
    const ends = now() + budget;
    // A comment line: ignored as an event, but it shows the app the server is still working on the reply.
    const ping = setInterval(() => void stream.write(': working\n\n').catch(() => {}), opts.pingMs ?? PING_MS);
    let shown = false;
    const io: LiveReplyIo = {
      signal,
      attempt: 0,
      delta: (text) => {
        if (!text) return;
        shown = true;
        void stream.writeSSE({ event: 'delta', data: JSON.stringify({ text }) });
      },
      restart: () => {
        if (!shown) return;
        shown = false;
        void stream.writeSSE({ event: 'reset', data: '{}' });
      },
    };
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          io.attempt = attempt;
          const result = await opts.run(io);
          await stream.writeSSE({ event: 'done', data: JSON.stringify(result) });
          return;
        } catch (err) {
          if (left.signal.aborted) return;
          const retry = attempt === 0 && !outOfTime.signal.aborted && !(err instanceof ProviderNotConfiguredError) && ends - now() > (opts.retryWhenMsLeft ?? RETRY_WHEN_MS_LEFT);
          if (!retry) {
            await stream.writeSSE({ event: 'error', data: JSON.stringify(opts.failure(err).body) });
            return;
          }
          console.warn('[live-reply] no model answered; trying once more', err instanceof Error ? err.message.slice(0, 200) : err);
          io.restart();
          await sleep(1_000);
          if (signal.aborted) {
            if (!left.signal.aborted) await stream.writeSSE({ event: 'error', data: JSON.stringify(opts.failure(err).body) });
            return;
          }
        }
      }
    } finally {
      clearTimeout(deadline);
      clearInterval(ping);
    }
  });
}
