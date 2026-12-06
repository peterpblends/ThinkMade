import { describe, expect, it, vi } from 'vitest';
import { createOpenAiCompatibleStt, createStt } from './openai-compatible';

const reply = (text: string) => (async () => new Response(JSON.stringify({ text }), { status: 200 })) as unknown as typeof fetch;

describe('server transcription', () => {
  it("cleans Whisper's loops and the lines it hears in silence", async () => {
    const stt = createOpenAiCompatibleStt({ baseUrl: 'https://x', model: 'm', fetch: reply('I want to I want to I want to make a podcast about patience. Thank you.') });
    expect((await stt.transcribe(Buffer.from('a'), { filename: 'v.webm', contentType: 'audio/webm' })).text).toBe('I want to make a podcast about patience.');
    const silent = createOpenAiCompatibleStt({ baseUrl: 'https://x', model: 'm', fetch: reply('Thanks for watching!') });
    expect((await silent.transcribe(Buffer.from('a'), { filename: 'v.webm', contentType: 'audio/webm' })).text).toBe('');
  });

  it('uses the full Whisper model, which is more accurate than the turbo one', async () => {
    let model = '';
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => ((model = String((init.body as FormData).get('model'))), new Response('{"text":"hi"}')));
    try {
      const stt = createStt({ GROQ_API_KEY: 'k', NODE_ENV: 'production' });
      await stt!.transcribe(Buffer.from('a'), { filename: 'v.webm', contentType: 'audio/webm' });
      expect(model).toBe('whisper-large-v3');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
