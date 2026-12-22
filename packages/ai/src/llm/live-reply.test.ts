import { beforeEach, describe, expect, it } from 'vitest';
import { clearRestingModels, createFallbackLlm } from './fallback';
import { createOpenAiCompatibleLlm } from './openai-compatible';
import { LlmError, type ChatOptions, type LlmClient } from './types';

const enc = new TextEncoder();
const chunk = (delta: Record<string, string>) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;

/** A provider stream that sends `events` (strings, or pauses in ms) and then stays open or closes. */
function streamingFetch(events: Array<string | number>, close = true): typeof fetch {
  return (async (_u: string, init: RequestInit) =>
    new Response(
      new ReadableStream({
        async start(c) {
          init.signal?.addEventListener('abort', () => c.error(new Error('aborted')));
          for (const e of events) {
            if (typeof e === 'number') await new Promise((r) => setTimeout(r, e));
            else c.enqueue(enc.encode(e));
          }
          if (close) c.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    )) as typeof fetch;
}

beforeEach(() => clearRestingModels());

describe('live replies never wait in silence', () => {
  it('drops a stream that goes quiet partway, so another model can answer', async () => {
    const llm = createOpenAiCompatibleLlm({ provider: 'groq', baseUrl: 'https://x/v1', apiKey: 'k', model: 'm', fetch: streamingFetch([chunk({ content: 'Half a' })], false) });
    const t0 = Date.now();
    await expect(llm.chat([{ role: 'user', content: 'hi' }], { onToken: () => {}, idleTimeoutMs: 80 })).rejects.toMatchObject({ status: 504, message: expect.stringContaining('stopped answering partway') });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("counts a reasoning model's thinking as working, so it isn't abandoned before its first words", async () => {
    const fetchFn = streamingFetch([chunk({ reasoning: 'Let me think' }), 60, chunk({ reasoning: ' more' }), 60, chunk({ content: 'Here is the answer.' })]);
    const llm = createOpenAiCompatibleLlm({ provider: 'groq', baseUrl: 'https://x/v1', apiKey: 'k', model: 'm', fetch: fetchFn });
    const res = await llm.chat([{ role: 'user', content: 'hi' }], { onToken: () => {}, firstTokenTimeoutMs: 50, idleTimeoutMs: 100 });
    expect(res.content).toBe('Here is the answer.');
  });

  it('starts a reply that broke off again with the next model, telling the caller to clear what it showed', async () => {
    const breaks: LlmClient = {
      provider: 'a',
      model: 'a1',
      async chat(_m, o?: ChatOptions) {
        o?.onToken?.('Half ');
        throw new LlmError('a stream broke off', 504);
      },
    };
    const works: LlmClient = {
      provider: 'b',
      model: 'b1',
      async chat(_m, o?: ChatOptions) {
        o?.onToken?.('Whole reply.');
        return { content: 'Whole reply.', usage: { promptTokens: 1, completionTokens: 1 } };
      },
    };
    const seen: string[] = [];
    const llm = createFallbackLlm([breaks, works], () => {});
    const res = await llm.chat([{ role: 'user', content: 'hi' }], { onToken: (t) => seen.push(t), onRestart: () => seen.push('<reset>') });
    expect(res.content).toBe('Whole reply.');
    expect(seen).toEqual(['Half ', '<reset>', 'Whole reply.']);
    // Without a way to show the restart, a reply that broke off is still an error.
    clearRestingModels();
    await expect(createFallbackLlm([breaks, works], () => {}).chat([{ role: 'user', content: 'hi' }], { onToken: () => {} })).rejects.toThrow('broke off');
  });

  it('a second try also asks models that were set aside after a slow start', async () => {
    let calls = 0;
    const slowOnce: LlmClient = {
      provider: 'a',
      model: 'a1',
      async chat() {
        if (calls++ === 0) throw new LlmError('a1 was too slow to start answering', 504);
        return { content: 'ok', usage: { promptTokens: 1, completionTokens: 1 } };
      },
    };
    const down: LlmClient = { provider: 'b', model: 'b1', chat: async () => Promise.reject(new LlmError('b down', 500)) };
    const llm = createFallbackLlm([slowOnce, down], () => {});
    await expect(llm.chat([{ role: 'user', content: 'hi' }])).rejects.toThrow();
    await expect(llm.chat([{ role: 'user', content: 'hi' }])).rejects.toThrow('resting');
    expect((await llm.chat([{ role: 'user', content: 'hi' }], { tryResting: true })).content).toBe('ok');
  });
});
