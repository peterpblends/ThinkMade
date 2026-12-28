import { countWords } from '@thinkmade/ai';

import { CRITERIA, genderOfName, type Criterion, type Judgement } from '@thinkmade/shared';

/** One host, a two-host conversation, or a group of three or four hosts. */
export type EpisodeFormat = 'single' | 'two_hosts' | 'group';
export { CRITERIA, CRITERIA_LABELS, judgementSchema, VALIDATE_TASK, type Criterion, type Judgement } from '@thinkmade/shared';

type Segment = { speaker: string; text: string };

export interface CheckProblem {
  code: 'too_short' | 'too_long' | 'announced_labels' | 'one_sided' | 'repetition' | 'unspeakable' | 'stock_phrases' | 'echo_openers' | 'monotone_turns' | 'monologue' | 'name_openers' | 'same_openers' | 'ai_mention' | 'uncast_speaker' | 'wrong_identity' | 'reopening' | 'brand_missing' | 'wrong_speaker';
  /** 1-based section number, or null for the whole script. */
  section: number | null;
  message: string;
}

/** Cues natural voices perform rather than read. */
const PERFORMED_CUE = /\[(laughs|chuckles|sighs|short pause|pause)\]/gi;

/**
 * Someone on the show calling themselves (or the show) AI, simulated or generated. The topic itself may be
 * AI; only self-reference counts.
 */
export const AI_SELF_REFERENCE =
  /\b(?:(?:i'?m|i am|we'?re|we are|as)\s+(?:an?\s+|just\s+an?\s+)?(?:ai|a\.i\.|artificial intelligence|language model|chatbot|bot|virtual (?:host|guest|voice))\b|(?:simulated|synthetic|ai[- ]generated|computer[- ]generated|generated|artificial)\s+(?:voice|host|guest|expert|founder|version|interview|co-?host|podcast|show|episode)s?\b|(?:this|our)\s+(?:podcast|show|episode|conversation)\s+(?:is|was)\s+(?:ai[- ]generated|generated|created by (?:an? )?ai|made by (?:an? )?ai)|(?:not|isn'?t|aren'?t|wasn'?t)\s+(?:a\s+)?real\s+(?:person|human|people|interview|conversation))/i;

/** Phrases that make a script sound generated rather than spoken. */
export const STOCK_PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bgreat question\b/i, '"great question"'],
  [/\bthat'?s a great point\b/i, '"that\'s a great point"'],
  [/\blet'?s dive (?:in|into|right in)\b/i, '"let\'s dive in"'],
  [/\bdive deep(?:er)? into\b/i, '"dive deep into"'],
  [/\bdelv(?:e|ing)\b/i, '"delve"'],
  [/\bin today'?s episode\b/i, '"in today\'s episode"'],
  [/\bbuckle up\b/i, '"buckle up"'],
  [/\bgame[- ]changer\b/i, '"game-changer"'],
  [/\bit'?s important to note\b/i, '"it\'s important to note"'],
  [/\bin conclusion\b/i, '"in conclusion"'],
  [/\bat the end of the day\b/i, '"at the end of the day"'],
  [/\bwithout further ado\b/i, '"without further ado"'],
  [/\bit'?s worth noting\b/i, '"it\'s worth noting"'],
  [/\blet'?s unpack\b/i, '"let\'s unpack"'],
  [/\btapestry\b/i, '"tapestry"'],
  [/\ba testament to\b/i, '"a testament to"'],
  [/\bnavigat(?:e|ing) the complexities\b/i, '"navigate the complexities"'],
  [/\bin today'?s fast[- ]paced world\b/i, '"in today\'s fast-paced world"'],
  [/\bi couldn'?t agree more\b/i, '"I couldn\'t agree more"'],
  [/\byou raise a (?:great|good|valid) point\b/i, '"you raise a great point"'],
];
const AGREEMENT_OPENER = /^\s*(?:exactly|absolutely|totally|right|yes|yeah|great|definitely|i agree|so true)\b[\s,.!—-]/i;

const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether a turn opens by calling another host by name ("Emma, …", "So Edwin, …", "Right, Emma. …"). */
export function addressesByName(seg: Segment, hosts: Array<{ id: string; name: string }>): boolean {
  // "I'm Emma." is an introduction, not calling out to Emma.
  const opening = seg.text.trim().split(/\s+/).slice(0, 5).join(' ').replace(/\b(?:i'?m|i am|this is|my name is)\s+\S+/gi, '');
  return hosts.some((h) => h.id !== seg.speaker && !!h.name && new RegExp(`(^|[\\s,])${escape(h.name)}\\s*[,.!?—-]`, 'i').test(opening));
}

/**
 * Finds a script whose lines were given to the wrong host from the start: a speaker introducing themself by
 * another host's name ("I'm Emma"), or being addressed by their own name ("Edwin, what do you think?" said by
 * Edwin). With clear evidence that two hosts' lines are swapped, returns the pair to swap back.
 */
export function swappedSpeakers(segments: Segment[], hosts: Array<{ id: string; name: string }>): [string, string] | null {
  if (hosts.length < 2) return null;
  const byId = new Map(hosts.map((h) => [h.id, h]));
  const votes = new Map<string, number>();
  let right = 0;
  const vote = (a: string, b: string) => {
    const key = [a, b].sort().join('|');
    votes.set(key, (votes.get(key) ?? 0) + 1);
  };
  for (const seg of segments) {
    const me = byId.get(seg.speaker);
    if (!me) continue;
    for (const other of hosts) {
      if (!other.name) continue;
      const n = escape(other.name);
      // Introducing themself.
      if (new RegExp(`\\b(?:i'?m|i am|this is|my name is|i'm your host,?)\\s+${n}\\b`, 'i').test(seg.text)) {
        if (other.id === me.id) right++;
        else vote(me.id, other.id);
      }
    }
    // Being called by their own name at the start of their own turn.
    if (me.name && new RegExp(`^\\s*(?:\\w+,?\\s+)?${escape(me.name)}\\s*[,!?]`, 'i').test(seg.text)) {
      const others = hosts.filter((h) => h.id !== me.id);
      if (others.length === 1) vote(me.id, others[0]!.id);
    }
    if (addressesByName(seg, hosts)) right++;
  }
  const [pair, n] = [...votes.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  if (n >= 2 && n > right) return pair.split('|') as [string, string];
  return null;
}

/**
 * Opening the show: welcoming listeners to it, "welcome back", "you're listening to", "I'm your host". Said
 * anywhere but the start of the episode, it sounds as if the podcast started again in the middle.
 */
export const SHOW_OPENING =
  /\b(?:welcome(?:\s+back)?\s+to\s+(?:the\s+(?:show|podcast|program|programme)|our\s+|this\s+|another\s+|episode\b|part\b)|welcome\s+back\b|welcome,?\s+(?:everyone|everybody|friends|listeners|folks|all)\b|(?:hello|hi|hey)(?:,|\s)\s*(?:everyone|everybody|friends|listeners|folks|there)\b|(?:you'?re|you are)\s+listening\s+to\b|i'?m\s+your\s+host\b|thanks?\s+(?:you\s+)?(?:so\s+much\s+)?for\s+(?:tuning\s+in|joining\s+(?:us|me))\b)/i;
const THANKS_FOR_COMING = /\bthanks?\s+(?:you\s+)?(?:so\s+much\s+)?for\s+(?:tuning\s+in|joining\s+(?:us|me))\b/i;
/** "Welcome to Dating with Scripture": a welcome to something with a name. */
const NAMED_WELCOME = /\b[Ww]elcome(?:\s+back)?\s+to\s+[A-Z]/;
const isShowOpening = (sentence: string) => SHOW_OPENING.test(sentence) || NAMED_WELCOME.test(sentence);
/** Closing the show: said before the last section, the episode sounds as if it ended early. */
export const SHOW_CLOSING =
  /\b(?:thanks?\s+(?:you\s+)?(?:so\s+much\s+)?for\s+listening|until\s+next\s+time|see\s+you\s+(?:next\s+(?:time|week|episode)|then|soon)|that'?s\s+(?:all|it)\s+for\s+(?:today|this\s+(?:episode|week))|catch\s+you\s+(?:next\s+time|later)|signing\s+off|take\s+care,?\s+everyone)\b/i;
/**
 * Starting to wrap up ("as we wrap up", "before we go", "I'll leave you with one question"): heard before the
 * end, the episode sounds as if it is finishing and then carries on.
 */
export const SHOW_WRAP_UP =
  /\b(?:(?:as|before)\s+we\s+wrap\b|(?:as|before)\s+we\s+(?:close|finish|end)(?:\s+(?:things\s+)?(?:up|out|off)\b|\s+(?:for\s+)?today\b|\s+this\s+(?:episode|conversation|one)\b|\s*[,.])|before\s+we\s+(?:go|head\s+(?:out|off)|sign\s+off)\b(?!\s+(?:further|deeper|on|into|through|back|over|any|too|to)\b)|before\s+you\s+go\s*[,.!]|(?:leave|send)\s+you\s+(?:off\s+)?with\b|(?:that|which)\s+brings\s+us\s+to\s+(?:the\s+)?(?:end|close)\b|as\s+we\s+come\s+to\s+(?:a|the)\s+close|in\s+closing\b|to\s+wrap\s+(?:things|this|it|everything)\s+up|wrap(?:ping)?\s+(?:things\s+)?up\s+(?:for\s+)?today)/i;
/** A speaker introducing themself by name ("I'm Emma", "my name is Emma"). */
const SELF_INTRO = /\b(?:[Ii]'?m|[Ii]\s+am|[Mm]y\s+name\s+is)\s+([A-Z][a-z'’-]+)\b/g;

const sentencesOf = (text: string) => text.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*\s*|$)/g)?.map((x) => x) ?? [text];
const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The names a speaker introduces themself by in a line. */
function selfIntroductions(text: string): string[] {
  // Words in quotation marks are someone being quoted ("I am Ruth, your servant"), not the speaker.
  const own = text.replace(/"[^"]*"|“[^”]*”/g, ' ');
  return [...own.matchAll(SELF_INTRO)].map((m) => m[1]!).filter((n) => genderOfName(n) !== null);
}

/**
 * Puts right, without a model, what must never reach the audio: the show being opened again after the start
 * (a welcome, "welcome back", a host introducing themself again), closed before the last section, and sentences
 * repeated word for word. Only those sentences are removed; everything else is kept as written. Returns the
 * repaired sections and what was removed.
 */
export function repairScript<T extends Segment>(sections: T[][], opts: { totalSections: number; brand?: string }): { sections: T[][]; removed: string[] } {
  const removed: string[] = [];
  const seen = new Set<string>();
  let opened = false;
  const introduced = new Set<string>();
  const out = sections.map((segs, si) => {
    const last = si === opts.totalSections - 1;
    return segs
      .map((seg, k) => {
        const kept: string[] = [];
        for (const sentence of sentencesOf(seg.text)) {
          const n = norm(sentence);
          // The show opens once, near the start of the first section, and closes at the end of the last.
          const early = si === 0 && k < 8;
          const closingTurns = last && k >= segs.length - 4;
          const branded = !!opts.brand && sentence.toLowerCase().includes(opts.brand.toLowerCase());
          // "Thanks for joining us" at the very end is a goodbye, not a welcome.
          const opening = isShowOpening(sentence) && !(closingTurns && THANKS_FOR_COMING.test(sentence));
          if ((early || closingTurns) && branded) {
            // The ThinkMade welcome and goodbye always stay (when the administrator has them on), alongside the
            // show's own welcome.
            kept.push(sentence);
            continue;
          }
          const intros = selfIntroductions(sentence).map((x) => `${seg.speaker}:${x.toLowerCase()}`);
          const reintro = intros.some((x) => introduced.has(x)) || (intros.length > 0 && !early);
          if ((opening && (opened || !early)) || reintro) {
            removed.push(sentence.trim());
            continue;
          }
          // A goodbye belongs only in the last few turns, and wrapping up only towards the end of the last
          // section: anywhere else the episode sounds as if it ended and then started again.
          const goodbye = SHOW_CLOSING.test(sentence) && !closingTurns;
          const wrapUp = SHOW_WRAP_UP.test(sentence) && !(last && k >= Math.min(segs.length - 8, Math.floor(segs.length / 2)));
          if (goodbye || wrapUp) {
            removed.push(sentence.trim());
            continue;
          }
          if (n.split(' ').length >= 8 && seen.has(n)) {
            removed.push(sentence.trim());
            continue;
          }
          if (opening) opened = true;
          for (const x of intros) introduced.add(x);
          if (n.split(' ').length >= 8) seen.add(n);
          kept.push(sentence);
        }
        return { ...seg, text: kept.join('').trim() };
      })
      .filter((seg) => seg.text.length > 0);
  });
  return { sections: out, removed };
}

/** Lines given to someone who isn't in this episode, e.g. a character in a story acted out in their own voice. */
export function uncastLines(segments: Segment[], hostIds: string[]): Segment[] {
  return segments.filter((s) => !hostIds.includes(s.speaker));
}

/**
 * A speaker introducing themself as someone else: a host acting out a character ("I'm Sarah, and I…"), or a
 * line written for the wrong person. Heard in the host's voice, it sounds like a different person in the wrong
 * voice, so it never goes out.
 */
export function wrongIdentities(segments: Segment[], hosts: Array<{ id: string; name: string }>): Array<{ speaker: string; claims: string }> {
  const out: Array<{ speaker: string; claims: string }> = [];
  for (const seg of segments) {
    const me = hosts.find((h) => h.id === seg.speaker);
    if (!me) continue;
    const mine = new Set(me.name.toLowerCase().split(/\s+/));
    for (const claimed of selfIntroductions(seg.text)) {
      if (!mine.has(claimed.toLowerCase())) out.push({ speaker: me.name, claims: claimed });
    }
  }
  return out;
}

/** Words in quotation marks: someone being quoted, not the speaker talking. */
const withoutQuotes = (text: string) => text.replace(/"[^"]*"|“[^”]*”/g, ' ');

/**
 * A speaker calling out their own name ("What do you think, Vivian?" said by Vivian, "Vivian, tell them…"):
 * the line was written for someone else. An introduction ("I'm Vivian") is not calling out.
 */
export function selfAddressed(seg: Segment, hosts: Array<{ id: string; name: string }>): boolean {
  const me = hosts.find((h) => h.id === seg.speaker);
  const first = me?.name.trim().split(/\s+/)[0];
  if (!first) return false;
  const n = escape(first);
  const text = withoutQuotes(seg.text).replace(new RegExp(`\\b(?:i'?m|i am|my name is|this is|it'?s)\\s+${n}\\b`, 'gi'), ' ');
  return new RegExp(`(?:^|[.!?…]\\s+|,\\s*|\\b(?:hey|so|okay|ok|well|right|thanks|thank you|and|but)\\s+)${n}\\s*[,?!]|,\\s*${n}\\s*(?:[.?!…](?:\\s|$)|$)`, 'i').test(text);
}

/** Replies no one makes to their own words: surprise, or agreeing with what they just said themselves. */
const REACTION = /^\s*(?:wait,?\s+(?:really|what)\??|really\??|no way[.!]?|huh[.!?]?|wow[.!]?|oh,?\s+wow[.!]?|exactly[.!]?|absolutely[.!]?|totally[.!]?|i agree[.!]?)\s*$/i;

/**
 * Puts lines back with the person who says them, in an episode with two people: a line in which the speaker calls
 * out their own name, and a reply ("Wait, really?", "Exactly.") straight after the same person's own line, belong to
 * the other person. With three or more people it can't be known whose they are, so nothing is moved (the checks
 * send the section back for rewriting instead). Returns the sections and how many lines moved.
 */
export function fixSpeakers<T extends Segment>(sections: T[][], hosts: Array<{ id: string; name: string }>): { sections: T[][]; moved: number } {
  if (hosts.length !== 2) return { sections, moved: 0 };
  const other = (id: string) => hosts.find((h) => h.id !== id)!.id;
  let moved = 0;
  const out = sections.map((segs) => {
    const fixed: T[] = [];
    for (const seg of segs) {
      const prev = fixed.at(-1);
      const selfReply = !!prev && prev.speaker === seg.speaker && REACTION.test(seg.text);
      if ((selfAddressed(seg, hosts) && !hosts.some((h) => h.id !== seg.speaker && new RegExp(`\\b${escape(h.name.split(/\s+/)[0]!)}\\b`, 'i').test(withoutQuotes(seg.text)))) || selfReply) {
        moved++;
        fixed.push({ ...seg, speaker: other(seg.speaker) });
      } else fixed.push(seg);
    }
    return fixed;
  });
  return { sections: out, moved };
}

/** Fast deterministic checks that do not need a model. */
export function scriptChecks(sections: Segment[][], opts: { targetWords: number; format: EpisodeFormat; hostIds?: string[]; hosts?: Array<{ id: string; name: string }>; cues?: boolean; brand?: string }): CheckProblem[] {
  const problems: CheckProblem[] = [];
  const all = sections.flat();
  const total = all.reduce((n, s) => n + countWords(s.text), 0);
  if (total < opts.targetWords * 0.75) {
    problems.push({ code: 'too_short', section: null, message: `The script has ${total} words; about ${opts.targetWords} are needed for the requested length.` });
  }
  if (total > opts.targetWords * 1.4) {
    problems.push({ code: 'too_long', section: null, message: `The script has ${total} words; about ${opts.targetWords} are needed for the requested length.` });
  }
  sections.forEach((segs, i) => {
    const text = segs.map((s) => s.text).join(' ');
    const stock = STOCK_PHRASES.filter(([re]) => re.test(text)).map(([, label]) => label);
    if (stock.length) {
      problems.push({ code: 'stock_phrases', section: i + 1, message: `Sounds scripted: avoid stock phrases (${stock.slice(0, 4).join(', ')}).` });
    }
    if (opts.format !== 'single' && segs.length >= 6) {
      // Constant agreement ("Exactly.", "Absolutely!", "Right,") makes hosts sound like they're reading.
      const echo = segs.filter((x) => AGREEMENT_OPENER.test(x.text)).length;
      if (echo / segs.length > 0.3) problems.push({ code: 'echo_openers', section: i + 1, message: 'Too many turns open by agreeing ("Exactly", "Right", "Absolutely"). React to the actual point, and disagree or ask where it fits.' });
      const long = segs.find((x) => countWords(x.text) > 230);
      if (long) problems.push({ code: 'monologue', section: i + 1, message: 'One turn runs on for too long; break it up with the other host reacting, questioning or adding a story.' });
    }
    if (/(^|[.!?]\s+|\n)\s*(thinking|seeing|doing)\s*[:—-]/i.test(text) || /\b(the|our) (thinking|seeing|doing) (part|section|stage)\b/i.test(text)) {
      problems.push({ code: 'announced_labels', section: i + 1, message: 'Thinking, Seeing or Doing is announced as a label instead of woven into the conversation.' });
    }
    if (opts.format !== 'single' && segs.length >= 4 && opts.hosts?.length) {
      // Calling the other host by name at the start of a turn, again and again, sounds scripted.
      const named = segs.filter((x) => addressesByName(x, opts.hosts!)).length;
      if (named > Math.max(3, segs.length * 0.25)) {
        problems.push({ code: 'name_openers', section: i + 1, message: `Hosts address each other by name in ${named} of ${segs.length} turns. Keep names for natural moments (a welcome, bringing someone in, thanks); most turns should just respond to what was said.` });
      }
    }
    if (segs.length >= 8) {
      // The same opening word for many turns ("So…", "And…", "Well…") makes the talk sound mechanical.
      const firsts = segs.map((x) => (x.text.trim().match(/^[A-Za-z']+/)?.[0] ?? '').toLowerCase()).filter(Boolean);
      const counts = new Map<string, number>();
      for (const w of firsts) counts.set(w, (counts.get(w) ?? 0) + 1);
      const [word, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
      if (n / segs.length > 0.35 && !['i', 'the', 'a'].includes(word)) {
        problems.push({ code: 'same_openers', section: i + 1, message: `${n} of ${segs.length} turns start with "${word}". Vary how turns open: react, ask, push back, or pick up the thread mid-thought.` });
      }
    }
    const ai = segs.find((x) => AI_SELF_REFERENCE.test(x.text));
    if (ai) {
      problems.push({ code: 'ai_mention', section: i + 1, message: `Someone talks about being AI or simulated ("${ai.text.match(AI_SELF_REFERENCE)![0]}"). Everyone is simply the person described: never mention or hint at AI, simulation or generated voices.` });
    }
    // Natural voices perform a few cues ([laughs], [short pause]); any other direction would be read aloud.
    const directions = opts.cues ? text.replace(PERFORMED_CUE, '') : text;
    if (/(\*\*|__|#{1,6}\s|\[[^\]]*(music|laughs|pause|sound)[^\]]*\]|\((music|laughs|pause|sound)[^)]*\)|\*[^*]*(music|plays|laughs)[^*]*\*)/i.test(directions)) {
      problems.push({ code: 'unspeakable', section: i + 1, message: 'Contains markdown or stage directions that would be read aloud.' });
    }
  });
  if (opts.format !== 'single') {
    // Every host needs a real share: at least 15% of the words with two hosts, 10% with three, 7.5% with four.
    const ids = opts.hostIds ?? ['A', 'B'];
    const quiet = ids.filter((id) => all.filter((s) => s.speaker === id).reduce((n, s) => n + countWords(s.text), 0) < (total * 0.3) / ids.length);
    if (quiet.length) problems.push({ code: 'one_sided', section: null, message: `Every host needs a real share of the conversation; host ${quiet.join(' and ')} barely speaks.` });
  }
  if (opts.format !== 'single' && all.length >= 10) {
    // Paragraph after paragraph of the same length reads like alternating essays, not a conversation.
    const lens = all.map((x) => countWords(x.text));
    const mean = lens.reduce((a, b) => a + b, 0) / lens.length;
    const sd = Math.sqrt(lens.reduce((a, b) => a + (b - mean) ** 2, 0) / lens.length);
    if (mean > 0 && sd / mean < 0.3) {
      problems.push({ code: 'monotone_turns', section: null, message: 'Every turn is about the same length, like alternating paragraphs. Mix quick reactions and questions with longer stories.' });
    }
  }
  if (opts.hostIds?.length) {
    const uncast = uncastLines(all, opts.hostIds);
    if (uncast.length) {
      const section = sections.findIndex((segs) => uncastLines(segs, opts.hostIds!).length > 0) + 1;
      problems.push({ code: 'uncast_speaker', section, message: `${uncast.length} line(s) are written for speaker ${[...new Set(uncast.map((x) => x.speaker))].join(', ')}, who isn't in this episode. Only ${opts.hostIds.join(', ')} speak; tell any other person's words in the hosts' own narration ("she told him…"), never as their own lines.` });
    }
  }
  if (opts.hosts && opts.hosts.length > 1) {
    sections.forEach((segs, i) => {
      const self = segs.find((x) => selfAddressed(x, opts.hosts!));
      if (self) problems.push({ code: 'wrong_speaker', section: i + 1, message: `A line is written for the wrong person: ${opts.hosts!.find((h) => h.id === self.speaker)?.name ?? self.speaker} calls out their own name ("${self.text.slice(0, 60)}"). Give every line to the person who actually says it.` });
    });
  }
  if (opts.hosts?.length) {
    sections.forEach((segs, i) => {
      const wrong = wrongIdentities(segs, opts.hosts!);
      if (wrong.length) problems.push({ code: 'wrong_identity', section: i + 1, message: `${wrong[0]!.speaker} introduces themself as "${wrong[0]!.claims}". Every speaker is only ever themself: tell other people's words in narration, never in the first person as them.` });
    });
  }
  if (opts.brand && sections.length) {
    const says = (segs: Segment[]) => segs.some((x) => x.text.toLowerCase().includes(opts.brand!.toLowerCase()));
    if (!says(sections[0]!.slice(0, 8))) problems.push({ code: 'brand_missing', section: 1, message: `The opening doesn't mention ${opts.brand}: as part of the welcome, a host says the listener is on ${opts.brand} (e.g. "welcome to ${opts.brand}"), in their own words.` });
    if (!says(sections.at(-1)!.slice(-4))) problems.push({ code: 'brand_missing', section: sections.length, message: `The close doesn't mention ${opts.brand}: as part of the goodbye, a host thanks the listener for listening to ${opts.brand}, in their own words.` });
  }
  const repaired = repairScript(sections, { totalSections: sections.length, ...(opts.brand ? { brand: opts.brand } : {}) });
  if (repaired.removed.length) {
    const section = sections.findIndex((segs, i) => segs.map((x) => x.text).join(' ') !== (repaired.sections[i] ?? []).map((x) => x.text).join(' ')) + 1;
    problems.push({ code: 'reopening', section: section || null, message: 'The show is welcomed, introduced or closed again in the middle, or sentences are repeated: open the show only at the start of the first section, close it only in the last, and never repeat a sentence.' });
  }
  const sentences = all.flatMap((s) => s.text.split(/(?<=[.!?])\s+/)).map((x) => x.trim().toLowerCase()).filter((x) => countWords(x) >= 6);
  if (sentences.length >= 6) {
    const counts = new Map<string, number>();
    for (const x of sentences) counts.set(x, (counts.get(x) ?? 0) + 1);
    const repeated = [...counts.values()].filter((n) => n > 1).reduce((a, n) => a + n - 1, 0);
    if (repeated / sentences.length > 0.25) problems.push({ code: 'repetition', section: null, message: 'Many sentences are repeated word for word.' });
  }
  return problems;
}

/** Groups consecutive sections into review windows that each stay under the word budget. */
export function judgeWindows(sectionWords: number[], maxWords: number): number[][] {
  const windows: number[][] = [];
  let current: number[] = [];
  let n = 0;
  sectionWords.forEach((w, i) => {
    if (current.length && n + w > maxWords) {
      windows.push(current);
      current = [];
      n = 0;
    }
    current.push(i);
    n += w;
  });
  if (current.length) windows.push(current);
  return windows;
}

const COVERAGE: Criterion[] = ['model', 'thinking', 'seeing', 'doing'];

/** Coverage can come from any window (best score); quality must hold everywhere (worst score). */
export function aggregateJudgements(js: Judgement[]): Judgement {
  const scores = Object.fromEntries(
    CRITERIA.map((c) => [c, COVERAGE.includes(c) ? Math.max(...js.map((j) => j.scores[c])) : Math.min(...js.map((j) => j.scores[c]))]),
  ) as Judgement['scores'];
  return {
    scores,
    problems: js.flatMap((j) => j.problems),
    sectionsToRevise: [...new Set(js.flatMap((j) => j.sectionsToRevise))].sort((a, b) => a - b),
    revisionNotes: js.map((j) => j.revisionNotes).filter(Boolean).join(' '),
  };
}

export function failingCriteria(scores: Judgement['scores'], minScore: number): Criterion[] {
  return CRITERIA.filter((c) => scores[c] < minScore);
}
