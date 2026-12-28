import { describe, expect, it } from 'vitest';
import { repairScript, scriptChecks, uncastLines, wrongIdentities } from './quality';

const hosts = [
  { id: 'A', name: 'Vivian' },
  { id: 'B', name: 'David' },
];
const line = (speaker: string, text: string) => ({ speaker, text });

describe('repairScript: the show opens once, closes once, and never repeats itself', () => {
  it('removes a welcome and re-introduction in a later section, keeping the rest of the line', () => {
    const sections = [
      [line('A', 'What if dating started with a question about character? Welcome to Dating with Scripture. I\'m Vivian.'), line('B', "And I'm David.")],
      [line('A', "Welcome back to Dating with Scripture, I'm Vivian. So, about patience on a first date."), line('B', 'Patience is underrated when everything moves so fast.')],
    ];
    const { sections: out, removed } = repairScript(sections, { totalSections: 3 });
    expect(out[0]![0]!.text).toContain('Welcome to Dating with Scripture');
    expect(out[0]![1]!.text).toBe("And I'm David.");
    expect(out[1]![0]!.text).toBe('So, about patience on a first date.');
    expect(removed).toHaveLength(1);
  });

  it('removes a second opening even inside the first section (a continuation that started the show again)', () => {
    const sections = [[line('A', 'Welcome to the show. I\'m Vivian.'), line('A', 'Ruth and Boaz is a story about kindness first.'), line('A', "Hi everyone, I'm Vivian, and welcome to the show.")]];
    const { sections: out } = repairScript(sections, { totalSections: 1 });
    expect(out[0]!.map((x) => x.text)).toEqual(["Welcome to the show. I'm Vivian.", 'Ruth and Boaz is a story about kindness first.']);
  });

  it('removes a sign-off before the last section but keeps it at the end', () => {
    const sections = [
      [line('A', 'That is the first idea. Thanks for listening, see you next time.')],
      [line('A', 'Here is the last idea. Thanks for listening, and see you next time.')],
    ];
    const { sections: out } = repairScript(sections, { totalSections: 2 });
    expect(out[0]![0]!.text).toBe('That is the first idea.');
    expect(out[1]![0]!.text).toContain('Thanks for listening');
  });

  it('removes wrapping up before the end, so the episode never sounds finished and then carries on', () => {
    const sections = [
      [line('A', 'Patience is the first idea. Before we wrap up, I want to leave you with one question to carry into your week. What would change if you waited?')],
      [line('B', 'So, think about that as we wrap up this exploration on patience.'), line('A', 'Now, the second idea is honesty.')],
      [line('A', 'Honesty builds trust.'), line('B', 'Before we go, here is one thing to try. Ask one honest question this week.'), line('A', 'Thanks for listening, see you next time.')],
    ];
    const { sections: out, removed } = repairScript(sections, { totalSections: 3 });
    expect(out[0]![0]!.text).toBe('Patience is the first idea. What would change if you waited?');
    expect(out[1]!.map((x) => x.text)).toEqual(['Now, the second idea is honesty.']);
    // The real ending stays.
    expect(out[2]!.map((x) => x.text).join(' ')).toContain('Before we go, here is one thing to try.');
    expect(out[2]!.at(-1)!.text).toContain('Thanks for listening');
    expect(removed).toHaveLength(2);
  });

  it('removes a goodbye in the middle of the last section, when the conversation goes on after it', () => {
    const last = [
      line('A', "That's all for today, thanks for listening."),
      ...Array.from({ length: 6 }, (_, i) => line(i % 2 ? 'A' : 'B', `Point ${i + 1} about kindness keeps the talk going.`)),
      line('A', 'Thanks for listening, see you next time.'),
    ];
    const { sections: out } = repairScript([last], { totalSections: 1 });
    expect(out[0]![0]!.text).toBe('Point 1 about kindness keeps the talk going.');
    expect(out[0]!.at(-1)!.text).toBe('Thanks for listening, see you next time.');
  });

  it("doesn't mistake everyday advice for wrapping up", () => {
    const sections = [
      [line('A', 'Before you go to bed, pray for the person you are dating. Before we go further, a story.'), line('B', 'As we end each date, we thank God for the time together.')],
      [line('A', 'Thanks for listening, see you next time.')],
    ];
    const { removed } = repairScript(sections, { totalSections: 2 });
    expect(removed).toEqual([]);
  });

  it('removes sentences repeated word for word', () => {
    const repeated = 'Love is patient and kind, and it keeps no record of wrongs at all.';
    const sections = [[line('A', repeated)], [line('B', `Right. ${repeated} That is the heart of it.`)]];
    const { sections: out } = repairScript(sections, { totalSections: 2 });
    expect(out[1]![0]!.text).toBe('Right. That is the heart of it.');
  });

  it("doesn't touch a normal conversation, or a guest welcomed by name", () => {
    const sections = [
      [line('A', "Welcome to Dating with Scripture. I'm Vivian, and today my guest is Sarah."), line('A', 'Welcome, Sarah.')],
      [line('B', 'So what did Ruth actually do next?'), line('A', 'She kept showing up, which is the whole point.')],
    ];
    const { removed } = repairScript(sections, { totalSections: 2 });
    expect(removed).toEqual([]);
  });
});

describe('speakers are only ever themselves', () => {
  it('finds lines written for someone who is not in the episode', () => {
    expect(uncastLines([line('A', 'She said yes.'), line('B', "I'm not sure I'm ready.")], ['A'])).toHaveLength(1);
  });

  it('finds a host acting out another person in the first person', () => {
    expect(wrongIdentities([line('B', "I'm Sarah, and I've been praying about this for months.")], hosts)).toEqual([{ speaker: 'David', claims: 'Sarah' }]);
    expect(wrongIdentities([line('A', "I'm Vivian, and this is David.")], hosts)).toEqual([]);
  });

  it('fails the automatic checks for both, so the section is rewritten instead of recorded', () => {
    const codes = scriptChecks([[line('A', 'A story about two people.'), line('B', "I'm Sarah, and I said no.")]], { targetWords: 10, format: 'single', hostIds: ['A'], hosts: [hosts[0]!] }).map((p) => p.code);
    expect(codes).toContain('uncast_speaker');
    const wrong = scriptChecks([[line('A', "I'm Sarah, and I said no to him.")]], { targetWords: 8, format: 'single', hostIds: ['A'], hosts: [hosts[0]!] }).map((p) => p.code);
    expect(wrong).toContain('wrong_identity');
  });

  it('flags a script that opens the show again in the middle', () => {
    const codes = scriptChecks([[line('A', 'Welcome to the show, everyone.')], [line('A', 'Welcome back to the show, everyone.')]], { targetWords: 10, format: 'single', hostIds: ['A'], hosts: [hosts[0]!] }).map((p) => p.code);
    expect(codes).toContain('reopening');
  });
});

describe('quoting someone is not speaking as them', () => {
  it('lets a host quote scripture or a person in the first person', () => {
    expect(wrongIdentities([line('A', 'Ruth says it plainly: "I am Ruth, your servant." That takes courage.')], hosts)).toEqual([]);
    expect(wrongIdentities([line('A', 'She wrote, “I’m Naomi’s daughter now.” Imagine that.')], hosts)).toEqual([]);
  });
});

describe('the ThinkMade intro and outro (when the administrator has them on)', () => {
  const opts = { targetWords: 10, format: 'single' as const, hostIds: ['A'], hosts: [hosts[0]!], brand: 'ThinkMade' };
  it('asks for the welcome and the goodbye when either is missing', () => {
    const codes = scriptChecks([[line('A', 'A story about Ruth and patience.')], [line('A', 'And that is where we stop.')]], opts).filter((p) => p.code === 'brand_missing');
    expect(codes.map((p) => p.section)).toEqual([1, 2]);
  });

  it('keeps both, even when the goodbye thanks the listener for joining', () => {
    const sections = [
      [line('A', "Hi, I'm Vivian, and welcome to ThinkMade. Welcome to Dating with Scripture."), line('A', 'Today, Ruth.')],
      [line('A', 'Ruth kept showing up.'), line('A', 'Thank you for joining us here at ThinkMade. Until next time.')],
    ];
    const { removed, sections: out } = repairScript(sections, { totalSections: 2, brand: 'ThinkMade' });
    expect(removed).toEqual([]);
    expect(out[1]!.at(-1)!.text).toContain('ThinkMade');
    expect(scriptChecks(sections, opts).filter((p) => p.code === 'brand_missing')).toEqual([]);
  });

  it('is not asked for when the switch is off', () => {
    expect(scriptChecks([[line('A', 'A story about Ruth and patience.')]], { ...opts, brand: undefined } as never).some((p) => p.code === 'brand_missing')).toBe(false);
  });
});
