import { describe, expect, it } from 'vitest';
import { repetitionNotes, repetitionReport } from './repetition';

/** A natural two-host conversation, about 600 words, with no more repetition than real talk has. */
const NATURAL = [
  [
    { speaker: 'A', text: "Welcome back. Today we're looking at why smart teams still make poor decisions under pressure, and what you can do about it on a Monday morning." },
    { speaker: 'B', text: 'I like that framing, because most advice on this assumes you have a quiet hour to think. Nobody has a quiet hour.' },
    { speaker: 'A', text: 'Right. So picture a product manager I worked with. Launch is in two days, a bug report lands, and the whole room turns to her.' },
    { speaker: 'B', text: 'And she has maybe ten minutes before the engineers start guessing what she wants.' },
    { speaker: 'A', text: 'Exactly that. What struck me was how she handled it. She asked one question first: what would we regret more, shipping late or shipping broken?' },
    { speaker: 'B', text: "That's a regret test. Jeff Bezos wrote about something similar, imagining yourself at eighty and asking which choice you'd wish you had made." },
  ],
  [
    { speaker: 'A', text: 'Here is where it gets interesting, though. Pressure narrows attention. Psychologists call it tunnel vision, and it is useful when a car swerves at you.' },
    { speaker: 'B', text: 'Less useful when the problem has six moving parts and a budget attached.' },
    { speaker: 'A', text: 'So the practical move is to widen the frame on purpose. Write down two options you are not considering. Even silly ones.' },
    { speaker: 'B', text: 'I tried that last week, actually. A supplier missed a delivery, and my first instinct was to switch suppliers. Forcing two other options made me notice we could split the order.' },
    { speaker: 'A', text: 'Which cost less than either extreme.' },
    { speaker: 'B', text: "Far less. And it took three minutes. That's the part people underestimate: widening the frame is quick." },
    { speaker: 'A', text: 'Another tool worth stealing is the pre-mortem. Before you commit, imagine it is six months later and the decision failed. Why did it fail?' },
    { speaker: 'B', text: 'Gary Klein came up with that one. It gives the quiet person in the meeting permission to voice the worry they were sitting on.' },
  ],
  [
    { speaker: 'A', text: 'So if you remember one thing from today, make it this: when the clock is loud, slow down for two minutes, not twenty.' },
    { speaker: 'B', text: 'Ask the regret question, list two options you skipped, and run a quick pre-mortem. Then decide and move.' },
    { speaker: 'A', text: 'Try it on the next small decision this week, so it feels familiar when the big one shows up.' },
    { speaker: 'B', text: "Thanks for listening. We'll see you next time." },
  ],
];

describe('repetitionReport', () => {
  it('passes a natural conversation', () => {
    const report = repetitionReport(NATURAL, { hostNames: ['Maya', 'Leo'] });
    expect(report.findings).toEqual([]);
    expect(report.failed).toBe(false);
  });

  it('catches a phrase said again and again, sentences said twice, and verbal tics', () => {
    const tic = (t: string) => ({ speaker: 'A', text: `You know what, ${t}` });
    const sections = [
      [
        tic('the key takeaway here is to slow down before you decide anything important.'),
        { speaker: 'B', text: 'You know what, I think the key takeaway here is to listen to the quiet person in the room.' },
        tic('the key takeaway here is that pressure narrows what you can see.'),
        { speaker: 'B', text: 'Pressure narrows what you can see, and that is exactly why teams miss obvious options.' },
      ],
      [
        tic('the key takeaway here is to write down two options you would never pick.'),
        { speaker: 'B', text: 'Pressure narrows what you can see, and that is exactly why teams miss obvious options.' },
        tic('teams that practise small decisions handle the big ones with far more calm and clarity.'),
        { speaker: 'B', text: 'You know what, teams that practise small decisions handle the big ones with far more calm and clarity overall.' },
        tic('it really is that simple when you think about how people actually behave at work every day.'),
      ],
    ];
    const report = repetitionReport(sections);
    const kinds = new Set(report.findings.map((f) => f.kind));
    expect(kinds).toContain('repeated_phrase');
    expect(kinds).toContain('repeated_sentence');
    expect(kinds).toContain('verbal_tic');
    expect(report.findings.find((f) => f.kind === 'repeated_phrase' && f.text.includes('key takeaway here'))?.count).toBeGreaterThanOrEqual(3);
    expect(report.failed).toBe(true);
    const notes = repetitionNotes(report);
    expect(notes.join(' ')).toMatch(/key takeaway here.*times/);
    expect(notes.every((n) => /section/.test(n) || /vocabulary/.test(n))).toBe(true);
  });

  it('catches lines lifted from an earlier episode of the same podcast', () => {
    const earlier = 'Remember that the map is not the territory, and every model leaves something important out of the picture.';
    const sections = [[...NATURAL[0]!, { speaker: 'A', text: 'As we said before, every model leaves something important out of the picture, so check it against reality.' }]];
    const report = repetitionReport(sections, { earlierEpisodes: [earlier] });
    expect(report.findings.some((f) => f.kind === 'from_earlier_episode' && f.text.includes('leaves something important out'))).toBe(true);
  });

  it('lets an episode quote what an earlier one quoted', () => {
    const earlier = 'Psalm 119 puts it this way: “Your word is a lamp to my feet and a light to my path.” That image stays with me.';
    const sections = [[...NATURAL[0]!, { speaker: 'A', text: 'I keep coming back to “Your word is a lamp to my feet and a light to my path” when the next step is unclear.' }]];
    const report = repetitionReport(sections, { earlierEpisodes: [earlier] });
    expect(report.findings.some((f) => f.kind === 'from_earlier_episode')).toBe(false);
  });

  it('notices a word leaned on far too often', () => {
    const sections = [
      Array.from({ length: 12 }, (_, i) => ({
        speaker: i % 2 ? 'B' : 'A',
        text: `Leverage matters here because leverage changes outcome number ${i + 1} for anyone willing to plan carefully and act early in the quarter.`,
      })),
    ];
    const report = repetitionReport(sections);
    expect(report.findings.some((f) => f.kind === 'overused_word' && f.text === 'leverage')).toBe(true);
  });
});

describe("the scripted test model's podcasts", () => {
  it('pass the strict repetition check at any length, so tests with the quality editor on finish', async () => {
    const { fakeResponder } = await import('./testing/fake-responder');
    const script = (total: number, i: number) =>
      JSON.parse(fakeResponder([{ role: 'system', content: 'STAGE: script' }, { role: 'user', content: 'INPUT:' + JSON.stringify({ targetWords: total, format: 'two_hosts', section: { heading: `Part ${i}` } }) }] as never)).segments;
    for (const total of [150, 900, 2500]) {
      const sections = [0, 1, 2].map((i) => script(total, i));
      const earlier = [0, 1].map((i) => script(total, i).map((s: { text: string }) => s.text).join(' '));
      const report = repetitionReport(sections, { hostNames: [], earlierEpisodes: earlier });
      expect(report.findings, `${total} words`).toEqual([]);
    }
  });
});

describe('the episode subject', () => {
  it("is not repetition: an episode about opportunity cost may say so, but a stock phrase around it still counts", () => {
    const lines = [
      'Opportunity cost is what you give up when you choose.',
      'So the opportunity cost of the new hire was the product launch they delayed by a quarter.',
      'Every choice has an opportunity cost, even saying yes to coffee with a colleague.',
      'Think of the cost of delay as the opportunity cost of waiting.',
      'A bakery owner pays the cost of delay every morning the oven is broken.',
      'Her cost of delay was roughly four hundred dollars of bread each day.',
      'The cost of delay shrinks once you ship something small first.',
      'Name the opportunity cost before you sign anything with a supplier.',
      'A teacher weighing tutoring against coaching faces an opportunity cost in hours.',
      'Cost, cost, cost: you hear it because the whole idea is about what something really costs.',
    ];
    const segments = lines.map((text, i) => ({ speaker: (i % 2 ? 'B' : 'A') as 'A' | 'B', text }));
    const without = repetitionReport([segments]);
    expect(without.findings.some((f) => f.text.includes('cost'))).toBe(true);
    const withSubject = repetitionReport([segments], { keyTerms: ['Opportunity cost', 'Cost of delay'] });
    expect(withSubject.findings.filter((f) => f.text.includes('cost'))).toEqual([]);
  });
});
