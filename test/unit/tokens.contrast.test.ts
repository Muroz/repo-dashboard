// ADR-0017 clause 6: every badge, status label and text-on-surface pair in
// tokens.css reaches 4.5:1 (WCAG AA, normal text) in both themes. A failing
// pair means a palette step needs to move, not this test.

import { describe, expect, it } from 'vitest';
import { ALL_PROJECT_TYPES } from '../../src/shared/types';
import { UPSTREAM_COLORS } from '../../src/renderer/repo/upstreamColors';
import { UPSTREAM_TONE } from '../../src/renderer/styles/upstreamTone';
import { contrastRatio, parseHex, readTokenBlocks, resolveToken, themeTokens, type Theme } from './helpers/parseTokens';

const AA = 4.5;
const THEMES: readonly Theme[] = ['light', 'dark'];
const REQUIRED_STATUSES = ['success', 'warning', 'error', 'neutral'] as const;

const blocks = readTokenBlocks();
const definedStatuses = [...blocks.root.keys()]
  .map((name) => /^--color-status-([a-z]+)-fg$/.exec(name)?.[1])
  .filter((tone): tone is string => tone !== undefined);
const statuses = [...new Set([...REQUIRED_STATUSES, ...Object.values(UPSTREAM_TONE), ...definedStatuses])];

type Pair = readonly [fg: string, bg: string];

/**
 * The hex colour you see when `top`, a hex or `rgb(r g b / a)` colour, is drawn
 * over the opaque hex colour `under`.
 */
function composite(top: string, under: string): string {
  const rgba = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*(?:[/,]\s*([\d.]+)\s*)?\)$/.exec(top.trim());
  const [r, g, b, a] = rgba === null ? [...parseHex(top), 1] : [...rgba.slice(1, 4).map(Number), Number(rgba[4] ?? 1)];
  const base = parseHex(under);
  return `#${[r, g, b]
    .map((channel, i) => Math.round(channel! * a! + base[i]! * (1 - a!)))
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('')}`;
}

const pairs: Pair[] = [
  ...ALL_PROJECT_TYPES.map((type): Pair => [`--color-badge-${type}-fg`, `--color-badge-${type}-bg`]),
  ...statuses.flatMap((tone): Pair[] => [
    [`--color-status-${tone}-fg`, `--color-status-${tone}-bg`],
    [`--color-status-${tone}-fg`, '--color-surface'],
  ]),
  ['--color-text', '--color-surface'],
  ['--color-text', '--color-surface-raised'],
  ['--color-text-muted', '--color-surface'],
  ['--color-text-muted', '--color-surface-raised'],
  // Controls, links and the selected view tab in the header.
  ['--color-control-text', '--color-control-bg'],
  ['--color-control-text', '--color-control-bg-hover'],
  // The highlighted option in a dropdown's list.
  ['--color-text', '--color-control-bg-hover'],
  ['--color-on-accent', '--color-accent'],
  ['--color-on-accent', '--color-accent-hover'],
  ['--color-button-primary-disabled-fg', '--color-button-primary-disabled-bg'],
  ['--color-link', '--color-surface-raised'],
  ['--color-link-hover', '--color-surface-raised'],
  ['--color-link', '--color-surface-hover'],
  ['--color-text', '--color-accent-subtle'],
  ['--color-text-muted', '--color-surface-hover'],
  // Plugin diff lines, on the code block's surface.
  ['--color-diff-added-fg', '--color-diff-added-bg'],
  ['--color-diff-removed-fg', '--color-diff-removed-bg'],
  ['--color-diff-hunk-fg', '--color-diff-hunk-bg'],
  ['--color-diff-context-fg', '--color-surface'],
  ['--color-diff-header-fg', '--color-surface'],
];

describe('tokens.css contrast', () => {
  describe.each(THEMES)('%s theme', (theme) => {
    const tokens = themeTokens(blocks, theme);

    it.each(pairs)('%s on %s reaches 4.5:1', (fg, bg) => {
      const ratio = contrastRatio(resolveToken(tokens, fg), resolveToken(tokens, bg));
      expect(ratio).toBeGreaterThanOrEqual(AA);
    });
  });

  it('covers every project type and every upstream tone', () => {
    for (const type of ALL_PROJECT_TYPES) expect(pairs).toContainEqual([`--color-badge-${type}-fg`, `--color-badge-${type}-bg`]);
    for (const tone of Object.values(UPSTREAM_TONE)) {
      expect(pairs).toContainEqual([`--color-status-${tone}-fg`, `--color-status-${tone}-bg`]);
    }
  });

  describe('the Up to date chip on a repo card, dark theme', () => {
    const tokens = themeTokens(blocks, 'dark');
    // The repo list draws each card on this token (`entry` in RepoList.tsx).
    const CARD_BACKGROUND = '--color-surface-raised';
    const tokenOf = (value: string) => {
      const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
      if (name === undefined) throw new Error(`not a single var(): ${value}`);
      return name;
    };

    it('reaches 4.5:1 with its background laid over the card', () => {
      const { fg, bg } = UPSTREAM_COLORS.upToDate;
      const chip = composite(resolveToken(tokens, tokenOf(bg)), resolveToken(tokens, CARD_BACKGROUND));
      expect(contrastRatio(resolveToken(tokens, tokenOf(fg)), chip)).toBeGreaterThanOrEqual(AA);
    });

    it('lays a translucent background over the card, and keeps an opaque one as it is', () => {
      expect(composite('rgb(255 255 255 / 0.5)', '#000000')).toBe('#808080');
      expect(composite('#052e16', '#1e293b')).toBe('#052e16');
    });
  });

  it('fails a pair whose token is missing', () => {
    const tokens = themeTokens(blocks, 'light');
    expect(() => resolveToken(tokens, '--color-badge-cobol-fg')).toThrow('--color-badge-cobol-fg is not defined');
  });
});
