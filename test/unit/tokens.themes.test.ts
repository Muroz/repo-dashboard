// ADR-0017 clause 4: the light (`:root`) and dark blocks set the same colours.
// ADR-0035 clauses 1 and 2: the theme picker's `--theme-preview-*` tokens live
// only in `:root` and hold what the real `--color-*` tokens resolve to.

import { describe, expect, it } from 'vitest';
import {
  parseTokenBlocks,
  readTokenBlocks,
  resolveToken,
  themeTokens,
  type Theme,
  type TokenBlocks,
  type TokenMap,
} from './helpers/parseTokens';

/** Page surface, primary text, accent and border: the colours a swatch shows. */
const PREVIEW_NAMES = ['surface', 'text', 'accent', 'border'] as const;

const THEMES: readonly Theme[] = ['light', 'dark'];
const PREVIEW_PREFIX = '--theme-preview-';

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

const previewName = (theme: Theme, name: string) => `${PREVIEW_PREFIX}${theme}-${name}`;

/**
 * Each preview token whose value differs from `--color-<name>` in its theme.
 * The preview is resolved in both themes, so one that points at a `--color-*`
 * token, and so changes with the theme, is caught too.
 */
function previewMismatches(blocks: TokenBlocks): string[] {
  return THEMES.flatMap((theme) =>
    PREVIEW_NAMES.flatMap((name) => {
      const expected = resolveToken(themeTokens(blocks, theme), `--color-${name}`);
      const preview = previewName(theme, name);
      if (!blocks.root.has(preview)) return [`${preview} is not declared`];
      return THEMES.flatMap((shown) => {
        const actual = resolveToken(themeTokens(blocks, shown), preview);
        return actual === expected ? [] : [`${preview} in ${shown}: ${actual}, want ${expected}`];
      });
    }),
  );
}

const previewKeys = (tokens: TokenMap) => [...tokens.keys()].filter((name) => name.startsWith(PREVIEW_PREFIX)).sort();

/** A small tokens.css whose previews all match; tests swap one value. */
function fixture(darkBlockExtra = ''): string {
  const colors = (prefix: string, value: string) => PREVIEW_NAMES.map((name) => `${prefix}${name}:${value};`).join('');
  return [
    ':root{--palette-light:#ffffff;--palette-dark:#000000;',
    colors('--color-', 'var(--palette-light)'),
    colors('--theme-preview-light-', '#ffffff'),
    colors('--theme-preview-dark-', '#000000'),
    '}@media (prefers-color-scheme: dark){:root{',
    colors('--color-', 'var(--palette-dark)'),
    darkBlockExtra,
    '}}',
  ].join('');
}

describe('theme preview tokens', () => {
  const blocks = readTokenBlocks();

  it('declares exactly the light and dark preview of each name under :root', () => {
    const expected = THEMES.flatMap((theme) => PREVIEW_NAMES.map((name) => previewName(theme, name))).sort();
    expect(previewKeys(blocks.root)).toEqual(expected);
  });

  it('names real semantic colours', () => {
    for (const name of PREVIEW_NAMES) expect(blocks.root.has(`--color-${name}`)).toBe(true);
  });

  it('holds what each --color-<name> resolves to in the named theme', () => {
    expect(previewMismatches(blocks)).toEqual([]);
  });

  it('declares no preview token in the dark block', () => {
    expect(previewKeys(blocks.dark)).toEqual([]);
  });

  describe('the check itself', () => {
    it('passes a fixture whose previews match', () => {
      expect(previewMismatches(parseTokenBlocks(fixture()))).toEqual([]);
    });

    it('fails when one light preview value changes', () => {
      const css = fixture().replace('--theme-preview-light-accent:#ffffff', '--theme-preview-light-accent:#fffffe');
      expect(previewMismatches(parseTokenBlocks(css))).toEqual([
        '--theme-preview-light-accent in light: #fffffe, want #ffffff',
        '--theme-preview-light-accent in dark: #fffffe, want #ffffff',
      ]);
    });

    it('fails when one dark preview value changes', () => {
      const css = fixture().replace('--theme-preview-dark-border:#000000', '--theme-preview-dark-border:#010101');
      expect(previewMismatches(parseTokenBlocks(css))).toEqual([
        '--theme-preview-dark-border in light: #010101, want #000000',
        '--theme-preview-dark-border in dark: #010101, want #000000',
      ]);
    });

    it('fails a preview that follows the current theme instead of holding a fixed value', () => {
      const css = fixture().replace('--theme-preview-dark-text:#000000', '--theme-preview-dark-text:var(--color-text)');
      expect(previewMismatches(parseTokenBlocks(css))).toEqual([
        '--theme-preview-dark-text in light: #ffffff, want #000000',
      ]);
    });

    it('fails a missing preview', () => {
      const css = fixture().replace('--theme-preview-light-surface:#ffffff;', '');
      expect(previewMismatches(parseTokenBlocks(css))).toEqual(['--theme-preview-light-surface is not declared']);
    });

    it('finds a preview declared in the dark block', () => {
      const css = fixture('--theme-preview-dark-surface:#000000;');
      expect(previewKeys(parseTokenBlocks(css).dark)).toEqual(['--theme-preview-dark-surface']);
    });
  });
});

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
