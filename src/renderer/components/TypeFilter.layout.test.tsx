// Measured in Chromium: the type filter's row wraps its toggles and keeps one
// height however many types it shows, so a scan end can't move the list below
// it (ADR-0022).

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectType } from '../../shared/types';
import { selectSizingTypes } from '../selectors/repoList';
import * as fx from './repoCard/fixtures';
import { TypeFilter } from './TypeFilter';

afterEach(cleanup);

const ALL = selectSizingTypes();

/** Renders the row in a container `width` pixels wide, in the app's font, with a toggle for each of `types`. */
function renderRow(width: number, types: readonly ProjectType[], selected: readonly ProjectType[] = []) {
  cleanup();
  const entry = { ...fx.cleanWithUpstream, details: { ...fx.cleanWithUpstream.details!, projectTypes: [...types] } };
  render(
    <div style={{ fontFamily: 'var(--font-family-sans)', width }}>
      <TypeFilter lastFinishedScanRepos={[entry]} selected={selected} onChange={() => {}} />
    </div>,
  );
  const row = screen.getByTestId('type-filter-row');
  const toggles = within(row).queryAllByRole('button');
  expect(toggles).toHaveLength(types.length);
  return { row, toggles, height: row.getBoundingClientRect().height };
}

describe('type filter row', () => {
  it('wraps all eleven toggles inside a 480px row', () => {
    const { row, toggles } = renderRow(480, ALL);
    expect(toggles).toHaveLength(11);
    const boxes = toggles.map((toggle) => toggle.getBoundingClientRect());
    expect(new Set(boxes.map((box) => box.top)).size).toBeGreaterThan(1);
    const { right } = row.getBoundingClientRect();
    expect(boxes.filter((box) => box.right > right)).toEqual([]);
    expect(row.scrollWidth).toBe(row.clientWidth);
  });

  it.each([480, 1200])('is as tall with zero or one type as with all eleven at %ipx', (width) => {
    const heights = [[], ALL.slice(0, 1), ALL].map((types) => renderRow(width, types).height);
    expect(heights[0]).toBeGreaterThan(0);
    expect(heights).toEqual([heights[0], heights[0], heights[0]]);
  });

  // Pressed toggles have wider text, so at some widths they wrap onto a line
  // that the same toggles unpressed don't need.
  it('is as tall with every type pressed as with none shown, at any width', () => {
    for (let width = 200; width <= 800; width += 4) {
      expect(renderRow(width, ALL, ALL).height, `${width}px`).toBe(renderRow(width, []).height);
    }
  });
});
