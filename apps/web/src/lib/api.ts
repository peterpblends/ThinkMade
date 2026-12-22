import type { FeatureKey } from '@thinkmade/shared';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly body: unknown,
  ) {
    super(`${status} ${code}`);
    // The terms changed since this person last agreed: the app asks them to agree again.
    if (code === 'terms_required' && typeof window !== 'undefined') window.dispatchEvent(new Event(TERMS_REQUIRED_EVENT));
    // Feedback is owed before making more: the app asks for it.
    if (code === 'feedback_required' && typeof window !== 'undefined') window.dispatchEvent(new Event(FEEDBACK_REQUIRED_EVENT));
  }
}

/** Fired when the server needs the person to agree to the current terms first. */
export const TERMS_REQUIRED_EVENT = 'thinkmade:terms-required';
/** Fired when the server needs the person's feedback before they make more podcasts or episodes. */
export const FEEDBACK_REQUIRED_EVENT = 'thinkmade:feedback-required';
/** Fired to open the feedback form from anywhere in the app. */
export const OPEN_FEEDBACK_EVENT = 'thinkmade:open-feedback';

/** A reply's JSON. An error page that isn't JSON (a platform error) still becomes an ApiError, not a crash. */
function parseBody(text: string, ok: boolean): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    if (ok) throw err;
    return null;
  }
}

/** The request never got an answer: no connection, or it was cut off on the way (iOS: "Load failed"). */
export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError && !(err instanceof ApiError);
}

/**
 * What to tell someone when a request fails, by what actually went wrong: the server's own words when it is
 * briefly unavailable (503), "too many requests" when this device asked too often, a server fault, no
 * answer at all (connection), or a fault in the app itself. Only a real connection failure says the server
 * can't be reached.
 */
export function unreachableMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const message = (err.body as { message?: unknown } | null)?.message;
    if (err.status === 503) return typeof message === 'string' ? message : 'ThinkMade is briefly unavailable. Please try again in a little while.';
    if (err.status === 429) return 'ThinkMade had a lot of requests from this device just now. Please wait a few seconds and try again.';
    if (typeof message === 'string') return message;
    if (err.status >= 500) return 'Something went wrong on our side. Please try again in a moment.';
    return 'Something went wrong loading this. Please try again.';
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return "You seem to be offline. Please try again when you're connected.";
  if (isNetworkError(err)) return "ThinkMade can't reach its server right now. Please check your connection and try again.";
  return 'Something went wrong in the app. Please reload the page and try again.';
}

/** How a failed request failed, in the words the client-error log uses. */
function errorKind(err: unknown): 'network' | 'server' | 'storage' | 'parse' | 'app' {
  if (err instanceof ApiError) return 'server';
  if (err instanceof StorageUploadError) return 'storage';
  if (isNetworkError(err)) return 'network';
  if (err instanceof SyntaxError) return 'parse';
  return 'app';
}

/** A photo or video could not be sent to storage. */
export class StorageUploadError extends Error {}

/**
 * Tells the server, without any content, that a request failed on this device, so failures people see can be
 * traced. Never throws, and never reports its own failure.
 */
export function reportClientError(where: string, err: unknown, request?: string, attempts?: number): void {
  try {
    const nav = navigator as Navigator & { standalone?: boolean };
    const body = {
      where,
      kind: errorKind(err),
      name: err instanceof Error ? err.name : typeof err,
      ...(err instanceof ApiError ? { status: err.status } : {}),
      ...(request ? { request: request.split(/[?#]/)[0]!.slice(0, 120) } : {}),
      ...(attempts ? { attempts } : {}),
      online: navigator.onLine,
      standalone: window.matchMedia?.('(display-mode: standalone)').matches || nav.standalone === true,
      appVersion: ((import.meta.env.VITE_APP_VERSION as string | undefined) ?? 'dev').slice(0, 40),
      userAgent: navigator.userAgent.slice(0, 200),
    };
    void fetch('/api/client-errors', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin', keepalive: true }).catch(() => {});
  } catch {
    // Reporting is best effort.
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits before each retry of a read: a dropped connection or a busy moment usually passes within seconds. */
const RETRY_DELAYS_MS = [600, 1800];

/**
 * Same-origin JSON fetch with cookies. Throws ApiError on non-2xx. Reads (GET) are retried a couple of times
 * when the connection drops, the platform times out (502/504) or the device asked too often (429), so a
 * passing hiccup never reaches the screen. Writes are never retried: they may already have happened.
 */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
  const read = !init.method || init.method.toUpperCase() === 'GET';
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(path, { ...init, headers, credentials: 'same-origin' });
      const text = await res.text();
      const body = parseBody(text, res.ok);
      if (!res.ok) {
        const code = (body as { error?: string } | null)?.error ?? 'request_failed';
        throw new ApiError(res.status, code, body);
      }
      return body as T;
    } catch (err) {
      const retryable = isNetworkError(err) || (err instanceof ApiError && [429, 502, 504].includes(err.status));
      // Offline, there is nothing to wait for: offline features take over at once.
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (!read || !retryable || offline || attempt >= RETRY_DELAYS_MS.length || init.signal?.aborted) {
        if (!offline && !(err instanceof ApiError && err.status < 500 && err.status !== 429)) reportClientError('api', err, path, attempt + 1);
        throw err;
      }
      const retryAfter = err instanceof ApiError ? Number(err.body && (err.body as { retryAfterSeconds?: unknown }).retryAfterSeconds) : NaN;
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 5 ? retryAfter * 1000 : RETRY_DELAYS_MS[attempt]!);
    }
  }
}

export interface StreamOptions {
  /** Further tries when a reply doesn't arrive (no connection, cut off, the server stopped, no model answered). */
  retries?: number;
  /** Gives up on a connection that has sent nothing for this long (ms); the server says it is working every few seconds. */
  idleMs?: number;
  /** Called before each further try, so the screen can say it is still working. */
  onRetry?: (attempt: number) => void;
  /** For tests: how to wait between tries. */
  sleep?: (ms: number) => Promise<void>;
}

const STREAM_RETRY_DELAYS_MS = [800, 2500, 5000];
const STREAM_IDLE_MS = 25_000;

/** A reply worth asking for again: nothing reached the app, it was cut off, or the server couldn't answer this time. */
function retryableStreamError(err: unknown): boolean {
  if (isNetworkError(err)) return true;
  if (!(err instanceof ApiError)) return false;
  // Switched off or not set up: asking again won't help.
  if (/_unavailable$|^feature_off$/.test(err.code)) return false;
  return err.status >= 500 || err.status === 408 || err.status === 429;
}

/**
 * POSTs JSON and reads a streamed reply (server-sent events): `onText` gets the reply so far as each piece
 * arrives; resolves with the final "done" event's data. Falls back to a plain JSON reply.
 *
 * A reply someone is waiting for always ends in an answer or an error, never silence: a connection that goes
 * quiet is dropped, and a reply that didn't arrive is asked for again (the text shown so far is cleared).
 */
export async function streamApi<T>(path: string, body: unknown, onText: (soFar: string) => void, signal?: AbortSignal, opts: StreamOptions = {}): Promise<T> {
  const retries = opts.retries ?? 2;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await streamOnce<T>(path, body, onText, signal, opts.idleMs ?? STREAM_IDLE_MS);
    } catch (err) {
      if (signal?.aborted || attempt >= retries || !retryableStreamError(err)) throw err;
      onText('');
      opts.onRetry?.(attempt + 1);
      await sleep(STREAM_RETRY_DELAYS_MS[attempt] ?? 5000);
      signal?.throwIfAborted();
    }
  }
}

async function streamOnce<T>(path: string, body: unknown, onText: (soFar: string) => void, signal: AbortSignal | undefined, idleMs: number): Promise<T> {
  // Dropped when the connection goes quiet, as well as when the caller cancels.
  const quiet = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(() => quiet.abort(), idleMs);
  };
  const quietError = () => new ApiError(504, 'stream_quiet', { message: 'The reply stopped arriving. Please try again.' });
  heard();
  try {
    let res: Response;
    try {
      res = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify(body),
        credentials: 'same-origin',
        signal: signal ? AbortSignal.any([signal, quiet.signal]) : quiet.signal,
      });
    } catch (err) {
      if (quiet.signal.aborted && !signal?.aborted) throw quietError();
      throw err;
    }
    heard();
    if (!res.ok || !res.headers.get('content-type')?.includes('text/event-stream') || !res.body) {
      const text = await res.text();
      const data = parseBody(text, res.ok);
      if (!res.ok) throw new ApiError(res.status, (data as { error?: string } | null)?.error ?? 'request_failed', data);
      return data as T;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let soFar = '';
    let result: T | undefined;
    const handle = (block: string) => {
      let event = 'message';
      let data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).replace(/^ /, '');
      }
      if (!data) return;
      const parsed = JSON.parse(data) as { text?: string; error?: string };
      if (event === 'delta' && parsed.text) {
        soFar += parsed.text;
        onText(soFar);
      } else if (event === 'reset') {
        // The server is starting the reply again with another model.
        soFar = '';
        onText('');
      } else if (event === 'done') result = parsed as T;
      else if (event === 'error') throw new ApiError(502, parsed.error ?? 'request_failed', parsed);
    };
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (quiet.signal.aborted && !signal?.aborted) throw quietError();
        if (signal?.aborted) throw err;
        throw new ApiError(502, 'stream_ended', { message: 'The reply was cut off. Please try again.' });
      }
      if (chunk.done) break;
      heard();
      buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r\n/g, '\n');
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        handle(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
      }
      if (result !== undefined) break;
    }
    if (buffer.trim()) handle(buffer);
    if (result === undefined) throw new ApiError(502, 'stream_ended', { message: 'The reply was cut off. Please try again.' });
    void reader.cancel().catch(() => {});
    return result;
  } finally {
    clearTimeout(timer);
  }
}

/** Wakes the server (and its database connection) so the next request isn't slowed by a cold start. */
export function warmServer() {
  void fetch('/api/health?warm=1', { credentials: 'same-origin', cache: 'no-store' }).catch(() => {});
}

/** One spoken turn of a conversation, transcribed accurately on the server. */
export async function transcribeTurn(audio: Blob, opts: { language: string; hint?: string }, signal?: AbortSignal): Promise<string> {
  const form = new FormData();
  form.set('audio', new File([audio], 'turn.wav', { type: audio.type || 'audio/wav' }));
  form.set('language', opts.language);
  if (opts.hint) form.set('prompt', opts.hint);
  const res = await fetch('/api/transcribe/turn', { method: 'POST', body: form, credentials: 'same-origin', ...(signal ? { signal } : {}) });
  if (!res.ok) throw new ApiError(res.status, 'transcribe_failed', null);
  return ((await res.json()) as { text?: string }).text ?? '';
}

export interface PublicPodcastSettings {
  defaultLengthMinutes: number;
  defaultEpisodes: number;
  maxEpisodeMinutes: number;
  maxEpisodesPerSeries: number;
  speakerFormat: 'single' | 'two_hosts' | 'mixed';
  learningMode: 'explore' | 'deepen' | 'reinforce';
  visibility: 'private' | 'public';
  lengthChoices: number[];
  episodeChoices: number[];
}

export interface VoiceOption {
  id: string;
  name: string;
  accent: 'US' | 'UK';
  gender: 'female' | 'male';
  /** American English with another heritage's accent. */
  heritage?: 'latino' | 'south-asian' | 'east-asian';
  /** A short spoken sample, once the worker has rendered one. */
  sampleUrl?: string;
  /** Languages the voice can speak a podcast in. */
  speaks?: string[];
  /** A sample in each language it speaks, once rendered. */
  sampleUrls?: Record<string, string>;
}

export interface PublicSettings {
  podcast: PublicPodcastSettings;
  media: { maxImages: number; maxImageBytes: number; maxVideoSeconds: number; maxVideoBytes: number };
  voices?: VoiceOption[];
  /** Features an administrator has switched on or off. */
  features?: Partial<Record<FeatureKey, boolean>>;
  /** The opening splash's length, set by an administrator (0: no splash). */
  splash?: { seconds: number };
}
