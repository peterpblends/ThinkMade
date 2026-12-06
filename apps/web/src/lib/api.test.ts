import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, unreachableMessage } from './api';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubFetch(...replies: Array<Response | Error>) {
  const calls: string[] = [];
  const fn = vi.fn(async (url: string) => {
    if (url === '/api/client-errors') return new Response(null, { status: 204 });
    calls.push(url);
    const next = replies.shift();
    if (!next) throw new Error('unexpected call');
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

describe('api', () => {
  it('retries a read when the connection drops, so a passing hiccup never reaches the screen', async () => {
    vi.useFakeTimers();
    const calls = stubFetch(new TypeError('Load failed'), json(200, { ok: true }));
    const p = api<{ ok: boolean }>('/api/settings/public');
    await vi.runAllTimersAsync();
    expect(await p).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
  });

  it('retries a read that was turned away for asking too often', async () => {
    vi.useFakeTimers();
    const calls = stubFetch(json(429, { error: 'rate_limited', retryAfterSeconds: 2 }), json(200, { ok: true }));
    const p = api('/api/generations');
    await vi.runAllTimersAsync();
    expect(await p).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
  });

  it('does not wait on retries when the device is offline: offline features take over at once', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const calls = stubFetch(new TypeError('Failed to fetch'));
    await expect(api('/api/playback/x')).rejects.toBeInstanceOf(TypeError);
    expect(calls).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it('never retries a write: it may already have happened', async () => {
    const calls = stubFetch(new TypeError('Load failed'));
    await expect(api('/api/generations', { method: 'POST', body: '{}' })).rejects.toBeInstanceOf(TypeError);
    expect(calls).toHaveLength(1);
  });

  it('does not retry a plain client error', async () => {
    const calls = stubFetch(json(404, { error: 'not_found' }));
    await expect(api('/api/series/x')).rejects.toBeInstanceOf(ApiError);
    expect(calls).toHaveLength(1);
  });
});

describe('unreachableMessage', () => {
  it('says the server cannot be reached only when the connection failed', () => {
    expect(unreachableMessage(new TypeError('Load failed'))).toContain("can't reach its server");
    expect(unreachableMessage(new ApiError(429, 'rate_limited', null))).not.toContain("can't reach");
    expect(unreachableMessage(new ApiError(500, 'internal', null))).toContain('on our side');
    expect(unreachableMessage(new ApiError(503, 'unavailable', { message: 'Back soon.' }))).toBe('Back soon.');
    expect(unreachableMessage(new SyntaxError('bad json'))).toContain('in the app');
  });
});
