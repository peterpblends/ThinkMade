/**
 * Numbers written the way a person says them, for English speech: "1975" as "nineteen seventy-five", "$4.5 million"
 * as "four point five million dollars", "21st" as "twenty-first", "3–5" as "three to five". Speech engines read
 * digits unevenly (some spell "1975" out as "one thousand nine hundred..."), so the script is made speakable first.
 */
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES: Array<[number, string]> = [
  [1e12, 'trillion'],
  [1e9, 'billion'],
  [1e6, 'million'],
  [1e3, 'thousand'],
];

function under100(n: number): string {
  if (n < 20) return ONES[n]!;
  const t = TENS[Math.floor(n / 10)]!;
  return n % 10 ? `${t}-${ONES[n % 10]}` : t;
}

function under1000(n: number): string {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  if (!h) return under100(rest);
  return rest ? `${ONES[h]} hundred ${under100(rest)}` : `${ONES[h]} hundred`;
}

/** A whole number in words ("one thousand two hundred"). */
export function numberWords(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n >= 1e15 || !Number.isInteger(n)) return String(n);
  if (n < 1000) return under1000(n);
  const parts: string[] = [];
  let rest = n;
  for (const [size, name] of SCALES) {
    if (rest >= size) {
      parts.push(`${under1000(Math.floor(rest / size))} ${name}`);
      rest %= size;
    }
  }
  if (rest) parts.push(under1000(rest));
  return parts.join(' ');
}

/** A year the way it is said: "nineteen seventy-five", "two thousand eight", "twenty fifteen", "nineteen hundred". */
export function yearWords(y: number): string {
  if (y >= 2000 && y < 2010) return numberWords(y);
  const hi = Math.floor(y / 100);
  const lo = y % 100;
  if (lo === 0) return `${under100(hi)} hundred`;
  return `${under100(hi)} ${lo < 10 ? `oh ${ONES[lo]}` : under100(lo)}`;
}

const ORDINAL_WORD: Record<string, string> = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
/** "twenty-one" → "twenty-first". */
export function ordinalWords(n: number): string {
  const words = numberWords(n);
  const m = words.match(/^(.*?)([a-z]+)$/)!;
  const last = m[2]!;
  const ord = ORDINAL_WORD[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return m[1] + ord;
}

/** A decimal ("4.5") in words: "four point five". */
function decimalWords(text: string): string {
  const [whole, frac] = text.split('.');
  return frac ? `${numberWords(Number(whole))} point ${[...frac].map((d) => ONES[Number(d)]).join(' ')}` : numberWords(Number(whole));
}

const CURRENCY: Record<string, [string, string, string, string]> = {
  $: ['dollar', 'dollars', 'cent', 'cents'],
  '£': ['pound', 'pounds', 'penny', 'pence'],
  '€': ['euro', 'euros', 'cent', 'cents'],
};

function money(symbol: string, amount: string, scale?: string): string {
  const [one, many, sub, subs] = CURRENCY[symbol]!;
  if (scale) return `${decimalWords(amount)} ${scale.toLowerCase()} ${many}`;
  const [whole, cents] = amount.split('.');
  const w = Number(whole);
  const main = `${numberWords(w)} ${w === 1 ? one : many}`;
  if (!cents || Number(cents) === 0) return main;
  const c = Number(cents.padEnd(2, '0').slice(0, 2));
  return `${w ? `${main} and ` : ''}${numberWords(c)} ${c === 1 ? sub : subs}`;
}

/** Spells out the numbers in an English line for speech. Times ("9:30"), versions ("2.0.1") and codes are left alone. */
export function speakNumbers(text: string): string {
  return (
    text
      // Money: $4.5 million, $1,200, £3.50, €20.
      .replace(/([$£€])\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s?(million|billion|trillion|thousand)\b)?/gi, (_m, sym: string, amount: string, scale?: string) => money(sym, amount.replace(/,/g, ''), scale))
      // 1,200,000: a count, never a year.
      .replace(/\b\d{1,3}(?:,\d{3})+\b(?!\.\d)/g, (m) => numberWords(Number(m.replace(/,/g, ''))))
      // Ranges: 3-5, 1990–1995.
      .replace(/\b(\d+)\s?[–-]\s?(\d+)\b(?![.:]\d)/g, (_m, a: string, b: string) => `${a} to ${b}`)
      // Decades: the 1990s.
      .replace(/\b(1[1-9]|20)(\d)0s\b/g, (_m, c: string, d: string) => {
        const y = yearWords(Number(`${c}${d}0`));
        return y.endsWith('hundred') ? `${y}s` : y.replace(/ty$/, 'ties').replace(/ten$/, 'tens');
      })
      // Ordinals: 1st, 22nd, 103rd, 4th.
      .replace(/\b(\d+)(st|nd|rd|th)\b/gi, (_m, n: string) => ordinalWords(Number(n)))
      // Years: four digits from 1100 to 2099 standing alone.
      .replace(/(?<![\d.,:])\b(1[1-9]\d\d|20\d\d)\b(?![.,:]?\d)/g, (_m, y: string) => yearWords(Number(y)))
      // Decimals and whole numbers (not times, versions or parts of codes).
      .replace(/(?<![\d.:/\w])(\d+\.\d+|\d+)(?![\d:/]|\.\d|\w)/g, (m) => (m.includes('.') ? decimalWords(m) : m.length > 15 ? m : numberWords(Number(m))))
  );
}
