import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createToneTts, TtsRateLimitedError, type TtsEngine } from '@thinkmade/ai';
import { schema } from '@thinkmade/db';
import { isGeminiVoice, voiceInfo } from '@thinkmade/shared';
import { runNextJob } from './index';
import { harmoniseSeriesVoices, seriesWithMixedVoices } from './harmonise';
import { makeWorld } from './testing/fixtures';

let world: Awaited<ReturnType<typeof makeWorld>> | undefined;
afterEach(async () => {
  await world?.handle.close();
  world = undefined;
});

/** Gemini's voices work for the first `takes` requests of the day, then the allowance is used up. */
function geminiThatRunsOut(takes: number, opts: { pocket?: boolean } = {}): TtsEngine & { geminiCalls: number; pocket: boolean } {
  const tone = createToneTts();
  const engine = {
    name: 'gemini+tone',
    sampleRate: tone.sampleRate,
    geminiCalls: 0,
    // Whether Pocket TTS is running.
    pocket: opts.pocket ?? true,
    handles: (v: string) => !v.startsWith('pocket:') || engine.pocket,
    synthesize: async (text: string, voice: string, o?: Parameters<TtsEngine['synthesize']>[2]) => {
      if (voice.startsWith('gemini:')) throw new TtsRateLimitedError('Gemini speech is rate limited (429); try again in 20000s.', 20_000_000);
      return tone.synthesize(text, voice, o);
    },
    synthesizeDialogue: async (lines: Array<{ text: string }>) => {
      engine.geminiCalls++;
      if (engine.geminiCalls > takes) throw new TtsRateLimitedError('Gemini speech is rate limited (429); try again in 20000s.', 20_000_000);
      return tone.synthesize(lines.map((l) => l.text).join(' '), 'af_heart');
    },
  };
  return engine;
}

const voicesByEpisode = async () =>
  (await world!.db.select().from(schema.episode).orderBy(schema.episode.number)).map((e) => Object.fromEntries((e.hosts ?? []).map((h) => [h.name, h.voice])));

describe('a host keeps the same voice in every episode', () => {
  it('records earlier episodes again with the stand-ins when the natural voices run out part-way through', async () => {
    world = await makeWorld();
    world.deps.tts = geminiThatRunsOut(2);
    await world.enqueue('Why do teams miss deadlines?', { episodes: 3, speakerFormat: 'two_hosts' });
    expect(await runNextJob(world.deps)).toBe(true);
    const eps = await world.db.select().from(schema.episode).orderBy(schema.episode.number);
    expect(eps.map((e) => e.status)).toEqual(['ready', 'ready', 'ready']);
    const voices = await voicesByEpisode();
    // Every episode: the same names with the same voices, and none of them Gemini's (which ran out).
    expect(voices[1]).toEqual(voices[0]);
    expect(voices[2]).toEqual(voices[0]);
    expect(Object.values(voices[0]!).some(isGeminiVoice)).toBe(false);
    // The re-recorded episode has a new audio file, and it exists.
    expect(eps[0]!.version).toBeGreaterThan(1);
    expect(await world.storage.head(eps[0]!.audioKey!)).not.toBeNull();
    expect(await seriesWithMixedVoices(world.deps)).toEqual([]);
  }, 180_000);

  it('keeps every episode in the natural voices when the allowance lasts', async () => {
    world = await makeWorld();
    world.deps.tts = geminiThatRunsOut(1000);
    await world.enqueue('Why do teams miss deadlines?', { episodes: 2, speakerFormat: 'two_hosts' });
    await runNextJob(world.deps);
    const voices = await voicesByEpisode();
    expect(voices[1]).toEqual(voices[0]);
    expect(Object.values(voices[0]!).every(isGeminiVoice)).toBe(true);
  }, 180_000);

  it('puts right podcasts made before this fix, episode by episode', async () => {
    world = await makeWorld();
    world.deps.tts = geminiThatRunsOut(2);
    await world.enqueue('Why do teams miss deadlines?', { episodes: 3, speakerFormat: 'two_hosts' });
    await runNextJob(world.deps);
    // As an older podcast was left: episode 1 still in Gemini's voices.
    const [job] = await world.db.select().from(schema.generationJob);
    const state = job!.state as { hosts: Array<{ id: string; name: string; voice: string }> };
    const [first] = await world.db.select().from(schema.episode).where(eq(schema.episode.number, 1));
    await world.db.update(schema.episode).set({ hosts: first!.hosts!.map((h) => ({ ...h, voice: state.hosts.find((s) => s.id === h.id)!.voice })) }).where(eq(schema.episode.id, first!.id));
    expect(await seriesWithMixedVoices(world.deps)).toEqual([first!.seriesId]);
    expect(await harmoniseSeriesVoices(world.deps, first!.seriesId)).toBe(1);
    const voices = await voicesByEpisode();
    expect(voices[0]).toEqual(voices[1]);
    expect(await seriesWithMixedVoices(world.deps)).toEqual([]);
  }, 180_000);

  it('moves a podcast from the older stand-ins to Pocket voices, every episode at once', async () => {
    world = await makeWorld();
    const tts = geminiThatRunsOut(2, { pocket: false });
    world.deps.tts = tts;
    await world.enqueue('Why do teams miss deadlines?', { episodes: 3, speakerFormat: 'two_hosts' });
    await runNextJob(world.deps);
    const before = await voicesByEpisode();
    expect(Object.values(before[0]!).some((v) => v.startsWith('pocket:'))).toBe(false);
    expect(before[1]).toEqual(before[0]);
    // Pocket TTS starts running: the podcast moves to its voices, all episodes together.
    tts.pocket = true;
    const [ep] = await world.db.select().from(schema.episode);
    expect(await seriesWithMixedVoices(world.deps)).toEqual([ep!.seriesId]);
    expect(await harmoniseSeriesVoices(world.deps, ep!.seriesId)).toBe(3);
    const after = await voicesByEpisode();
    expect(Object.values(after[0]!).every((v) => v.startsWith('pocket:'))).toBe(true);
    expect(after[1]).toEqual(after[0]);
    expect(after[2]).toEqual(after[0]);
    // Each host keeps their gender.
    for (const [name, v] of Object.entries(after[0]!)) expect(voiceInfo(v)!.gender).toBe(voiceInfo(before[0]![name]!)!.gender);
    expect(await seriesWithMixedVoices(world.deps)).toEqual([]);
  }, 240_000);

  it('never chooses Pocket voices while Pocket TTS is not running', async () => {
    world = await makeWorld();
    world.deps.tts = geminiThatRunsOut(1, { pocket: false });
    await world.enqueue('Why do teams miss deadlines?', { episodes: 2, speakerFormat: 'two_hosts' });
    await runNextJob(world.deps);
    const voices = await voicesByEpisode();
    expect(Object.values(voices[0]!).some((v) => v.startsWith('pocket:') || isGeminiVoice(v))).toBe(false);
    expect(voices[1]).toEqual(voices[0]);
  }, 180_000);

  it('finishes moving a podcast on a later run when one run stops at its limit', async () => {
    world = await makeWorld();
    const tts = geminiThatRunsOut(2, { pocket: false });
    world.deps.tts = tts;
    await world.enqueue('Why do teams miss deadlines?', { episodes: 3, speakerFormat: 'two_hosts' });
    await runNextJob(world.deps);
    tts.pocket = true;
    const [ep] = await world.db.select().from(schema.episode);
    // The first run stops after two episodes.
    expect(await harmoniseSeriesVoices(world.deps, ep!.seriesId, { limit: 2 })).toBe(2);
    const partway = await voicesByEpisode();
    expect(partway[2]).not.toEqual(partway[0]);
    // The podcast is still waiting, and the next run finishes it.
    expect(await seriesWithMixedVoices(world.deps)).toEqual([ep!.seriesId]);
    expect(await harmoniseSeriesVoices(world.deps, ep!.seriesId, { limit: 2 })).toBe(1);
    const after = await voicesByEpisode();
    expect(after[1]).toEqual(after[0]);
    expect(after[2]).toEqual(after[0]);
    expect(Object.values(after[0]!).every((v) => v.startsWith('pocket:'))).toBe(true);
    expect(await seriesWithMixedVoices(world.deps)).toEqual([]);
  }, 240_000);
});
