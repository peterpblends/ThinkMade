/**
 * Turns written English into the way people say it, before a line is voiced: "it is" becomes "it's", "do not"
 * becomes "don't", and essay connectors at the start of a sentence ("Furthermore,", "However,") become the words
 * people actually use ("And", "But"). Words in quotation marks (a book or scripture being quoted) are left exactly
 * as written, and so is a word that ends a sentence ("That's what it is.").
 */
export function spokenStyle(text: string): string {
  // Only the parts outside quotation marks change.
  return text
    .split(/("[^"]*"|“[^”]*”)/)
    .map((part, i) => (i % 2 === 1 ? part : speak(part)))
    .join('');
}

const keepCase = (from: string, to: string) => (from[0] === from[0]!.toUpperCase() ? to[0]!.toUpperCase() + to.slice(1) : to);

/** Subject and verb pairs people run together, when another word follows ("it is a" but not "it is."). */
const BEFORE_WORD: Array<[RegExp, string]> = [
  [/\b(it|that|there|here|what|who|where|how|he|she) is(?=\s+[A-Za-z])/gi, "$1's"],
  [/\bI am(?=\s+[A-Za-z])/g, "I'm"],
  [/\b(you|we|they) are(?=\s+[A-Za-z])/gi, "$1're"],
  // ("will not" and "would not" become "won't" and "wouldn't" below, not "she'll not".)
  [/\b(I|you|we|they|it|that|he|she) will(?=\s+(?!not\b)[A-Za-z])/gi, "$1'll"],
  [/\b(I|you|we|they|he|she) would(?=\s+(?!not\b)[A-Za-z])/gi, "$1'd"],
  // "I have" only before a past participle or adverb ("I've seen", "I've never"), never "I've a question".
  [/\b(I|you|we|they) have(?=\s+(?:been|got|gotten|seen|done|had|heard|read|learned|learnt|noticed|found|made|never|always|just|already|ever|spent|tried|written|met|lost|come|gone|known|thought|said|told)\b)/gi, "$1've"],
  [/\blet us(?=\s+[A-Za-z])/gi, "let's"],
];

const NEGATIONS: Array<[RegExp, string]> = [
  [/\bcan ?not\b/gi, "can't"],
  [/\bwill not\b/gi, "won't"],
  [/\b(do|does|did|is|are|was|were|would|should|could|have|has|had|must) not\b/gi, "$1n't"],
];

/** Essay connectors at the start of a sentence, and what a person says instead. */
const CONNECTORS: Array<[RegExp, string]> = [
  [/\b(?:Furthermore|Moreover|In addition|Additionally),\s+/g, 'And '],
  [/\b(?:Therefore|Thus|Hence|Consequently|As a result|In conclusion|In summary|To summarize|To summarise),\s+/g, 'So '],
  [/\bHowever,\s+/g, 'But '],
  [/\b(?:Nevertheless|Nonetheless),\s+/g, 'Still, '],
  [/\bFirstly,\s+/g, 'First, '],
  [/\bSecondly,\s+/g, 'Second, '],
  [/\bThirdly,\s+/g, 'Third, '],
  [/\b(?:Indeed|Certainly|Undoubtedly|Essentially|Ultimately),\s+/g, ''],
];

/** Textbook words, and what people say instead. */
const PLAIN: Array<[RegExp, string]> = [
  [/\bin order to\b/gi, 'to'],
  [/\bprior to\b/gi, 'before'],
  [/\butili[sz]e\b/gi, 'use'],
  [/\butili[sz]es\b/gi, 'uses'],
  [/\butili[sz]ed\b/gi, 'used'],
  [/\butili[sz]ing\b/gi, 'using'],
  [/\bcommence\b/gi, 'start'],
  [/\bin regards? to\b/gi, 'about'],
];

function speak(text: string): string {
  let out = text;
  for (const [re, to] of PLAIN) out = out.replace(re, (m: string) => keepCase(m, to));
  for (const [re, to] of BEFORE_WORD) out = out.replace(re, (m: string, ...g: unknown[]) => keepCase(m, typeof g[0] === 'string' && to.includes('$1') ? to.replace('$1', g[0]) : to));
  for (const [re, to] of NEGATIONS) out = out.replace(re, (m: string, ...g: unknown[]) => keepCase(m, typeof g[0] === 'string' && to.includes('$1') ? to.replace('$1', g[0]) : to));
  // Connectors only where a sentence starts; the next word keeps its own case unless it now starts the sentence.
  for (const [re, to] of CONNECTORS) {
    out = out.replace(new RegExp(`(^|[.!?…]\\s+)${re.source}([A-Za-z])?`, 'g'), (_m: string, start: string, next?: string) => {
      if (!to) return `${start}${next ? next.toUpperCase() : ''}`;
      return `${start}${to}${next ?? ''}`;
    });
  }
  return out;
}
