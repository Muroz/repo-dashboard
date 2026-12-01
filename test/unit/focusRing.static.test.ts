// ADR-0017 clause 7: no renderer rule removes the focus outline unless a
// `:focus-visible` rule for the same selector, or the same StyleX style object,
// draws the ring. The check tracks the two parts of an outline a rule can
// remove, its style (`none`) and its width (any zero length), and accepts a ring
// only if it turns each removed part back on. It runs per CSS selector and per
// style object, so one ringed control cannot cover a bare removal elsewhere in
// the file. e2e/focusRing.spec.ts checks the rings in the running app.

import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { rendererFiles } from './helpers/rendererFiles';

type OutlineProp = 'outline' | 'style' | 'width';
type Parts = { style: boolean; width: boolean };

const CSS_OUTLINE_PROPS: Record<string, OutlineProp> = { outline: 'outline', 'outline-style': 'style', 'outline-width': 'width' };
const TS_OUTLINE_PROPS: Record<string, OutlineProp> = { outline: 'outline', outlineStyle: 'style', outlineWidth: 'width' };
const STYLE_KEYWORDS = new Set(['auto', 'solid', 'dashed', 'dotted', 'double', 'groove', 'ridge', 'inset', 'outset']);

const NONE: Parts = { style: false, width: false };
const either = (a: Parts, b: Parts): Parts => ({ style: a.style || b.style, width: a.width || b.width });

/**
 * The top-level words of `value`. The shorthand takes its parts in any order, so
 * every word counts. A function call such as `rgb(0 0 0)` stays one word, so its
 * arguments never read as a zero width or a style keyword.
 */
function words(value: string): string[] {
  const list: string[] = [];
  let word = '';
  let depth = 0;
  for (const char of value.toLowerCase()) {
    if (char === '(') depth += 1;
    if (char === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && /[\s!]/.test(char)) {
      if (word) list.push(word);
      word = '';
    } else word += char;
  }
  if (word) list.push(word);
  return list;
}

const MATH = /^(calc|min|max|clamp)\((.*)\)$/;
/** A zero length, or a math function whose arguments are all zero lengths, such as `calc(0px)`. */
function isZero(word: string): boolean {
  const math = MATH.exec(word);
  if (math) {
    const args = (math[2] ?? '').split(/[\s,]+/).filter(Boolean);
    return args.length > 0 && args.every(isZero);
  }
  return /^[+-]?(\d+\.?\d*|\.\d+)[a-z]*$/.test(word) && Number.parseFloat(word) === 0;
}
// `initial` and `unset` set the style to `none`. `revert`, `revert-layer` and
// `inherit` bring back an outline from elsewhere, such as the browser's own
// `:focus-visible` ring, so the check leaves them alone.
const RESETS = new Set(['initial', 'unset']);
const KEEPS = new Set(['inherit', 'revert', 'revert-layer']);
const hidesStyle = (list: string[]) => list.includes('none') || list.some((word) => RESETS.has(word));

/**
 * The outline parts that `value` turns off. `none`, `initial` and `unset` turn
 * the style off. A shorthand with no style keyword and no `inherit`, `revert` or
 * `revert-layer` also sets the style to `none`. The check can't tell whether a
 * `var()` word in a shorthand holds the style, so for such a shorthand it skips
 * that last rule and still checks the removal words and the width.
 */
function removedBy(prop: OutlineProp, value: string): Parts {
  const list = words(value);
  const noStyleWord =
    !list.some((word) => word.startsWith('var(')) && !list.some((word) => STYLE_KEYWORDS.has(word) || KEEPS.has(word));
  return {
    style: prop === 'style' ? hidesStyle(list) : prop === 'outline' && (hidesStyle(list) || noStyleWord),
    width: prop !== 'style' && list.some(isZero),
  };
}

/**
 * The outline parts that `value` turns on. A shorthand without a style word
 * sets the style to `none`, so only a named style restores it.
 */
function restoredBy(prop: OutlineProp, value: string): Parts {
  const list = words(value);
  const visibleStyle = prop === 'style' ? list.length > 0 && !hidesStyle(list) : list.some((word) => STYLE_KEYWORDS.has(word));
  return {
    style: prop !== 'width' && visibleStyle,
    width: prop !== 'style' && list.length > 0 && !list.some(isZero),
  };
}

const unrestored = (removed: Parts, ring: Parts) => (removed.style && !ring.style) || (removed.width && !ring.width);

/** A selector part with its focus pseudo-classes removed, for matching a removal to its ring. */
const baseSelector = (selector: string) => selector.replace(/:focus(?:-visible)?/g, '').replace(/\s+/g, ' ').trim();

function cssRemovals(source: string): string[] {
  const rings = new Map<string, Parts>();
  const removals: { part: string; removed: Parts }[] = [];
  postcss.parse(source).walkRules((rule) => {
    const outlines = rule.nodes.flatMap((node) => {
      const prop = node.type === 'decl' ? CSS_OUTLINE_PROPS[node.prop.toLowerCase()] : undefined;
      return prop === undefined || node.type !== 'decl' ? [] : [{ prop, value: node.value }];
    });
    const removed = outlines.reduce((parts, decl) => either(parts, removedBy(decl.prop, decl.value)), NONE);
    const restored = outlines.reduce((parts, decl) => either(parts, restoredBy(decl.prop, decl.value)), NONE);
    for (const part of rule.selectors) {
      const base = baseSelector(part);
      if (part.includes(':focus-visible')) rings.set(base, either(rings.get(base) ?? NONE, restored));
      if (removed.style || removed.width) removals.push({ part: part.trim(), removed });
    }
  });
  return removals
    .filter(({ part, removed }) => unrestored(removed, rings.get(baseSelector(part)) ?? NONE))
    .map(({ part }) => part);
}

const propName = (name: ts.PropertyName): string | undefined =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;

/** The text of a literal value, or `undefined` for `null` and expressions the check cannot read. */
function literalText(node: ts.Expression): string | undefined {
  if (ts.isNumericLiteral(node) || ts.isStringLiteralLike(node)) return node.text;
  return undefined;
}

/** The values a StyleX property takes outside `:focus-visible`, and the one it takes on it. */
function outlineValues(init: ts.Expression): { other: ts.Expression[]; focusVisible: ts.Expression | undefined } {
  if (!ts.isObjectLiteralExpression(init)) return { other: [init], focusVisible: undefined };
  const other: ts.Expression[] = [];
  let focusVisible: ts.Expression | undefined;
  for (const prop of init.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    if (propName(prop.name) === ':focus-visible') focusVisible = prop.initializer;
    else other.push(prop.initializer);
  }
  return { other, focusVisible };
}

function tsRemovals(source: string): string[] {
  const file = ts.createSourceFile('source.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const removals: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      let removed = NONE;
      let ring = NONE;
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const name = propName(prop.name);
        const outlineProp = name === undefined ? undefined : TS_OUTLINE_PROPS[name];
        if (outlineProp === undefined) continue;
        const { other, focusVisible } = outlineValues(prop.initializer);
        for (const value of other) {
          const text = literalText(value);
          if (text !== undefined) removed = either(removed, removedBy(outlineProp, text));
        }
        const ringText = focusVisible === undefined ? undefined : literalText(focusVisible);
        if (ringText !== undefined) ring = either(ring, restoredBy(outlineProp, ringText));
      }
      if (unrestored(removed, ring)) {
        const owner = ts.isPropertyAssignment(node.parent) ? propName(node.parent.name) : undefined;
        removals.push(`${owner ?? 'style object'} (line ${file.getLineAndCharacterOfPosition(node.getStart()).line + 1})`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return removals;
}

/** The selectors or style objects in `source` that remove the outline without a `:focus-visible` ring. */
function outlineRemovals(source: string, kind: 'css' | 'ts'): string[] {
  return kind === 'css' ? cssRemovals(source) : tsRemovals(source);
}

describe('focus outlines', () => {
  it.each([
    ['css', '.a { outline: none; }', true],
    ['css', '.a { outline: 0 }', true],
    ['css', '.a { outline-style: none }', true],
    ['css', '.a { outline-width: 0 }', true],
    ['css', '.a { outline-width: 0px }', true],
    ['css', '.a { outline: none; } .a:focus-visible { outline: 2px solid var(--focus-ring-color); }', false],
    ['css', '.a:focus { outline: none; } .a:focus-visible { outline-style: solid; }', false],
    ['css', '.a:focus-visible { outline: none; }', true],
    ['css', '.a { outline: none; } .a:focus-visible { outline: 2px solid red; } .b { outline: none; }', true],
    ['css', '.a { outline: none; } .b:focus-visible { outline: 2px solid red; }', true],
    ['css', '.a { outline: 2px solid red; }', false],
    // Removal words anywhere in the shorthand.
    ['css', '.a { outline: red none }', true],
    ['css', '.a { outline: 2px none red }', true],
    ['css', '.a { outline: solid 0 }', true],
    ['css', '.a { outline: red solid 0px }', true],
    ['css', '.a { outline-style: none !important }', true],
    // A ring counts only if it turns the removed part back on.
    ['css', '.a { outline-style: none } .a:focus-visible { outline-width: 2px }', true],
    ['css', '.a { outline-width: 0 } .a:focus-visible { outline-style: solid }', true],
    ['css', '.a { outline: none } .a:focus-visible { outline: 2px red }', true],
    ['css', '.a { outline: solid 0 } .a:focus-visible { outline-style: solid }', true],
    ['css', '.a { outline: red 0 } .a:focus-visible { outline: 0 solid red }', true],
    ['css', '.a { outline-width: 0 } .a:focus-visible { outline-width: 2px }', false],
    ['css', '.a { outline: solid 0 } .a:focus-visible { outline: red 2px solid }', false],
    ['css', '.a { outline: none } .a:focus-visible { outline: var(--focus-ring-width) solid var(--focus-ring-color) }', false],
    // A shorthand without a style word, `initial`, `unset` and every zero length hide the outline.
    ['css', '.a { outline: red }', true],
    ['css', '.a { outline: 2px }', true],
    ['css', '.a { outline: initial }', true],
    ['css', '.a { outline: unset }', true],
    ['css', '.a { outline-style: initial }', true],
    ['css', '.a { outline-style: unset }', true],
    ['css', '.a { outline-width: 0em }', true],
    ['css', '.a { outline-width: 0.0rem }', true],
    ['css', '.a { outline-width: -0px }', true],
    ['css', '.a { outline: solid .0px }', true],
    ['css', '.a { outline: none } .a:focus-visible { outline-style: initial }', true],
    ['css', '.a { outline-width: 0 } .a:focus-visible { outline-width: 0em }', true],
    // Values that leave a visible outline, or one the check can't read.
    ['css', '.a { outline: solid }', false],
    ['css', '.a { outline: revert }', false],
    ['css', '.a { outline: revert-layer }', false],
    ['css', '.a { outline: inherit }', false],
    ['css', '.a { outline-style: revert }', false],
    ['css', '.a { outline-width: initial }', false],
    ['css', '.a { outline-width: 0.5px }', false],
    ['css', '.a { outline-width: 10px }', false],
    ['css', '.a { outline: var(--focus-ring) }', false],
    ['css', '.a { outline: var(--w) solid var(--c) }', false],
    // A `var()` shorthand still counts its removal words and zero widths.
    ['css', '.a { outline: var(--c) none }', true],
    ['css', '.a { outline: none var(--w) }', true],
    ['css', '.a { outline: var(--c) initial }', true],
    ['css', '.a { outline: var(--c) unset }', true],
    ['css', '.a { outline: var(--c) 0 }', true],
    // Function arguments are not shorthand words, and literal-zero math is zero.
    ['css', '.a { outline: 2px solid rgb(0 0 0) }', false],
    ['css', '.a { outline: 2px solid rgb(0, 0, 0) }', false],
    ['css', '.a { outline: solid calc(1px + 1px) }', false],
    ['css', '.a { outline: rgb(0 0 0 / 0.5) }', true],
    ['css', '.a { outline-width: calc(0px) }', true],
    ['css', '.a { outline-width: max(0px, 0em) }', true],
    ['css', '.a { outline-width: calc(2px) }', false],
    ['css', '.a { outline-width: 0 } .a:focus-visible { outline-width: calc(0px) }', true],
    ['ts', "({ outline: 'var(--c) none' })", true],
    ['ts', "({ outline: 'none var(--w)' })", true],
    ['ts', "({ outline: 'var(--c) initial' })", true],
    ['ts', "({ outline: 'var(--c) unset' })", true],
    ['ts', "({ outline: 'var(--focus-ring)' })", false],
    ['ts', "({ outline: 'var(--w) solid var(--c)' })", false],
    ['ts', "({ outline: '2px solid rgb(0 0 0)' })", false],
    ['ts', "({ outlineWidth: 'calc(0px)' })", true],
    ['ts', "({ outline: 'red' })", true],
    ['ts', "({ outline: 'unset' })", true],
    ['ts', "({ outlineStyle: 'initial' })", true],
    ['ts', "({ outlineWidth: '0em' })", true],
    ['ts', "({ outline: 'solid' })", false],
    ['ts', "({ outlineStyle: 'revert' })", false],
    ['ts', "({ outlineWidth: '1px' })", false],
    ['ts', "({ outlineStyle: 'none' })", true],
    ['ts', '({ outlineWidth: 0 })', true],
    ['ts', "({ outlineWidth: '0px' })", true],
    ['ts', "({ outline: 'none' })", true],
    ['ts', "({ outline: 0 })", true],
    ['ts', "({ outline: { default: 'none', ':focus': '2px solid red' } })", true],
    ['ts', "({ outline: { default: 'none', ':focus-visible': 'none' } })", true],
    ['ts', "({ outlineWidth: { default: 0, ':focus-visible': null } })", true],
    ['ts', "({ outlineStyle: { default: 'none', ':focus-visible': 'solid' } })", false],
    ['ts', "({ outlineWidth: { default: 0, ':focus-visible': 'var(--focus-ring-width)' } })", false],
    ['ts', "({ outlineStyle: { default: null, ':focus-visible': 'solid' } })", false],
    ['ts', "({ outlineStyle: 'none', outlineWidth: { default: null, ':focus-visible': '2px' } })", true],
    ['ts', "({ outline: 'red none' })", true],
    ['ts', "({ outline: 'solid 0px' })", true],
    ['ts', "({ outline: { default: 'none', ':focus-visible': '2px red' } })", true],
    ['ts', "({ outlineWidth: 0, outlineStyle: { default: null, ':focus-visible': 'solid' } })", true],
    ['ts', "({ outline: { default: 'red 0', ':focus-visible': 'red solid' } })", false],
    ['ts', "({ outline: { default: 'none', ':focus-visible': 'var(--focus-ring-width) solid var(--focus-ring-color)' } })", false],
    ['ts', "({ outlineWidth: { default: 0, ':focus-visible': 2 } })", false],
    ['ts', "<div style={{ outline: 'none' }} />", true],
    [
      'ts',
      "stylex.create({ a: { outlineStyle: { default: 'none', ':focus-visible': 'solid' } }, b: { outlineStyle: 'none' } })",
      true,
    ],
  ] as const)('%s %j flagged: %s', (kind, source, flagged) => {
    expect(outlineRemovals(source, kind).length > 0).toBe(flagged);
  });

  it('names the bare rule in a file that also has a ringed one', () => {
    expect(outlineRemovals('.a { outline: none } .a:focus-visible { outline: 2px solid red } .b { outline: 0 }', 'css')).toEqual(['.b']);
    expect(
      outlineRemovals("stylex.create({ a: { outlineStyle: { default: 'none', ':focus-visible': 'solid' } }, b: { outlineWidth: 0 } })", 'ts'),
    ).toEqual(['b (line 1)']);
  });

  it('no renderer rule removes the outline without a :focus-visible ring', () => {
    const offenders = rendererFiles(['.ts', '.tsx', '.css']).flatMap((file) =>
      outlineRemovals(readFileSync(file, 'utf8'), file.endsWith('.css') ? 'css' : 'ts').map((where) => `${file}: ${where}`),
    );
    expect(offenders).toEqual([]);
  });
});
