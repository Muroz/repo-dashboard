// The focus ring rule behind `pnpm run lint:styles` (ADR-0027). It reports an
// outline removal unless a `:focus-visible` rule for the same selector draws a
// ring from the `--focus-ring-*` tokens in `tokens.css`. `e2e/focusRing.spec.ts`
// checks the rings in the running app.

import path from 'node:path';
import stylelint from 'stylelint';
import { describe, expect, it } from 'vitest';
import { messages, ruleName } from '../../tools/stylelint/focus-visible-ring.mjs';

const RING = 'outline: var(--focus-ring-width) solid var(--focus-ring-color)';
const SHADOW_RING = 'box-shadow: 0 0 0 var(--focus-ring-width) var(--focus-ring-color)';

const lint = async (code: string, rule: unknown = true) => {
  const { results } = await stylelint.lint({
    code,
    config: {
      plugins: [path.resolve('tools/stylelint/focus-visible-ring.mjs')],
      rules: { [ruleName]: rule },
    },
  });
  const [result] = results;
  if (result === undefined) throw new Error('stylelint returned no result');
  return result;
};

const reported = async (code: string) => (await lint(code)).warnings.map((warning) => warning.text);

describe('outline removal with no ring', () => {
  it.each([
    'outline: none',
    'outline: 0',
    'outline: NONE',
    'outline: 2px none var(--focus-ring-color)',
    'outline: solid 0px',
    'outline: var(--focus-ring-color) 0',
    'outline: solid calc(1px - 1px)',
    'outline-style: none',
    'outline-style: none !important',
    'outline-width: 0',
    'outline-width: 0em',
    'outline-width: -0px',
    'outline-width: calc(1px - 1px)',
    'outline-width: calc(0px)',
    'outline-width: calc(2 * 0px)',
    'outline-width: calc(4px / 2 - 2px)',
    'outline-width: calc((1px + 1px) * 0)',
    'outline-width: calc(1px - min(1px, 2px))',
    'outline-width: min(0px, 2px)',
    'outline-width: max(0, 0px)',
    'outline-width: max(-1px, 0px)',
    'outline-width: clamp(0px, 0px, 0px)',
    'outline-width: clamp(0px, -1px, 2px)',
    // CSS clamps a negative or NaN math result to zero.
    'outline-width: calc(0px - 1px)',
    'outline-width: calc(-1 * 2px)',
    'outline-width: min(-1px, 2px)',
    'outline-width: max(-2px, -1px)',
    'outline-width: clamp(-3px, -2px, -1px)',
    'outline-width: calc(0px / 0)',
    'outline: solid calc(0px - 1px)',
    // `initial` and `unset` reset the style to `none`.
    'outline: initial',
    'outline: UNSET',
    'outline-style: initial',
    'outline-style: unset',
    // A shorthand with no style keyword resets the style to `none`.
    'outline: 2px',
    'outline: red',
    'outline: rgb(0 0 0 / .5)',
    'outline: 2px red',
    // A math function the rule can't evaluate counts as removal.
    'outline-width: calc(var(--x) * 0)',
    'outline-width: max(var(--x), 1px)',
    'outline-width: calc(1em - 1px)',
    'outline-width: calc(1px 1px)',
    'outline-width: calc(1px +)',
    'outline-width: calc(1px, 2px)',
    'outline-width: calc(1px-1px)',
    'outline-width: calc(auto)',
    'outline-width: calc("1px")',
    'outline-width: min()',
    'outline-width: clamp(0px, 1px)',
  ])('reports %s', async (declaration) => {
    expect(await reported(`.a { ${declaration}; }`)).toEqual([messages.rejected('.a')]);
  });
});

describe('values that leave the outline on', () => {
  it.each([
    'outline: var(--focus-ring-width) solid var(--focus-ring-color)',
    'outline: 2px solid var(--focus-ring-color)',
    'outline: solid calc(1px + 1px)',
    'outline: 2px solid rgb(0 0 0)',
    'outline: auto',
    'outline: 2px DOTTED',
    'outline: inherit',
    'outline: revert',
    'outline: revert-layer',
    'outline: var(--x)',
    'outline: 2px var(--x)',
    'outline-style: solid',
    'outline-style: inherit',
    'outline-width: initial',
    'outline-width: unset',
    'outline-width: calc(1px / 0)',
    'outline-width: 2px',
    'outline-width: 0.5px',
    'outline-width: calc(2px)',
    'outline-width: calc(4px / 2)',
    'outline-width: min(1px, 2px)',
    'outline-width: max(0px, 1px)',
    'outline-width: clamp(1px, 0px, 2px)',
    'outline-width: var(--focus-ring-width)',
    'outline-color: none',
    'outline-offset: 0',
    'border: none',
  ])('accepts %s', async (declaration) => {
    expect(await reported(`.a { ${declaration}; }`)).toEqual([]);
  });
});

describe('the :focus-visible ring', () => {
  it.each([
    ['an outline ring', `.a { outline: none; } .a:focus-visible { ${RING}; }`],
    ['a box-shadow ring', `.a { outline: none; } .a:focus-visible { ${SHADOW_RING}; }`],
    ['a ring with a literal width', '.a { outline: none; } .a:focus-visible { outline: 2px solid var(--focus-ring-color); }'],
    ['a ring before the removal', `.a:focus-visible { ${RING}; } .a { outline-width: 0; }`],
    ['a ring in a selector list', `.b, .a { outline: none; } .a:focus-visible, .b:focus-visible { ${RING}; }`],
    ['a ring with other whitespace', `.x > .a { outline: none; } .x>.a:focus-visible { ${RING}; }`],
    ['a ring inside @media', `.a { outline: none; } @media (min-width: 0) { .a:focus-visible { ${RING}; } }`],
    ['a removal on :focus', `.a:focus { outline: none; } .a:focus:focus-visible { ${RING}; }`],
    ['a box-shadow ring that drops the outline', `.a:focus-visible { outline: none; ${SHADOW_RING}; }`],
    ['a box-shadow ring before an outline removal', `.a:focus-visible { ${SHADOW_RING}; outline: none; }`],
    ['an outline ring after a removal in the same rule', `.a:focus-visible { outline: none; ${RING}; }`],
    ['an outline ring in a later rule', `.a:focus-visible { outline: none; } .a:focus-visible { ${RING}; }`],
    ['a ring with the auto style', '.a { outline: none; } .a:focus-visible { outline: auto var(--focus-ring-color); }'],
  ])('silences the report for %s', async (_case, css) => {
    expect(await reported(css)).toEqual([]);
  });

  it.each([
    ['a ring on another selector', `.a { outline: none; } .b:focus-visible { ${RING}; }`],
    ['a ring with a literal colour', '.a { outline: none; } .a:focus-visible { outline: 2px solid red; }'],
    ['a ring with a literal colour beside a token', '.a { outline: none; } .a:focus-visible { box-shadow: 0 0 0 var(--focus-ring-width) #fff; }'],
    ['a ring from another token', '.a { outline: none; } .a:focus-visible { outline: 2px solid var(--color-accent); }'],
    ['a ring on a longhand', '.a { outline: none; } .a:focus-visible { outline-color: var(--focus-ring-color); }'],
    ['a ring that removes the outline itself', '.a { outline: none; } .a:focus-visible { outline: none var(--focus-ring-color); }'],
    ['a ring on :focus, not :focus-visible', `.a { outline: none; } .a:focus { ${RING}; }`],
    ['a ring on a descendant', `.a { outline: none; } .a :focus-visible { ${RING}; }`],
    ['a removal on :focus-visible with no ring', '.a:focus-visible { outline: none; }'],
    ['an outline ring with no style', '.a { outline: none; } .a:focus-visible { outline: var(--focus-ring-width) var(--focus-ring-color); }'],
    ['an outline ring a later rule removes', `.a { outline: none; } .a:focus-visible { ${RING}; } .a:focus-visible { outline: none; }`],
    ['an outline ring its own rule removes', `.a:focus-visible { ${RING}; outline-style: none; }`],
    ['an outline ring a later rule restyles', `.a { outline: none; } .a:focus-visible { ${RING}; } .a:focus-visible { outline: 2px solid var(--color-accent); }`],
    ['a box-shadow ring a later rule clears', `.a { outline: none; } .a:focus-visible { ${SHADOW_RING}; } .a:focus-visible { box-shadow: none; }`],
  ])('still reports %s', async (_case, css) => {
    expect((await reported(css)).length).toBeGreaterThan(0);
  });

  it('reports each unringed member of a selector list, on the removing declaration', async () => {
    const result = await lint(`.a, .b, .c {\n  color: var(--color-text);\n  outline: none;\n}\n.b:focus-visible { ${RING}; }`);
    expect(result.warnings.map(({ line, rule, text }) => ({ line, rule, text }))).toEqual([
      { line: 3, rule: ruleName, text: messages.rejected('.a') },
      { line: 3, rule: ruleName, text: messages.rejected('.c') },
    ]);
  });

  it('names the ring selector to add', () => {
    expect(messages.rejected('.a')).toContain('".a:focus-visible"');
    expect(messages.rejected('.a:focus-visible')).toContain('add a ".a:focus-visible" rule');
  });
});

describe('options', () => {
  it('rejects an option other than true', async () => {
    const result = await lint('.a { outline: none; }', 'yes');
    expect(result.invalidOptionWarnings.length).toBe(1);
    expect(result.warnings).toEqual([]);
  });
});

describe('the repo stylelint config', () => {
  it('runs the rule on a renderer stylesheet', async () => {
    const { results } = await stylelint.lint({
      code: '.a { outline-width: calc(var(--x) * 0); }',
      codeFilename: path.resolve('src/renderer/a.css'),
      configFile: path.resolve('stylelint.config.mjs'),
    });
    expect(results[0]?.warnings.map((warning) => warning.rule)).toEqual([ruleName]);
  });
});
