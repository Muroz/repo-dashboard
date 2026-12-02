// Measured in Chromium: the space between the toolbar's "Sort" text and its
// select comes from one spacing token in `tokens.css` (ADR-0017 clause 3).

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ListToolbar } from './ListToolbar';

afterEach(cleanup);

const SORT_GAP_TOKEN = '--space-4';
// The gap before it widened: the shared label gap, var(--space-3).
const OLD_SORT_LABEL_GAP_PX = 6;

function resolvePx(token: string): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  expect(value).toMatch(/^\d+(\.\d+)?px$/);
  return parseFloat(value);
}

function sortLabelGap(): number {
  render(
    <ListToolbar
      query=""
      onQueryChange={vi.fn()}
      prefs={{ filter: 'all', sort: 'name', typeFilter: [] }}
      onPrefsChange={vi.fn()}
      shown={0}
      total={0}
      lastFinishedScanRepos={[]}
    />,
  );
  const text = screen.getByText('Sort', { selector: 'span' }).getBoundingClientRect();
  const select = screen.getByRole('combobox', { name: 'Sort' }).getBoundingClientRect();
  return select.left - text.right;
}

describe('sort label spacing', () => {
  it(`puts ${SORT_GAP_TOKEN} between "Sort" and its select`, () => {
    expect(sortLabelGap()).toBe(resolvePx(SORT_GAP_TOKEN));
  });

  it('is wider than the old gap', () => {
    expect(sortLabelGap()).toBeGreaterThan(OLD_SORT_LABEL_GAP_PX);
  });
});
