// ADR-0035 clause 4, drawn in Chromium: each card's swatch shows its own
// theme's colours whatever theme the page is in, and only the checked card has
// the accent ring.

import { cleanup, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { emulateColorScheme as emulate } from '../../../test/layout/emulateTheme';
import type { Theme } from '../../shared/types';
import { ThemePicker } from './ThemePicker';

type Scheme = 'light' | 'dark';
type Colors = Record<'surface' | 'text' | 'accent' | 'border', string>;

/** What a colour value draws as in the page's current theme. */
function drawn(value: string): string {
  const probe = document.createElement('div');
  probe.style.backgroundColor = value;
  document.body.append(probe);
  const color = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return color;
}

const pageColors = (): Colors => ({
  surface: drawn('var(--color-surface)'),
  text: drawn('var(--color-text)'),
  accent: drawn('var(--color-accent)'),
  border: drawn('var(--color-border)'),
});

/** The four colours one swatch draws: its fill, border, text line and accent bar. */
function swatchColors(swatch: Element): Colors {
  const [text, accent] = [...swatch.children].map((child) => getComputedStyle(child).backgroundColor);
  const style = getComputedStyle(swatch);
  return { surface: style.backgroundColor, text: text!, accent: accent!, border: style.borderTopColor };
}

const card = (name: string) => screen.getByRole('radio', { name }).closest('label')!;
const swatches = (name: string) => [...card(name).querySelectorAll('[data-swatch]')];

const themes: Partial<Record<Scheme, Colors>> = {};

beforeAll(async () => {
  for (const scheme of ['light', 'dark'] as const) {
    await emulate(scheme);
    themes[scheme] = pageColors();
  }
});

afterEach(cleanup);

afterAll(async () => {
  await emulate('');
});

describe('theme picker swatches', () => {
  it('reads two themes that differ, so the checks below mean something', () => {
    expect(themes.light).not.toEqual(themes.dark);
  });

  describe.each(['light', 'dark'] as const)('with the page in %s', (scheme) => {
    beforeAll(() => emulate(scheme));

    it('draws Light in light colours, Dark in dark colours and System as light then dark', () => {
      render(<ThemePicker value="system" onChange={vi.fn()} />);
      expect(swatches('Light').map(swatchColors)).toEqual([themes.light]);
      expect(swatches('Dark').map(swatchColors)).toEqual([themes.dark]);
      expect(swatches('System').map(swatchColors)).toEqual([themes.light, themes.dark]);
    });

    it.each(['light', 'dark', 'system'] as const)('rings only the checked card in the accent when %s is stored', (value: Theme) => {
      render(<ThemePicker value={value} onChange={vi.fn()} />);
      const borders = ['Light', 'Dark', 'System'].map((name) => getComputedStyle(card(name)).borderTopColor);
      const current = themes[scheme]!;
      const expected = (['light', 'dark', 'system'] as const).map((option) =>
        option === value ? current.accent : current.border,
      );
      expect(borders).toEqual(expected);
    });
  });
});
