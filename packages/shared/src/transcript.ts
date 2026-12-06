/**
 * Speech recognition repeats itself in two ways that must never reach the listener's text:
 * - Whisper, in silence or after a long pause, loops a phrase ("I want to I want to I want to…") or
 *   "hears" a stock line ("Thank you.", "Thanks for watching!").
 * - Some browsers (Chrome on Android) report each new phrase with everything said before it in the same
 *   breath, so joining the phrases repeats the start of the sentence again and again.
 */

const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, '');

/** Lines Whisper "hears" in near-silence; dropped when a transcript is nothing else, or ends with one. */
const PHANTOMS = [
  'thank you',
  'thank you very much',
  'thanks for watching',
  'thank you for watching',
  'thanks for listening',
  'please subscribe',
  'subscribe to my channel',
  'bye',
  'you',
];
const PHANTOM_END = new RegExp(`(?:^|[.!?…]\\s+)(?:${PHANTOMS.map((p) => p.replace(/ /g, '\\s+')).join('|')})[.!?…]*\\s*$`, 'i');

/**
 * Removes a phrase repeated back to back (a run of two or more words said twice or more in a row, or a single
 * word said three or more times), and a phantom line at the end. Everything else is kept exactly as heard.
 */
export function cleanTranscript(text: string): string {
  let out = text.replace(/\s+/g, ' ').trim();
  if (!out) return '';
  // A transcript that is only a phantom line is nothing.
  if (new RegExp(`^(?:${PHANTOMS.map((p) => p.replace(/ /g, '\\s+')).join('|')})[.!?…]*$`, 'i').test(out)) return '';
  let tokens = out.split(' ');
  let changed = true;
  while (changed) {
    changed = false;
    for (let n = Math.min(20, Math.floor(tokens.length / 2)); n >= 1 && !changed; n--) {
      for (let i = 0; i + 2 * n <= tokens.length; i++) {
        const same = (a: number, b: number) => {
          for (let k = 0; k < n; k++) if (norm(tokens[a + k]!) !== norm(tokens[b + k]!) || !norm(tokens[a + k]!)) return false;
          return true;
        };
        if (!same(i, i + n)) continue;
        // One word repeated twice is often meant ("very, very"); three times is a loop.
        if (n === 1 && !(i + 3 <= tokens.length && norm(tokens[i]!) === norm(tokens[i + 2] ?? ''))) continue;
        // Keep the first copy, with the punctuation the last one ended on.
        let j = i + n;
        while (j + n <= tokens.length && same(i, j)) j += n;
        const tail = tokens[j - 1]!;
        const ending = tail.match(/[.!?…,;:]+$/)?.[0] ?? '';
        const kept = tokens.slice(i, i + n);
        kept[n - 1] = kept[n - 1]!.replace(/[.!?…,;:]+$/, '') + ending;
        tokens = [...tokens.slice(0, i), ...kept, ...tokens.slice(j)];
        changed = true;
        break;
      }
    }
  }
  out = tokens.join(' ');
  // A phantom line tacked on at the end (after real words) goes too.
  out = out.replace(PHANTOM_END, (m) => (/^[.!?…]/.test(m) ? m[0]! : '')).trim();
  return out;
}

/**
 * Joins the phrases a browser recognised into one text. A phrase that repeats the words before it (as Chrome on
 * Android reports them) replaces them rather than being added again, and where one phrase starts with the end of
 * the one before, the overlap is said once.
 */
export function mergePhrases(phrases: readonly string[]): string {
  let acc: string[] = [];
  for (const raw of phrases) {
    const words = raw.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    if (!words.length) continue;
    const a = acc.map(norm);
    const b = words.map(norm);
    // The new phrase includes everything so far: it replaces it.
    if (a.length && b.length >= a.length && a.every((w, i) => w === b[i])) {
      acc = words;
      continue;
    }
    // Already said (the whole phrase is the end of what we have).
    if (b.length >= 2 && b.length <= a.length && b.every((w, i) => w === a[a.length - b.length + i])) continue;
    // The phrase starts with the end of what we have (two words or more, so a word said twice on purpose stays):
    // add only the new words.
    let overlap = 0;
    for (let k = Math.min(a.length, b.length); k >= 2; k--) {
      if (b.slice(0, k).every((w, i) => w === a[a.length - k + i])) {
        overlap = k;
        break;
      }
    }
    acc = [...acc, ...words.slice(overlap)];
  }
  return cleanTranscript(acc.join(' '));
}
