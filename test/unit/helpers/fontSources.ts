// ADR-0018 clause 2: the renderer names no font outside the app bundle.

// The text of each <link> tag. A tag ends at the first `>` outside quotes and
// outside {…} expressions, counting nested braces, so title="a>b" or
// onLoad={() => { if (a > b) go(); }} does not end it early. A stray quote or
// brace leaves no such `>`, so the tag then ends at the first `>` after the
// earliest stray: an unclosed `{`, a `}` with no `{`, or for an unclosed quote
// the first quote of that kind since the last pair that closed cleanly. A stray
// quote pairs with a later one and leaves the last quote open, and the quote it
// pairs with opened a value, so a word character such as the `h` of
// href="https: follows it. A clean close is followed by any other character.
// Scanning from there keeps the quotes and braces already matched
// before it, and stops the tag running on into the file.
function linkTags(text: string): string[] {
  return Array.from(text.matchAll(/<link\b/gi), ({ index }) => text.slice(index, linkTagEnd(text, index)));
}

function linkTagEnd(text: string, start: number): number {
  let quote = '';
  const strayQuoteAt = new Map<string, number>();
  let depth = 0;
  let braceAt = -1;
  let unmatchedCloseAt = -1;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char !== quote) continue;
      quote = '';
      if (!/\w/.test(text.charAt(i + 1))) strayQuoteAt.delete(char);
    } else if (char === '"' || char === "'" || char === '`') {
      quote = char;
      if (!strayQuoteAt.has(char)) strayQuoteAt.set(char, i);
    } else if (char === '{') {
      if (depth++ === 0) braceAt = i;
    } else if (char === '}') {
      if (--depth < 0 && unmatchedCloseAt === -1) unmatchedCloseAt = i;
    } else if (char === '>' && depth === 0) return i;
  }
  const strays = [strayQuoteAt.get(quote) ?? -1, depth > 0 ? braceAt : -1, unmatchedCloseAt].filter((at) => at !== -1);
  if (strays.length === 0) return text.length;
  const end = text.indexOf('>', Math.min(...strays));
  return end === -1 ? text.length : end;
}

// A <link> that names a font file, a font host or `as="font"`, or any remote
// href, since a hosted stylesheet such as rsms.me/inter/inter.css can load a
// font without saying so. The href may be a JSX expression such as
// href={'https://…'}. The leading whitespace keeps data-href, xlink:href and
// :href from matching, since the browser fetches none of them.
const FONT_LINK = /font|\.(?:woff2?|ttf|otf|eot)\b|(?<=\s)href\s*=\s*\{?\s*['"`]?\s*(?:https?:|\/\/)/i;

const CHECKS: readonly { name: string; breaks: (text: string) => boolean }[] = [
  { name: '@import', breaks: (text) => /@import\b/i.test(text) },
  {
    name: '<link> to a font',
    breaks: (text) => linkTags(text).some((tag) => FONT_LINK.test(tag)),
  },
  { name: 'remote url()', breaks: (text) => /url\(\s*['"]?\s*(?:https?:|\/\/)/i.test(text) },
];

/** Names of the clause 2 rules that `text` breaks, in CHECKS order. */
export function remoteFontOffences(text: string): string[] {
  return CHECKS.filter(({ breaks }) => breaks(text)).map(({ name }) => name);
}
