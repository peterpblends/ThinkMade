import { describe, expect, it } from 'vitest';
import { createPocketTts, decodeWav } from './pocket';

function wav(samples: number[], rate = 24_000, streamed = false): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => data.writeInt16LE(Math.round(s * 32767), i * 2));
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(streamed ? 0xffffffff : 36 + data.length, 4);
  head.write('WAVE', 8);
  head.write('fmt ', 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(streamed ? 0xffffffff : data.length, 40);
  return Buffer.concat([head, data]);
}

describe('Pocket TTS', () => {
  it('reads the WAV it returns, including a streamed one with no length', () => {
    const a = decodeWav(wav([0, 0.5, -0.5]));
    expect(a.sampleRate).toBe(24_000);
    expect(Array.from(a.samples).map((x) => Math.round(x * 10) / 10)).toEqual([0, 0.5, -0.5]);
    expect(decodeWav(wav([0.25, 0.25], 24_000, true)).samples.length).toBe(2);
  });

  it('asks the local server for the line in the chosen voice', async () => {
    const sent: Array<{ url: string; text: unknown; voice: unknown }> = [];
    const tts = createPocketTts({
      url: 'http://localhost:8765/',
      fetch: (async (url: string, init: RequestInit) => {
        const form = init.body as FormData;
        sent.push({ url, text: form.get('text'), voice: form.get('voice_url') });
        return new Response(new Uint8Array(wav([0.1, 0.2])), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(tts.handles?.('pocket:jane')).toBe(true);
    expect(tts.handles?.('pocket:nobody')).toBe(false);
    expect(tts.handles?.('af_heart')).toBe(false);
    const audio = await tts.synthesize('Hello there.', 'pocket:jane');
    expect(audio.samples.length).toBe(2);
    expect(sent).toEqual([{ url: 'http://localhost:8765/tts', text: 'Hello there.', voice: 'jane' }]);
  });
});
