import type { SpeechAudio, TtsEngine } from './types';

/**
 * Kyutai's Pocket TTS (MIT code, CC-BY-4.0 weights): natural voices on a CPU, each made from a fixed reference
 * recording, so a voice sounds the same in every line and every episode. It runs as a local server
 * (`pocket-tts serve`, started by the workflow); voices are `pocket:<name>` from POCKET_VOICES.
 */
export interface PocketOptions {
  /** The local server, e.g. http://localhost:8765. */
  url: string;
  fetch?: typeof fetch;
  /** Longest wait for one line (ms). */
  timeoutMs?: number;
}

/** Pocket TTS's built-in voices, with the gender their recordings are listed under (checked by the audio probe). */
export const POCKET_VOICES = [
  { key: 'jane', name: 'Jane', gender: 'female' },
  { key: 'anna', name: 'Anna', gender: 'female' },
  { key: 'eve', name: 'Eve', gender: 'female' },
  { key: 'mary', name: 'Mary', gender: 'female' },
  { key: 'vera', name: 'Vera', gender: 'female' },
  { key: 'caro_davy', name: 'Caro', gender: 'female' },
  { key: 'azelma', name: 'Azelma', gender: 'female' },
  { key: 'eponine', name: 'Eponine', gender: 'female' },
  { key: 'fantine', name: 'Fantine', gender: 'female' },
  { key: 'alba', name: 'Alba', gender: 'female' },
  { key: 'charles', name: 'Charles', gender: 'male' },
  { key: 'george', name: 'George', gender: 'male' },
  { key: 'michael', name: 'Michael', gender: 'male' },
  { key: 'paul', name: 'Paul', gender: 'male' },
  { key: 'jean', name: 'Jean', gender: 'male' },
  { key: 'bill_boerst', name: 'Bill', gender: 'male' },
  { key: 'peter_yearsley', name: 'Peter', gender: 'male' },
  { key: 'stuart_bell', name: 'Stuart', gender: 'male' },
  { key: 'marius', name: 'Marius', gender: 'male' },
  { key: 'javert', name: 'Javert', gender: 'male' },
] as const;

const voiceKey = (voice: string) => voice.replace(/^pocket:/, '');

/** Reads 16-bit PCM (mono or the first channel) from a WAV file. */
export function decodeWav(buf: Buffer): SpeechAudio {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Pocket TTS did not return a WAV file.');
  let off = 12;
  let rate = 24_000;
  let channels = 1;
  let bits = 16;
  let format = 1;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    let size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') {
      format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      rate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      // A streamed WAV may give its data size as unknown (0 or 0xFFFFFFFF): read to the end.
      if (size === 0 || size === 0xffffffff || body + size > buf.length) size = buf.length - body;
      const step = (bits / 8) * channels;
      const n = Math.floor(size / step);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const at = body + i * step;
        out[i] = format === 3 && bits === 32 ? buf.readFloatLE(at) : bits === 16 ? buf.readInt16LE(at) / 32768 : buf.readInt32LE(at) / 2147483648;
      }
      return { samples: out, sampleRate: rate };
    }
    off = body + size + (size % 2);
  }
  throw new Error('Pocket TTS returned a WAV file with no audio.');
}

export function createPocketTts(options: PocketOptions): TtsEngine {
  const doFetch = options.fetch ?? fetch;
  const url = options.url.replace(/\/+$/, '');
  return {
    name: 'pocket',
    sampleRate: 24_000,
    handles: (voice: string) => voice.startsWith('pocket:') && POCKET_VOICES.some((v) => v.key === voiceKey(voice)),
    async synthesize(text: string, voice: string) {
      const form = new FormData();
      form.append('text', text);
      form.append('voice_url', voiceKey(voice));
      const res = await doFetch(`${url}/tts`, { method: 'POST', body: form, signal: AbortSignal.timeout(options.timeoutMs ?? 120_000) });
      if (!res.ok) throw new Error(`Pocket TTS failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
      return decodeWav(Buffer.from(await res.arrayBuffer()));
    },
  };
}
