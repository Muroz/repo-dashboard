// The one definition of a "literal style value" (ADR-0017 clause 3). The
// stylelint rule and test/unit/noInlineStyleLiterals.test.ts both use it, so
// stylesheets and StyleX or inline styles follow the same rule.

const CHECKED = new Set([
  'color',
  'background',
  'background-image',
  'fill',
  'stroke',
  'font',
  'font-family',
  'font-size',
  'line-height',
  'border-radius',
  'box-shadow',
  'text-shadow',
  'transition',
  'transition-duration',
  'animation',
  'animation-duration',
  'gap',
  'row-gap',
  'column-gap',
]);

// Longhands of the listed properties: margin-*, padding-*, every colour
// property (`background-color`, `border-*-color`, `outline-color`,
// `caret-color`, `accent-color`, `text-decoration-color`, `column-rule-color`
// and the rest) and the per-corner radii.
const CHECKED_PATTERNS = [
  /^margin(-[a-z]+)*$/,
  /^padding(-[a-z]+)*$/,
  /^-?[a-z][a-z-]*-color$/,
  /^border-(top|bottom|start|end)-(left|right|start|end)-radius$/,
];

// Shorthands that mix a colour with widths and styles. Only the colour must be
// a token: `border: 1px solid var(--color-border)` passes, `1px solid #ccc`
// fails.
const COLOUR_ONLY_PATTERNS = [
  /^border(-(top|right|bottom|left|block|inline)(-start|-end)?)?$/,
  /^outline$/,
  /^text-decoration$/,
  /^column-rule$/,
];

// What a colour-only shorthand may hold besides tokens: lengths, numbers and
// the width, line-style and decoration-line keywords.
const LENGTH = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?([a-z]+|%)?$/i;
const NON_COLOUR_KEYWORDS = new Set([
  'thin',
  'medium',
  'thick',
  'solid',
  'dashed',
  'dotted',
  'double',
  'groove',
  'ridge',
  'inset',
  'outset',
  'hidden',
  'wavy',
  'underline',
  'overline',
  'line-through',
  'from-font',
]);

// In these shorthands a bare word names a property, a keyframe or an easing
// keyword, not a colour or size.
const NAMES_ALLOWED = new Set(['transition', 'animation']);

const ALLOWED = new Set(['0', '100%', 'auto', 'inherit', 'currentcolor', 'none']);
const MATH_FUNCTIONS = new Set(['calc', 'min', 'max', 'clamp']);
const UNITLESS_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const IDENTIFIER = /^-?[a-z_][\w-]*$/i;
const TOKEN = /\s+|[,/*+]|\)|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|[^\s,/*+()"']*\(|[^\s,/*+()"']+/gy;

/** `paddingInlineStart` to `padding-inline-start`. */
export function toKebabCase(name) {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

const isColourOnly = (name) => COLOUR_ONLY_PATTERNS.some((pattern) => pattern.test(name));

export function isCheckedProperty(property) {
  const name = property.toLowerCase();
  return CHECKED.has(name) || CHECKED_PATTERNS.some((pattern) => pattern.test(name)) || isColourOnly(name);
}

/**
 * Returns the first literal in `value`, or `null` when every part is one of:
 * - `var(...)`;
 * - `0`, `100%`, `auto`, `inherit`, `currentColor` or `none`;
 * - a unitless number inside `calc()`, `min()`, `max()` or `clamp()`;
 * - in `transition` and `animation`, a bare name such as `opacity`, a keyframe
 *   name or `linear`;
 * - in `border`, `outline`, `text-decoration` and `column-rule` shorthands, a
 *   length, a number or a width, line-style or decoration-line keyword.
 */
export function findLiteral(property, value) {
  const prop = property.toLowerCase();
  const colourOnly = isColourOnly(prop);
  const text = value.replace(/!important\s*$/i, '').trim();
  if (text === '') return null;
  const stack = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const start = TOKEN.lastIndex;
    const match = TOKEN.exec(text);
    if (match === null || match[0] === '') return text.slice(start);
    const token = match[0];
    if (/^\s+$/.test(token) || token === ',' || token === '/' || token === '*' || token === '+') {
      continue;
    }
    if (token === ')') {
      stack.pop();
      continue;
    }
    if (token.endsWith('(')) {
      const fn = token.slice(0, -1).toLowerCase();
      if (fn !== 'var' && fn !== '' && !MATH_FUNCTIONS.has(fn)) return token;
      stack.push(fn);
      continue;
    }
    if (token.startsWith('"') || token.startsWith("'")) return token;
    if (ALLOWED.has(token.toLowerCase())) continue;
    if (token.startsWith('--')) {
      if (stack.at(-1) === 'var') continue;
      return token;
    }
    if (token === '-') continue;
    const inMath = stack.some((fn) => MATH_FUNCTIONS.has(fn));
    if (inMath && UNITLESS_NUMBER.test(token)) continue;
    if (NAMES_ALLOWED.has(prop) && IDENTIFIER.test(token)) continue;
    if (colourOnly && (LENGTH.test(token) || NON_COLOUR_KEYWORDS.has(token.toLowerCase()))) continue;
    return token;
  }
  return null;
}
