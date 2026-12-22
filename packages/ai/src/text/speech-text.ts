import { speakNumbers } from './numbers';
/**
 * Turns a script line into text a speech engine reads naturally: no markdown or bracketed directions,
 * symbols and common abbreviations spelled out, and dashes turned into the pauses a speaker would make.
 * Scripts are asked to write for the ear; this catches what slips through.
 */
/** Delivery cues a natural-voice engine performs (a laugh, a sigh, a beat) rather than reads. */
export const PERFORMED_CUES = ['laughs', 'chuckles', 'sighs', 'short pause', 'pause'] as const;
const CUE = new RegExp(`\\[(${PERFORMED_CUES.join('|')})\\]`, 'gi');

export function toSpeechText(text: string, language = 'en', opts: { keepCues?: boolean } = {}): string {
  // Cues the engine can perform are kept (as placeholders while the rest is cleaned); all others go.
  const cues: string[] = [];
  const marked = opts.keepCues ? text.replace(CUE, (_m, c: string) => `\u0001${cues.push(c.toLowerCase()) - 1}\u0002`) : text;
  const cleaned = marked
    // Markdown emphasis, headings and stage directions are never spoken.
    .replace(/[*_#`]+/g, '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:laughs?|pause|music|sighs?|chuckles?|risas?|rires?|pausa|musique|música)[^)]*\)/gi, ' ');
  // English abbreviations are spelled out; in other languages the speech engine reads them itself.
  const words =
    language === 'en'
      ? cleaned
          .replace(/\be\.g\.,?/gi, 'for example,')
          .replace(/\bi\.e\.,?/gi, 'that is,')
          .replace(/\betc\./gi, 'and so on')
          .replace(/\bvs\.?(?=\s)/gi, 'versus')
          .replace(/(\d)\s*%/g, '$1 percent')
          .replace(/\s&\s/g, ' and ')
          // Numbers as a person says them ("nineteen seventy-five", "four point five million dollars").
          .split(/(\u0001\d+\u0002)/)
          .map((part) => (part.startsWith('\u0001') ? part : speakNumbers(part)))
          .join('')
      : cleaned;
  return (
    words
      // A dash or ellipsis is a breath. Most engines read it best as a comma; a conversation engine (one that performs
      // cues) performs a broken-off thought or trailing pause itself, so there they stay ("It's not that— well...").
      .replace(/\s*[—–]\s*/g, opts.keepCues ? '\u0003 ' : ', ')
      .replace(/\s+-\s+/g, opts.keepCues ? '\u0003 ' : ', ')
      .replace(/\.{3,}|…/g, opts.keepCues ? '\u0004 ' : ', ')
      // Tidy what the replacements leave behind.
      .replace(/,\s*([,.!?])/g, '$1')
      .replace(/\s+([,.!?;:])/g, '$1')
      .replace(/^[\s,]+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\u0001(\d+)\u0002/g, (_m, i: string) => `[${cues[Number(i)]}]`)
      .replace(/\u0003\s*/g, '— ')
      .replace(/\u0004\s*/g, '... ')
      .replace(/^(?:— |\.\.\. )+/, '')
      .trim()
  );
}
