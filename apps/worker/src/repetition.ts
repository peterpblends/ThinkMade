import { countWords } from '@thinkmade/ai';

type Segment = { speaker: string; text: string };

/** One kind of repetition, with the evidence a writer needs to fix it. */
export interface RepetitionFinding {
  kind: 'repeated_phrase' | 'repeated_sentence' | 'near_duplicate' | 'verbal_tic' | 'overused_word' | 'from_earlier_episode' | 'low_variety';
  /** The words repeated (or the word overused). */
  text: string;
  /** How many times it is said. */
  count: number;
  /** 1-based sections it appears in. */
  sections: number[];
  /** Serious enough on its own to send the script back. */
  severe: boolean;
}

export interface RepetitionReport {
  findings: RepetitionFinding[];
  /** 0 (none) upward: severe findings count 3, others 1. Higher is worse. */
  score: number;
  /** Fails the standard: any severe finding, or a pile of small ones. */
  failed: boolean;
  /** The distinct words over all the words in 100-word stretches (moving type-token ratio), 0 to 1. */
  variety: number;
}

/** Common words that make up most phrases: a phrase made only of these isn't a repeated idea. */
const FILLER = new Set(
  'a an the and or but so if then of to in on at for with from by as is are was were be been being it its it\'s this that these those there here i me my we our you your he she they them their his her what which who how why when where do does did not no yes just very really can could would should will i\'m you\'re we\'re that\'s there\'s don\'t isn\'t it\'ll i\'ve you\'ve about into out up down over than more most some any all one two like know think mean well right yeah oh okay ok'.split(
    ' ',
  ),
);

const words = (text: string): string[] => text.toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").match(/[a-z0-9']+/g) ?? [];
const sentencesOf = (text: string) => text.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
const key = (ws: string[]) => ws.join(' ');

/** Phrases of `n` words, each with where it appears. Phrases made only of filler words are left out. */
function phrases(sections: Segment[][], n: number, names: Set<string>) {
  const found = new Map<string, { count: number; sections: Set<number>; at: number[] }>();
  let position = 0;
  sections.forEach((segs, si) => {
    for (const seg of segs) {
      const ws = words(seg.text);
      for (let i = 0; i + n <= ws.length; i++) {
        const gram = ws.slice(i, i + n);
        if (gram.every((w) => FILLER.has(w) || names.has(w))) continue;
        const k = key(gram);
        const entry = found.get(k) ?? { count: 0, sections: new Set<number>(), at: [] };
        // The same words overlapping themselves ("very very very very") count once.
        if (entry.at.length && position + i - entry.at.at(-1)! < n) continue;
        entry.count++;
        entry.sections.add(si + 1);
        entry.at.push(position + i);
        found.set(k, entry);
      }
      position += ws.length + n;
    }
  });
  return found;
}

/** How alike two sentences are, by the words they share (0 to 1). */
function overlap(a: Set<string>, b: Set<string>) {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / Math.max(1, a.size, b.size);
}

/**
 * A strict look at repetition in a script: phrases said again and again, sentences repeated word for word or
 * nearly so, the same opening words turn after turn (verbal tics), a word leaned on too often, phrases lifted
 * from earlier episodes of the same podcast, and a small vocabulary overall. Listeners notice all of these.
 * `keyTerms` (the episode's subject) are left out, as host names are.
 */
export function repetitionReport(sections: Segment[][], opts: { hostNames?: string[]; earlierEpisodes?: string[]; keyTerms?: string[] } = {}): RepetitionReport {
  // Hosts' names, and the words of what the episode is about (its mental models, title and book): saying "opportunity
  // cost" or "the cost of delay" again and again is the subject, not a tic. A phrase still counts once it adds other words.
  const names = new Set([...(opts.hostNames ?? []), ...(opts.keyTerms ?? [])].flatMap((n) => words(n)));
  const all = sections.flat();
  const allWords = all.flatMap((s) => words(s.text));
  const total = allWords.length;
  const findings: RepetitionFinding[] = [];
  if (total < 50) return { findings, score: 0, failed: false, variety: 1 };
  // Longer episodes may say a phrase a little more often.
  const per1000 = Math.max(1, total / 1000);

  // Repeated phrases: the longest repeat wins, so "the most important thing" isn't also reported as "most important thing".
  const covered = new Set<string>();
  for (const n of [8, 6, 5, 4]) {
    const limit = n >= 6 ? 2 : Math.max(3, Math.ceil(1.5 * per1000));
    for (const [text, e] of phrases(sections, n, names)) {
      if (e.count < limit || [...covered].some((c) => c.includes(text))) continue;
      covered.add(text);
      findings.push({ kind: 'repeated_phrase', text, count: e.count, sections: [...e.sections].sort((a, b) => a - b), severe: n >= 6 || e.count >= limit + 2 });
    }
  }

  // Sentences said twice, and sentences that are nearly the same.
  const sentences = sections.flatMap((segs, si) => segs.flatMap((s) => sentencesOf(s.text).map((t) => ({ t, si: si + 1, ws: words(t) })))).filter((x) => x.ws.length >= 5);
  const exact = new Map<string, { count: number; sections: Set<number> }>();
  for (const s of sentences) {
    const k = key(s.ws);
    const e = exact.get(k) ?? { count: 0, sections: new Set<number>() };
    e.count++;
    e.sections.add(s.si);
    exact.set(k, e);
  }
  for (const [text, e] of exact) if (e.count > 1 && !covered.has(text)) findings.push({ kind: 'repeated_sentence', text, count: e.count, sections: [...e.sections].sort((a, b) => a - b), severe: true });
  const distinct = [...new Map(sentences.filter((s) => s.ws.length >= 8).map((s) => [key(s.ws), s])).values()];
  const sets = distinct.map((s) => new Set(s.ws.filter((w) => !FILLER.has(w))));
  let near = 0;
  for (let i = 0; i < distinct.length && near < 5; i++) {
    for (let j = i + 1; j < distinct.length; j++) {
      if (sets[i]!.size < 4 || sets[j]!.size < 4 || overlap(sets[i]!, sets[j]!) < 0.8) continue;
      findings.push({ kind: 'near_duplicate', text: `${distinct[i]!.t} / ${distinct[j]!.t}`, count: 2, sections: [...new Set([distinct[i]!.si, distinct[j]!.si])].sort((a, b) => a - b), severe: true });
      near++;
      break;
    }
  }

  // Verbal tics: the same two or three words opening many turns ("You know,", "Here's the thing", "I mean").
  if (all.length >= 8) {
    const openers = new Map<string, { count: number; sections: Set<number> }>();
    sections.forEach((segs, si) =>
      segs.forEach((s) => {
        const ws = words(s.text);
        for (const n of [3, 2]) {
          if (ws.length < n + 2) continue;
          const k = key(ws.slice(0, n));
          const e = openers.get(k) ?? { count: 0, sections: new Set<number>() };
          e.count++;
          e.sections.add(si + 1);
          openers.set(k, e);
        }
      }),
    );
    const turnLimit = Math.max(3, Math.ceil(all.length * 0.08));
    for (const [text, e] of [...openers].sort((a, b) => b[1].count - a[1].count)) {
      if (e.count < turnLimit || findings.some((f) => f.kind === 'verbal_tic' && f.text.startsWith(text))) continue;
      findings.push({ kind: 'verbal_tic', text, count: e.count, sections: [...e.sections].sort((a, b) => a - b), severe: e.count >= turnLimit * 2 });
    }
    // Any phrase of two or three words said far too often, wherever it falls ("you know", "the thing is").
    for (const n of [3, 2]) {
      for (const [text, e] of phrases(sections, n, names)) {
        const often = n === 2 ? 6 * per1000 : 4 * per1000;
        if (e.count < often || findings.some((f) => f.text.includes(text))) continue;
        findings.push({ kind: 'verbal_tic', text, count: e.count, sections: [...e.sections].sort((a, b) => a - b), severe: e.count >= often * 1.5 });
      }
    }
  }

  // A content word leaned on: more than 1.2% of all words (and at least 6 times).
  const counts = new Map<string, number>();
  for (const w of allWords) if (!FILLER.has(w) && !names.has(w) && w.length > 3) counts.set(w, (counts.get(w) ?? 0) + 1);
  for (const [w, n] of counts) {
    if (n >= 6 && n / total > 0.012) {
      const inSections = sections.map((segs, i) => (segs.some((s) => words(s.text).includes(w)) ? i + 1 : 0)).filter(Boolean);
      findings.push({ kind: 'overused_word', text: w, count: n, sections: inSections, severe: n / total > 0.02 });
    }
  }

  // Lines lifted from earlier episodes of the same podcast: six or more words in a row said again. A quotation
  // (a verse, a line from a book) may be quoted in more than one episode, so quoted words don't count.
  if (opts.earlierEpisodes?.length) {
    const before = new Set<string>();
    for (const t of opts.earlierEpisodes) {
      const ws = words(withoutQuotations(t));
      for (let i = 0; i + 6 <= ws.length; i++) {
        const gram = ws.slice(i, i + 6);
        if (!gram.every((w) => FILLER.has(w) || names.has(w))) before.add(key(gram));
      }
    }
    const lifted = new Map<string, Set<number>>();
    for (const [text, e] of phrases(sections, 6, names)) if (before.has(text)) lifted.set(text, e.sections);
    for (const [text, secs] of [...lifted].slice(0, 8)) findings.push({ kind: 'from_earlier_episode', text, count: 1, sections: [...secs].sort((a, b) => a - b), severe: lifted.size >= 3 });
  }

  // Vocabulary: the average share of distinct words in each 100-word stretch. Natural talk sits around 0.6.
  const window = 100;
  let sum = 0;
  let windows = 0;
  for (let i = 0; i + window <= total; i += 50) {
    sum += new Set(allWords.slice(i, i + window)).size / window;
    windows++;
  }
  const variety = windows ? sum / windows : 1;
  if (windows >= 3 && variety < 0.5) findings.push({ kind: 'low_variety', text: `${Math.round(variety * 100)} distinct words in every 100`, count: 0, sections: [], severe: variety < 0.45 });

  const score = findings.reduce((n, f) => n + (f.severe ? 3 : 1), 0);
  const failed = findings.some((f) => f.severe) || findings.length >= 5;
  return { findings, score, failed, variety };
}

/** The findings as notes a writer can act on, worst first. */
export function repetitionNotes(report: RepetitionReport, limit = 12): string[] {
  const label: Record<RepetitionFinding['kind'], (f: RepetitionFinding) => string> = {
    repeated_phrase: (f) => `The phrase "${f.text}" is said ${f.count} times`,
    repeated_sentence: (f) => `The sentence "${f.text}" is said ${f.count} times word for word`,
    near_duplicate: (f) => `Two sentences say nearly the same thing: "${f.text}"`,
    verbal_tic: (f) => `"${f.text}" is a verbal tic, used ${f.count} times`,
    overused_word: (f) => `The word "${f.text}" is used ${f.count} times`,
    from_earlier_episode: (f) => `"${f.text}" repeats a line from an earlier episode of this podcast`,
    low_variety: (f) => `The vocabulary is narrow (${f.text}); vary the wording`,
  };
  return [...report.findings]
    .sort((a, b) => Number(b.severe) - Number(a.severe) || b.count - a.count)
    .slice(0, limit)
    .map((f) => `${label[f.kind](f)}${f.sections.length ? ` (section${f.sections.length > 1 ? 's' : ''} ${f.sections.join(', ')})` : ''}.`);
}

/** Words in a script, for comparing drafts. */
export const scriptWords = (sections: Segment[][]) => sections.flat().reduce((n, s) => n + countWords(s.text), 0);

/** Text with its quotations (in straight or curly double quotes) taken out. */
export function withoutQuotations(text: string): string {
  return text.replace(/“[^”]{1,600}”|"[^"]{1,600}"/g, ' ');
}
