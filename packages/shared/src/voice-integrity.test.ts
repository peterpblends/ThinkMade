import { describe, expect, it } from 'vitest';
import { fallbackVoices, verifyCast } from './hosts';
import { voiceInfo } from './settings';

describe('every person keeps their own voice, of their own gender', () => {
  it('gives each person in an episode a distinct stand-in, even when the allowed voices run out', () => {
    // Only one local female voice is allowed; two women are talking.
    const map = fallbackVoices(['gemini:Vindemiatrix', 'gemini:Sulafat'], { pool: ['gemini:Vindemiatrix', 'gemini:Sulafat', 'af_heart'] });
    const voices = [map['gemini:Vindemiatrix']!, map['gemini:Sulafat']!];
    expect(new Set(voices).size).toBe(2);
    for (const v of voices) expect(voiceInfo(v)!.gender).toBe('female');
  });

  it("never lets a stand-in kept from an earlier episode clash with someone else's in this one", () => {
    // Episode 3's guest was given af_bella; in this episode the host's own stand-in is af_bella too.
    const map = fallbackVoices(['gemini:Vindemiatrix', 'gemini:Sulafat'], { pool: ['af_heart', 'af_bella'], existing: { 'gemini:Vindemiatrix': 'af_bella', 'gemini:Sulafat': 'af_bella' } });
    expect(map['gemini:Vindemiatrix']).toBe('af_bella');
    expect(map['gemini:Sulafat']).not.toBe('af_bella');
    expect(voiceInfo(map['gemini:Sulafat']!)!.gender).toBe('female');
  });

  it("keeps a stand-in from someone else's own (non-Gemini) voice", () => {
    const map = fallbackVoices(['gemini:Vindemiatrix'], { pool: ['af_heart', 'af_bella'], others: ['af_heart'] });
    expect(map['gemini:Vindemiatrix']).not.toBe('af_heart');
  });

  it("catches a woman's name with a man's voice, even when the recorded gender was copied from that voice", () => {
    const { hosts, fixes } = verifyCast([{ id: 'A', name: 'Sarah', voice: 'gemini:Charon', gender: 'male' }], { pool: ['gemini:Charon', 'gemini:Sulafat', 'gemini:Kore'] });
    expect(fixes).toHaveLength(1);
    expect(voiceInfo(hosts[0]!.voice)!.gender).toBe('female');
  });
});
