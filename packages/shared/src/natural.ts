/**
 * Turns text a language model wrote into plain, natural writing, as a person would type it: no markdown
 * (asterisks, underscores, heading marks, backticks, rules), no bullet dashes, no long dashes used as pauses,
 * and ordinary hyphens. Line breaks and numbered steps are kept, so lists still read as lists.
 */
export function naturalText(input: string): string {
  if (!input) return input;
  let s = input
    .replace(/\r\n?/g, '\n')
    // Non-breaking and other special hyphens read as ordinary ones.
    .replace(/[‐‑‒⁃]/g, '-')
    .replace(/ /g, ' ');

  s = s
    .split('\n')
    .map((line) => {
      // Rules and code fences carry nothing worth reading.
      if (/^\s*([-*_=])(\s*\1){2,}\s*$/.test(line) || /^\s*```/.test(line)) return '';
      return (
        line
          // Headings become ordinary lines.
          .replace(/^\s{0,3}#{1,6}\s+/, '')
          // Quote marks at the start of a line.
          .replace(/^\s*>\s?/, '')
          // Bullet markers: the item stays on its own line, without the symbol.
          .replace(/^(\s*)[-*+•●▪◦‣]\s+/, '$1')
          // Bold and italic markers around words.
          .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
          .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, '$1$2')
          .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1$2')
          // Inline code.
          .replace(/`([^`\n]+)`/g, '$1')
          // Links: the words, then the address.
          .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 ($2)')
          // Any asterisk left over is noise (a multiplication between numbers is kept).
          .replace(/(?<!\d\s?)\*+(?!\s?\d)/g, '')
          // A long dash used as a pause reads better as a comma.
          .replace(/\s*[—―]\s*/g, ', ')
          .replace(/(\S)\s+[-–]\s+(?=\S)/g, (m, a: string) => (/\d/.test(a) ? m : `${a}, `))
          .replace(/,\s*([,.!?;:])/g, '$1')
          .replace(/^\s*,\s*/, '')
          .replace(/[ \t]+$/g, '')
      );
    })
    .join('\n');

  return s.replace(/\n{3,}/g, '\n\n').trim();
}
