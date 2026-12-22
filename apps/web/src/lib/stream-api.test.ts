import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, streamApi } from './api';

afterEach(() => vi.unstubAllGlobals());

const enc = new TextEncoder();
/** A server-sent event reply: blocks are sent in order; a number waits that long; `open` leaves it hanging. */
function sse(parts: Array<string | number>, open = false) {
  return (init?: RequestInit) =>
    new Response(
      new ReadableStream({
        async start(c) {
          init?.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
          for (const p of parts) {
            if (typeof p === 'number') await new Promise((r) => setTimeout(r, p));
            else c.enqueue(enc.encode(p));
          }
          if (!open) c.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );
}
const ev = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function stub(...replies: Array<(init?: RequestInit) => Response | Promise<Response>>) {
  let calls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const next = replies[calls++];
      if (!next) throw new Error('unexpected call');
      return next(init);
    }),
  );
  return () => calls;
}
const noWait = { sleep: async () => {} };

describe('streamApi: a reply always ends in an answer or an error', () => {
  it('asks again when a reply is cut off, clearing the half-shown text', async () => {
    const calls = stub(sse([ev('delta', { text: 'Half' })]), sse([ev('delta', { text: 'Whole.' }), ev('done', { reply: 'Whole.' })]));
    const shown: string[] = [];
    const retried: number[] = [];
    const res = await streamApi<{ reply: string }>('/api/planner', {}, (t) => shown.push(t), undefined, { ...noWait, onRetry: (n) => retried.push(n) });
    expect(res.reply).toBe('Whole.');
    expect(shown).toEqual(['Half', '', 'Whole.']);
    expect(retried).toEqual([1]);
    expect(calls()).toBe(2);
  });

  it('asks again when the connection fails or the server could not answer', async () => {
    stub(
      () => Promise.reject(new TypeError('Load failed')),
      sse([ev('error', { error: 'planner_failed', message: 'The planner could not answer just now.' })]),
      sse([ev('done', { reply: 'ok' })]),
    );
    expect((await streamApi<{ reply: string }>('/api/planner', {}, () => {}, undefined, noWait)).reply).toBe('ok');
  });

  it('clears the text when the server starts the reply again with another model', async () => {
    stub(sse([ev('delta', { text: 'Broken' }), ev('reset', {}), ev('delta', { text: 'Fine.' }), ev('done', { reply: 'Fine.' })]));
    const shown: string[] = [];
    await streamApi('/api/planner', {}, (t) => shown.push(t), undefined, noWait);
    expect(shown).toEqual(['Broken', '', 'Fine.']);
  });

  it('drops a connection that has gone quiet, and asks again', async () => {
    const calls = stub(sse([ev('delta', { text: 'Hel' })], true), sse([ev('done', { reply: 'Hello' })]));
    const res = await streamApi<{ reply: string }>('/api/planner', {}, () => {}, undefined, { ...noWait, idleMs: 60 });
    expect(res.reply).toBe('Hello');
    expect(calls()).toBe(2);
  });

  it("doesn't wait out a heartbeat: a server that is still working keeps the connection", async () => {
    const calls = stub(sse([': working\n\n', 40, ': working\n\n', 40, ': working\n\n', 40, ev('done', { reply: 'slow but fine' })]));
    const res = await streamApi<{ reply: string }>('/api/planner', {}, () => {}, undefined, { ...noWait, idleMs: 70 });
    expect(res.reply).toBe('slow but fine');
    expect(calls()).toBe(1);
  });

  it('gives up with a clear error after the last try, and never retries what asking again cannot fix', async () => {
    stub(sse([]), sse([]), sse([]));
    await expect(streamApi('/api/planner', {}, () => {}, undefined, noWait)).rejects.toMatchObject({ code: 'stream_ended' });

    const calls = stub(() => new Response(JSON.stringify({ error: 'planner_unavailable' }), { status: 503 }));
    await expect(streamApi('/api/planner', {}, () => {}, undefined, noWait)).rejects.toBeInstanceOf(ApiError);
    expect(calls()).toBe(1);
  });
});
