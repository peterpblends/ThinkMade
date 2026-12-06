import { describe, expect, it } from 'vitest';
import { cleanTranscript, mergePhrases } from './transcript';

describe('cleanTranscript', () => {
  it('removes a phrase Whisper looped', () => {
    expect(cleanTranscript('I want to I want to I want to learn about dating with faith.')).toBe('I want to learn about dating with faith.');
    expect(cleanTranscript('How do I stay patient? How do I stay patient? How do I stay patient?')).toBe('How do I stay patient?');
    expect(cleanTranscript('so so so what do I do')).toBe('so what do I do');
  });

  it('keeps words said twice on purpose, and normal speech', () => {
    expect(cleanTranscript('It was very, very hard.')).toBe('It was very, very hard.');
    expect(cleanTranscript('I want a podcast about Ruth and Boaz and what they teach about waiting.')).toBe('I want a podcast about Ruth and Boaz and what they teach about waiting.');
  });

  it('drops the lines Whisper "hears" in silence', () => {
    expect(cleanTranscript('Thank you.')).toBe('');
    expect(cleanTranscript('Thanks for watching!')).toBe('');
    expect(cleanTranscript('Help me plan a podcast about leadership. Thank you.')).toBe('Help me plan a podcast about leadership.');
  });
});

describe('mergePhrases', () => {
  it("doesn't repeat what Chrome on Android reports again with each phrase", () => {
    expect(mergePhrases(['I want', 'I want to learn', 'I want to learn about dating with faith'])).toBe('I want to learn about dating with faith');
  });

  it('says an overlap once, and keeps separate phrases', () => {
    expect(mergePhrases(['help me think about', 'think about my career change'])).toBe('help me think about my career change');
    expect(mergePhrases(['I said no', 'no way'])).toBe('I said no no way');
    expect(mergePhrases(['Tell me about Ruth.', 'And how Boaz noticed her.'])).toBe('Tell me about Ruth. And how Boaz noticed her.');
  });
});
