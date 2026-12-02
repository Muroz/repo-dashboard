// @vitest-environment jsdom
// ADR-0017 clause 5: the Legend's swatches use the card's colours. Each
// project type swatch takes its `--color-badge-<type>-*` pair, and each
// upstream state swatch takes the status tone `styles/upstreamTone.ts` picks for
// it. StyleX passes dynamic values as inline custom properties, so the test
// reads the token names from each swatch's inline style.

import * as stylex from '@stylexjs/stylex';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ALL_PROJECT_TYPES, type ProjectType } from '../../src/shared/types';
import { badgeStyles } from '../../src/renderer/components/badgeStyles';
import { LegendDialog } from '../../src/renderer/components/LegendDialog';
import { upstreamPillStyle } from '../../src/renderer/repo/upstreamColors';
import { UPSTREAM_TONE } from '../../src/renderer/styles/upstreamTone';
import { typeColorStyle } from '../../src/renderer/theme/projectTypeColors';

afterEach(cleanup);

function openLegend() {
  render(<LegendDialog />);
  const button = screen.getByRole('button', { name: 'Legend' });
  act(() => button.focus());
  fireEvent.click(button);
  return screen.getByRole('dialog', { name: 'Legend' });
}

function inlineValues(element: HTMLElement): string[] {
  const values: string[] = [];
  for (let i = 0; i < element.style.length; i += 1) {
    values.push(element.style.getPropertyValue(element.style.item(i)).trim());
  }
  return values.sort();
}

const pair = (prefix: string) => [`var(${prefix}-bg)`, `var(${prefix}-fg)`].sort();

describe('Legend swatches', () => {
  it('paints each project type with its badge token pair, as the card badge does', () => {
    const dialog = openLegend();
    const swatches = within(dialog).getAllByTestId('legend-type-swatch');
    expect(swatches.map((swatch) => swatch.getAttribute('data-type'))).toEqual([...ALL_PROJECT_TYPES]);
    for (const swatch of swatches) {
      const type = swatch.getAttribute('data-type') as ProjectType;
      expect(inlineValues(swatch)).toEqual(pair(`--color-badge-${type}`));
      expect(swatch.className).toBe(stylex.props(badgeStyles.badge, typeColorStyle(type)).className);
    }
  });

  // The tones are spelled out, so a change to `upstreamTone.ts` that breaks the
  // ADR's mapping fails here as well as in its own test.
  it.each([
    ['upToDate', 'success', 'Up to date'],
    ['ahead', 'accent', '2 ahead'],
    ['behind', 'warning', '1 behind'],
    ['diverged', 'error', '2 ahead, 1 behind'],
    ['none', 'neutral', 'No upstream'],
  ] as const)('paints the %s swatch with the %s status tokens', (state, tone, label) => {
    const dialog = openLegend();
    const swatch = within(dialog)
      .getAllByTestId('legend-upstream-swatch')
      .find((element) => element.getAttribute('data-upstream-state') === state);
    expect(swatch).toBeDefined();
    expect(UPSTREAM_TONE[state]).toBe(tone);
    expect(swatch!.getAttribute('data-tone')).toBe(tone);
    expect(swatch!.textContent).toBe(label);
    expect(inlineValues(swatch!)).toEqual(pair(`--color-status-${tone}`));
    expect(swatch!.className).toBe(stylex.props(badgeStyles.badge, upstreamPillStyle(state)).className);
  });

  it('groups the swatches under names the app already shows', () => {
    const dialog = openLegend();
    expect(within(dialog).getByRole('list', { name: 'Project type' })).toBeTruthy();
    expect(within(dialog).getAllByTestId('legend-upstream-swatch')).toHaveLength(5);
    expect(within(dialog).getByRole('list', { name: 'Upstream' })).toBeTruthy();
  });
});
