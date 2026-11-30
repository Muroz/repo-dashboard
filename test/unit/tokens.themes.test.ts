// ADR-0017 clause 4: the light (`:root`) and dark blocks set the same colours.

import { describe, expect, it } from 'vitest';
import { parseTokenBlocks, readTokenBlocks, type TokenBlocks, type TokenMap } from './helpers/parseTokens';

function colorKeys(tokens: TokenMap): string[] {
  return [...tokens.keys()].filter((name) => name.startsWith('--color-')).sort();
}

/** Tokens set in one block and not the other, labelled by the block that has them. */
function themeMismatches({ root, dark }: TokenBlocks): string[] {
  const light = colorKeys(root);
  const darkKeys = colorKeys(dark);
  return [
    ...light.filter((name) => !darkKeys.includes(name)).map((name) => `light only: ${name}`),
    ...darkKeys.filter((name) => !light.includes(name)).map((name) => `dark only: ${name}`),
  ];
}

describe('tokens.css themes', () => {
  it('sets semantic colours in both blocks', () => {
    const { root, dark } = readTokenBlocks();
    expect(colorKeys(root).length).toBeGreaterThan(0);
    expect(colorKeys(dark).length).toBeGreaterThan(0);
  });

  it('sets the same --color-* tokens in the light and dark blocks', () => {
    expect(themeMismatches(readTokenBlocks())).toEqual([]);
  });

  it('reports a colour set only in the light block', () => {
    const css = ':root{--color-a:#fff;--color-b:#000}@media (prefers-color-scheme: dark){:root{--color-a:#000}}';
    expect(themeMismatches(parseTokenBlocks(css))).toEqual(['light only: --color-b']);
  });

  it('reports a colour set only in the dark block', () => {
    const css = ':root{--color-a:#fff}@media (prefers-color-scheme: dark){:root{--color-a:#000;--color-c:#111}}';
    expect(themeMismatches(parseTokenBlocks(css))).toEqual(['dark only: --color-c']);
  });

  it('ignores non-colour tokens, which need no dark value', () => {
    const css = ':root{--color-a:#fff;--space-1:2px}@media (prefers-color-scheme: dark){:root{--color-a:#000}}';
    expect(themeMismatches(parseTokenBlocks(css))).toEqual([]);
  });
});
