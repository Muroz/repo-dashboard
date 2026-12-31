// The stats primitive measured in Chromium: every stat cell is
// `--plugin-stat-column-width` wide whatever its value's length, and a value
// wider than its column stays on one line and ends in an ellipsis (ADR-0019
// clause 2). In a container narrower than one column, the column shrinks to
// the container.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Stats } from '../../plugins/Stats';

afterEach(cleanup);

/** What `width` computes to when set to `var(token)`, so Chromium resolves the token chain. */
function tokenWidth(token: string): number {
  const probe = document.createElement('div');
  probe.style.setProperty('width', `var(${token})`);
  document.body.append(probe);
  const value = parseFloat(getComputedStyle(probe).width);
  probe.remove();
  expect(value).toBeGreaterThan(0);
  return value;
}

const VALUES = ['7', '1234', 'twelve chars', 'a value that runs to forty characters ok'];

it('gives each stat cell the column token width, and keeps a long value on one line with an ellipsis', () => {
  expect(VALUES.map((value) => value.length)).toEqual([1, 4, 12, 40]);
  render(<Stats primitive={{ type: 'stats', items: VALUES.map((value, index) => ({ label: `Stat ${index}`, value })) }} />);
  const column = tokenWidth('--plugin-stat-column-width');

  const values = screen.getAllByRole('definition');
  const cells = values.map((value) => value.parentElement!);
  for (const cell of cells) expect(cell.getBoundingClientRect().width).toBeCloseTo(column, 1);

  const long = values[3]!;
  const style = getComputedStyle(long);
  expect(style.whiteSpace).toBe('nowrap');
  expect(style.overflow).toBe('hidden');
  expect(style.textOverflow).toBe('ellipsis');
  // The text is wider than its box, so the ellipsis shows, and the box keeps one line's height.
  expect(long.scrollWidth).toBeGreaterThan(long.clientWidth);
  expect(long.getBoundingClientRect().height).toBeCloseTo(values[0]!.getBoundingClientRect().height, 1);
  expect(long.getBoundingClientRect().width).toBeCloseTo(column, 1);
  // Each value's full text is its tooltip, so a cut-off value can still be read.
  expect(values.map((value) => value.title)).toEqual(VALUES);
});

it('shrinks the column to fit a container narrower than the column token, at the full width otherwise', () => {
  const column = tokenWidth('--plugin-stat-column-width');
  const stats = <Stats primitive={{ type: 'stats', items: VALUES.map((value, index) => ({ label: `Stat ${index}`, value })) }} />;
  for (const [width, expected] of [
    ['calc(var(--plugin-stat-column-width) / 2)', column / 2],
    ['calc(var(--plugin-stat-column-width) * 2)', column],
  ] as const) {
    const { container, unmount } = render(<div style={{ width }}>{stats}</div>);
    const box = (container.firstElementChild as HTMLElement).getBoundingClientRect();
    for (const value of screen.getAllByRole('definition')) {
      const cell = value.parentElement!.getBoundingClientRect();
      expect(cell.width).toBeCloseTo(expected, 1);
      expect(cell.right).toBeLessThanOrEqual(box.right + 0.5);
    }
    unmount();
  }
});
