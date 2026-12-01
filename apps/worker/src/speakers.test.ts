import { describe, expect, it } from 'vitest';
import { fixSpeakers, scriptChecks, selfAddressed } from './quality';

const hosts = [
  { id: 'A', name: 'Vivian' },
  { id: 'B', name: 'David Cole' },
];
const line = (speaker: string, text: string) => ({ speaker, text });

describe('every line is said by the person it belongs to', () => {
  it('spots a speaker calling out their own name', () => {
    expect(selfAddressed(line('A', 'What do you think, Vivian?'), hosts)).toBe(true);
    expect(selfAddressed(line('A', 'Vivian, tell them about Ruth.'), hosts)).toBe(true);
    expect(selfAddressed(line('B', 'Thanks, David. That helps.'), hosts)).toBe(true);
    // Not calling out: an introduction, the other person's name, a quote, or a possessive.
    expect(selfAddressed(line('A', "Hi, I'm Vivian, and welcome."), hosts)).toBe(false);
    expect(selfAddressed(line('A', 'What do you think, David?'), hosts)).toBe(false);
    expect(selfAddressed(line('A', 'She wrote, "Vivian, slow down," and I did.'), hosts)).toBe(false);
    expect(selfAddressed(line('A', "That was Vivian's first lesson."), hosts)).toBe(false);
  });

  it('gives a line back to the other person when its speaker calls out their own name', () => {
    const { sections, moved } = fixSpeakers([[line('A', 'Ruth stayed with Naomi.'), line('A', 'Why do you think she stayed, Vivian?'), line('A', 'Loyalty, mostly.')]], hosts);
    expect(sections[0]!.map((x) => x.speaker)).toEqual(['A', 'B', 'A']);
    expect(moved).toBe(1);
  });

  it("gives a reply to the other person when it follows the speaker's own line", () => {
    const { sections } = fixSpeakers([[line('B', 'Boaz noticed her before she noticed him.'), line('B', 'Wait, really?'), line('B', 'Really. It is in chapter two.')]], hosts);
    expect(sections[0]!.map((x) => x.speaker)).toEqual(['B', 'A', 'B']);
  });

  it('leaves a normal conversation alone, and never guesses with three people', () => {
    const talk = [line('A', 'So, David, where do we start?'), line('B', 'With patience, Vivian.'), line('A', 'Exactly.')];
    expect(fixSpeakers([talk], hosts).moved).toBe(0);
    const three = [...hosts, { id: 'C', name: 'Sarah' }];
    expect(fixSpeakers([[line('C', 'Thanks, Sarah.')]], three).moved).toBe(0);
    expect(scriptChecks([[line('C', 'Thanks, Sarah, that was kind.')]], { targetWords: 5, format: 'group', hostIds: ['A', 'B', 'C'], hosts: three }).map((p) => p.code)).toContain('wrong_speaker');
  });
});
