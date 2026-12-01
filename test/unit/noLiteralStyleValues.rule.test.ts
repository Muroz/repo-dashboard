// The value rule behind `npm run lint:styles` and noInlineStyleLiterals.test.ts
// (ADR-0017 clause 3), and the stylelint config that wires it up.

import path from 'node:path';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import { findLiteral, isCheckedProperty, toKebabCase } from '../../tools/stylelint/literalValues.mjs';
import { ruleName } from '../../tools/stylelint/no-literal-style-values.mjs';

describe('isCheckedProperty', () => {
  it.each([
    'color',
    'background',
    'background-color',
    'border-color',
    'outline-color',
    'fill',
    'stroke',
    'font-family',
    'font-size',
    'line-height',
    'border-radius',
    'box-shadow',
    'transition',
    'transition-duration',
    'animation',
    'animation-duration',
    'margin',
    'margin-top',
    'margin-inline-start',
    'padding',
    'padding-block',
    'gap',
    'row-gap',
    'column-gap',
    'border-inline-start-color',
    'border-top-left-radius',
    'COLOR',
    // Shorthands and colour longhands beyond the criterion's list.
    'font',
    'background-image',
    'text-shadow',
    'caret-color',
    'accent-color',
    'text-decoration-color',
    'column-rule-color',
    'text-emphasis-color',
    '-webkit-text-fill-color',
    // Colour-only shorthands.
    'border',
    'border-top',
    'border-inline-start',
    'border-block',
    'outline',
    'text-decoration',
    'column-rule',
  ])('checks %s', (property) => {
    expect(isCheckedProperty(property)).toBe(true);
  });

  it.each([
    'grid-template-columns',
    'flex',
    'flex-basis',
    'width',
    'display',
    'font-weight',
    'border-width',
    'border-style',
    'outline-width',
    'outline-offset',
    'text-decoration-line',
    'color-scheme',
    'marginal',
    '--color-surface',
    '--brand-color',
  ])('leaves %s alone', (property) => {
    expect(isCheckedProperty(property)).toBe(false);
  });
});

describe('findLiteral', () => {
  it.each([
    ['color', 'var(--color-text)'],
    ['color', 'currentColor'],
    ['color', 'inherit'],
    ['background', 'none'],
    ['margin', '0'],
    ['margin', '0 auto'],
    ['border-radius', '100%'],
    ['padding', 'var(--space-2) var(--space-4)'],
    ['margin', 'calc(var(--space-2) * -1)'],
    ['margin', 'calc(-1 * var(--space-2))'],
    ['gap', 'max(var(--space-1), var(--space-2))'],
    ['box-shadow', 'var(--shadow-sm), var(--shadow-md)'],
    ['transition', 'opacity var(--motion-duration-fast) var(--motion-easing-standard)'],
    ['animation', 'spin var(--motion-duration-slow) linear infinite'],
    ['color', 'var(--color-text) !important'],
    ['font-size', ''],
    ['margin', 'calc(var(--space-4) - var(--space-1))'],
    ['margin', 'calc((var(--space-2)) * 2)'],
    ['font', 'var(--font-weight-medium) var(--font-size-md)/var(--line-height-md) var(--font-family-sans)'],
    ['font', 'inherit'],
    ['caret-color', 'var(--color-accent)'],
    ['border', '1px solid var(--color-border)'],
    ['border', 'none'],
    ['border-top', 'thin dashed currentColor'],
    ['border-inline-start', 'var(--space-1) double var(--color-border)'],
    ['outline', 'var(--focus-ring-width) solid var(--focus-ring-color)'],
    ['outline', '0'],
    ['text-decoration', 'underline dotted var(--color-text-muted)'],
    ['text-decoration', 'line-through wavy 0.1em currentColor'],
    ['text-decoration', 'underline from-font'],
    ['column-rule', 'medium groove var(--color-border)'],
  ])('allows %s: %s', (property, value) => {
    expect(findLiteral(property, value)).toBeNull();
  });

  it.each([
    ['color', '#fff', '#fff'],
    ['color', 'red', 'red'],
    ['background-color', 'rgb(0 0 0)', 'rgb('],
    ['font-family', '"Helvetica Neue", sans-serif', '"Helvetica Neue"'],
    ['font-family', 'Inter', 'Inter'],
    ['font-size', '13px', '13px'],
    ['line-height', '1.4', '1.4'],
    ['margin', '-4px', '-4px'],
    ['padding', 'var(--space-2) 3px', '3px'],
    ['padding', 'var(--space-2, 3px)', '3px'],
    ['margin', 'calc(var(--space-2) + 4px)', '4px'],
    ['border-radius', '4px', '4px'],
    ['box-shadow', '0 1px 2px var(--color-shadow)', '1px'],
    ['transition', 'opacity 200ms ease', '200ms'],
    ['transition', 'opacity var(--motion-duration-fast) cubic-bezier(0, 0, 1, 1)', 'cubic-bezier('],
    ['transition-duration', '120ms', '120ms'],
    ['animation-duration', 'slow', 'slow'],
    ['margin', '--space-2', '--space-2'],
    ['color', 'var(--color-text) #fff', '#fff'],
    ['gap', '1fr', '1fr'],
    ['margin', 'calc(var(--space-2) - 4px)', '4px'],
    ['margin', '(4px)', '4px'],
    // Shorthands and colour longhands beyond the criterion's list.
    ['font', '500 13px/1.4 Inter', '500'],
    ['font', 'var(--font-weight-medium) 13px var(--font-family-sans)', '13px'],
    ['background-image', 'linear-gradient(#fff, #000)', 'linear-gradient('],
    ['text-shadow', '0 1px 0 var(--color-shadow)', '1px'],
    ['caret-color', '#fff', '#fff'],
    ['accent-color', 'rebeccapurple', 'rebeccapurple'],
    ['text-decoration-color', 'rgb(0 0 0)', 'rgb('],
    ['column-rule-color', 'transparent', 'transparent'],
    ['-webkit-text-fill-color', 'red', 'red'],
    // Colour-only shorthands: widths and styles pass, the colour does not.
    ['border', '1px solid #ccc', '#ccc'],
    ['border-top', 'thin dashed red', 'red'],
    ['border-inline-start', '2px solid hsl(0 0% 50%)', 'hsl('],
    ['outline', '2px solid Highlight', 'Highlight'],
    ['text-decoration', 'underline dotted #f00', '#f00'],
    ['column-rule', 'medium groove transparent', 'transparent'],
    ['border', '1px solid --color-border', '--color-border'],
    ['border', '1px "solid"', '"solid"'],
  ])('rejects %s: %s at %s', (property, value, literal) => {
    expect(findLiteral(property, value)).toBe(literal);
  });
});

describe('toKebabCase', () => {
  it('turns StyleX property names into CSS names', () => {
    expect(toKebabCase('paddingInlineStart')).toBe('padding-inline-start');
    expect(toKebabCase('color')).toBe('color');
  });
});

describe('the stylelint config', () => {
  const lint = (code: string, file: string) =>
    stylelint.lint({ code, codeFilename: path.resolve(file), configFile: path.resolve('stylelint.config.mjs') });

  it('reports a literal in a renderer stylesheet with the rule name', async () => {
    const { results } = await lint('.a { color: #fff; padding: var(--space-2); }', 'src/renderer/a.css');
    expect(results[0]?.warnings.map((w) => [w.rule, w.text])).toEqual([
      [
        ruleName,
        `Use a token from src/renderer/styles/tokens.css for "color", not the literal "#fff" (ADR-0017 clause 3) (${ruleName})`,
      ],
    ]);
  });

  it('passes a stylesheet that uses only tokens and layout values', async () => {
    const css = '.a { color: var(--color-text); grid-template-columns: 1fr 2fr; margin: 0 auto; }';
    const { results } = await lint(css, 'src/renderer/a.css');
    expect(results[0]?.warnings).toEqual([]);
  });

  it('skips the descriptors inside @font-face', async () => {
    const css = '@font-face { font-family: "Inter"; font-weight: 400; src: url("./a.woff2"); }';
    const { results } = await lint(css, 'src/renderer/assets/fonts/fonts.css');
    expect(results[0]?.warnings).toEqual([]);
  });

  it.each([
    ['a rule', '.a { font-family: "Inter"; }'],
    ['a rule inside another at-rule', '@media (min-width: 0) { .a { font-family: "Inter"; } }'],
  ])('still checks font-family in %s', async (_where, css) => {
    const { results } = await lint(css, 'src/renderer/assets/fonts/fonts.css');
    expect(results[0]?.warnings.map((w) => w.rule)).toEqual([ruleName]);
  });

  it('does not apply the value rule to tokens.css', async () => {
    const { results } = await lint(':root { --x: 4px; } .a { color: #fff; }', 'src/renderer/styles/tokens.css');
    expect(results[0]?.warnings).toEqual([]);
  });

  it('rejects an option other than true', async () => {
    const { results } = await stylelint.lint({
      code: '.a { color: #fff; }',
      config: {
        plugins: [path.resolve('tools/stylelint/no-literal-style-values.mjs')],
        rules: { [ruleName]: 'yes' },
      },
    });
    expect(results[0]?.invalidOptionWarnings.length).toBe(1);
    expect(results[0]?.warnings).toEqual([]);
  });
});
