// ADR-0070 clauses 1, 2, 8 and 9 and ADR-0075 clause 4: the layout tokens,
// the heading ramp, the document heading sizes and weights and the document
// text tokens each name an existing scale step, never a new literal, and keep
// their order.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseTokenBlocks, resolveToken, TOKENS_PATH, type TokenMap } from './helpers/parseTokens';

const SPACE_STEPS = ['--space-1', '--space-2', '--space-3', '--space-4', '--space-5', '--space-6', '--space-7', '--space-8'];
const FONT_SIZE_STEPS = ['--font-size-xs', '--font-size-sm', '--font-size-md', '--font-size-lg', '--font-size-xl', '--font-size-2xl'];

const LAYOUT_PX: ReadonlyArray<readonly [string, number]> = [
  ['--space-section', 24],
  ['--space-group', 12],
  ['--space-item', 8],
  ['--space-panel', 16],
];
const RAMP = ['page-title', 'section-heading', 'group-label'];
const DOC_HEADINGS = ['--font-size-doc-h1', '--font-size-doc-h2', '--font-size-doc-h3', '--font-size-doc-h4'];
const DOC_HEADING_WEIGHTS = ['--font-weight-doc-h1', '--font-weight-doc-h2', '--font-weight-doc-h3', '--font-weight-doc-h4'];
/** The weights the type scale bundles (ADR-0018 clause 4), which a document heading weight may name. */
const WEIGHT_STEPS = ['--font-weight-regular', '--font-weight-medium', '--font-weight-semibold'];

/**
 * The steps under `prefix` that hold a literal. A ramp weight such as
 * `--font-weight-page-title` shares the prefix but is a reference, so it is
 * not a step another token may point at.
 */
function literalSteps(tokens: TokenMap, prefix: string): string[] {
  return [...tokens].filter(([name, value]) => name.startsWith(prefix) && !value.includes('var(')).map(([name]) => name);
}

/** An error when `name` is not exactly `var(--step)` for one of `steps`. */
function stepError(tokens: TokenMap, name: string, steps: readonly string[]): string | undefined {
  const value = tokens.get(name);
  if (value === undefined) return `${name} is not declared`;
  const target = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value)?.[1];
  if (target === undefined || !steps.includes(target)) return `${name} is ${value}, not a var() of one of ${steps.join(', ')}`;
  return undefined;
}

function px(tokens: TokenMap, name: string): number {
  const value = resolveToken(tokens, name);
  const match = /^(\d+(?:\.\d+)?)px$/.exec(value);
  if (match === null) throw new Error(`${name} resolves to ${value}, not a px length`);
  return Number(match[1]);
}

function unitless(tokens: TokenMap, name: string): number {
  const value = resolveToken(tokens, name);
  if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error(`${name} resolves to ${value}, not a number`);
  return Number(value);
}

/**
 * Runs `check` on a fresh error list. Each checker validates a token's step
 * before it resolves it, so `px` and `unitless` throw only when a scale step
 * itself stops holding a px length or a number.
 */
function collect(check: (errors: string[]) => void): string[] {
  const errors: string[] = [];
  check(errors);
  return errors;
}

/** Each name in `names` must resolve strictly smaller than the one before it. */
function strictlyDecreasing(tokens: TokenMap, names: readonly string[], errors: string[]): void {
  for (let i = 1; i < names.length; i += 1) {
    const [before, after] = [names[i - 1]!, names[i]!];
    if (px(tokens, after) >= px(tokens, before)) errors.push(`${after} is not smaller than ${before}`);
  }
}

function checkLayout(tokens: TokenMap): string[] {
  return collect((errors) => {
    for (const [name, expected] of LAYOUT_PX) {
      const error = stepError(tokens, name, SPACE_STEPS);
      if (error !== undefined) {
        errors.push(error);
        continue;
      }
      const actual = px(tokens, name);
      if (actual !== expected) errors.push(`${name} resolves to ${actual}px, not ${expected}px`);
    }
  });
}

function checkRamp(tokens: TokenMap): string[] {
  return collect((errors) => {
    const weightSteps = literalSteps(tokens, '--font-weight-');
    for (const level of RAMP) {
      const sizeError = stepError(tokens, `--font-size-${level}`, FONT_SIZE_STEPS);
      if (sizeError !== undefined) errors.push(sizeError);
      const weightError = stepError(tokens, `--font-weight-${level}`, weightSteps);
      if (weightError !== undefined) errors.push(weightError);
    }
    if (errors.length === 0) strictlyDecreasing(tokens, RAMP.map((level) => `--font-size-${level}`), errors);
  });
}

function checkDocHeadings(tokens: TokenMap): string[] {
  return collect((errors) => {
    for (const name of DOC_HEADINGS) {
      const error = stepError(tokens, name, FONT_SIZE_STEPS);
      if (error !== undefined) errors.push(error);
    }
    for (const name of ['--font-size-doc-h5', '--font-size-doc-h6']) {
      if (tokens.has(name)) errors.push(`${name} must not be declared; H5 and H6 use --font-size-doc-h4`);
    }
    if (errors.length > 0) return;
    if (px(tokens, '--font-size-doc-h1') > px(tokens, '--font-size-group-label')) {
      errors.push('--font-size-doc-h1 is larger than --font-size-group-label');
    }
    strictlyDecreasing(tokens, DOC_HEADINGS, errors);
  });
}

function checkDocHeadingWeights(tokens: TokenMap): string[] {
  return collect((errors) => {
    for (const name of DOC_HEADING_WEIGHTS) {
      const error = stepError(tokens, name, WEIGHT_STEPS);
      if (error !== undefined) errors.push(error);
    }
    for (const name of ['--font-weight-doc-h5', '--font-weight-doc-h6']) {
      if (tokens.has(name)) errors.push(`${name} must not be declared; H5 and H6 use --font-weight-doc-h4`);
    }
  });
}

function checkDocText(tokens: TokenMap): string[] {
  return collect((errors) => {
    const measure = tokens.get('--measure-document');
    if (measure !== '72ch') errors.push(`--measure-document is ${measure ?? 'not declared'}, not 72ch`);
    const error = stepError(tokens, '--line-height-document', literalSteps(tokens, '--line-height-'));
    if (error !== undefined) {
      errors.push(error);
      return;
    }
    if (unitless(tokens, '--line-height-document') <= unitless(tokens, '--line-height-normal')) {
      errors.push('--line-height-document is not looser than --line-height-normal');
    }
  });
}

const css = readFileSync(TOKENS_PATH, 'utf8');
const real = parseTokenBlocks(css).root;

/** The real `:root` tokens with one edit to the file text. */
function edited(from: string, to: string): TokenMap {
  if (!css.includes(from)) throw new Error(`tokens.css has no ${from}`);
  return parseTokenBlocks(css.replace(from, to)).root;
}

describe('layout tokens', () => {
  it('passes on tokens.css', () => {
    expect(checkLayout(real)).toEqual([]);
  });

  it.each([
    ['a literal', '--space-section: var(--space-7);', '--space-section: 24px;'],
    ['the wrong step', '--space-group: var(--space-5);', '--space-group: var(--space-6);'],
    ['a reference to another layout token', '--space-item: var(--space-4);', '--space-item: var(--space-group);'],
    ['an undeclared step', '--space-panel: var(--space-6);', '--space-panel: var(--space-9);'],
  ])('fails on %s', (_label, from, to) => {
    expect(checkLayout(edited(from, to)).length).toBeGreaterThan(0);
  });
});

describe('heading ramp', () => {
  it('passes on tokens.css', () => {
    expect(checkRamp(real)).toEqual([]);
  });

  it.each([
    ['a section heading the size of the page title', '--font-size-section-heading: var(--font-size-xl);', '--font-size-section-heading: var(--font-size-2xl);'],
    ['a group label larger than the section heading', '--font-size-group-label: var(--font-size-lg);', '--font-size-group-label: var(--font-size-2xl);'],
    ['a literal size', '--font-size-page-title: var(--font-size-2xl);', '--font-size-page-title: 22px;'],
    ['a literal weight', '--font-weight-page-title: var(--font-weight-semibold);', '--font-weight-page-title: 600;'],
    ['a weight that names another ramp weight', '--font-weight-group-label: var(--font-weight-semibold);', '--font-weight-group-label: var(--font-weight-page-title);'],
  ])('fails on %s', (_label, from, to) => {
    expect(checkRamp(edited(from, to)).length).toBeGreaterThan(0);
  });
});

describe('document headings', () => {
  it('passes on tokens.css', () => {
    expect(checkDocHeadings(real)).toEqual([]);
  });

  it.each([
    ['an h1 larger than the group label', '--font-size-doc-h1: var(--font-size-lg);', '--font-size-doc-h1: var(--font-size-xl);'],
    ['an h3 equal to h2', '--font-size-doc-h3: var(--font-size-sm);', '--font-size-doc-h3: var(--font-size-md);'],
    ['a declared h5', '--font-size-doc-h4: var(--font-size-xs);', '--font-size-doc-h4: var(--font-size-xs);\n  --font-size-doc-h5: var(--font-size-xs);'],
    ['a declared h6', '--font-size-doc-h4: var(--font-size-xs);', '--font-size-doc-h4: var(--font-size-xs);\n  --font-size-doc-h6: var(--font-size-xs);'],
    ['a literal size', '--font-size-doc-h2: var(--font-size-md);', '--font-size-doc-h2: 13px;'],
  ])('fails on %s', (_label, from, to) => {
    expect(checkDocHeadings(edited(from, to)).length).toBeGreaterThan(0);
  });
});

describe('document heading weights', () => {
  it('passes on tokens.css', () => {
    expect(checkDocHeadingWeights(real)).toEqual([]);
  });

  it('keeps every level at the semibold weight the headings had before the tokens', () => {
    expect(DOC_HEADING_WEIGHTS.map((name) => real.get(name))).toEqual(
      DOC_HEADING_WEIGHTS.map(() => 'var(--font-weight-semibold)'),
    );
  });

  it.each([
    ['a literal weight', '--font-weight-doc-h1: var(--font-weight-semibold);', '--font-weight-doc-h1: 600;'],
    ['a weight that names a ramp weight', '--font-weight-doc-h2: var(--font-weight-semibold);', '--font-weight-doc-h2: var(--font-weight-group-label);'],
    ['an undeclared weight', '--font-weight-doc-h3: var(--font-weight-semibold);', '--font-weight-doc-h3: var(--font-weight-bold);'],
    ['a missing h4', '--font-weight-doc-h4: var(--font-weight-semibold);', ''],
    ['a declared h5', '--font-weight-doc-h4: var(--font-weight-semibold);', '--font-weight-doc-h4: var(--font-weight-semibold);\n  --font-weight-doc-h5: var(--font-weight-semibold);'],
    ['a declared h6', '--font-weight-doc-h4: var(--font-weight-semibold);', '--font-weight-doc-h4: var(--font-weight-semibold);\n  --font-weight-doc-h6: var(--font-weight-semibold);'],
  ])('fails on %s', (_label, from, to) => {
    expect(checkDocHeadingWeights(edited(from, to)).length).toBeGreaterThan(0);
  });
});

describe('document text', () => {
  it('passes on tokens.css', () => {
    expect(checkDocText(real)).toEqual([]);
  });

  it.each([
    ['a literal line height', '--line-height-document: var(--line-height-relaxed);', '--line-height-document: 1.6;'],
    ['a line height no looser than body text', '--line-height-document: var(--line-height-relaxed);', '--line-height-document: var(--line-height-normal);'],
    ['another measure', '--measure-document: 72ch;', '--measure-document: 80ch;'],
  ])('fails on %s', (_label, from, to) => {
    expect(checkDocText(edited(from, to)).length).toBeGreaterThan(0);
  });
});
