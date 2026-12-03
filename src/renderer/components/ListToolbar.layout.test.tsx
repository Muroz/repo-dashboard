// Measured in Chromium: the space between the toolbar's "Sort" text and its
// dropdown comes from one spacing token in `tokens.css` (ADR-0017 clause 3),
// the dropdown keeps its size, and nothing covers its open list.

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import type { ListPrefs } from '../../shared/types';
import { ListToolbar } from './ListToolbar';

afterEach(cleanup);

const SORT_GAP_TOKEN = '--space-4';
// The gap before it widened: the shared label gap, var(--space-3).
const OLD_SORT_LABEL_GAP_PX = 6;

const SORT_LABELS = ['Name (A–Z)', 'Last commit (newest first)'];

function resolvePx(token: string): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  expect(value).toMatch(/^\d+(\.\d+)?px$/);
  return parseFloat(value);
}

/** The toolbar above a list, keeping the preferences it changes as the app does. */
function Toolbar() {
  const [prefs, setPrefs] = useState<ListPrefs>({ filter: 'all', sort: 'name', typeFilter: [] });
  return (
    <div style={{ fontFamily: 'var(--font-family-sans)' }}>
      <ListToolbar
        query=""
        onQueryChange={vi.fn()}
        prefs={prefs}
        onPrefsChange={(patch) => setPrefs((current) => ({ ...current, ...patch }))}
        shown={0}
        total={0}
      />
      <div style={{ height: 400, position: 'relative' }}>Repo cards</div>
    </div>
  );
}

const trigger = () => screen.getByRole('combobox', { name: 'Sort' });

/** Opens the list by keyboard. Radix focuses the chosen option once it has placed the list. */
async function openSort(): Promise<HTMLElement[]> {
  const chosen = trigger().textContent!;
  trigger().focus();
  await userEvent.keyboard('{Enter}');
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('option', { name: chosen })));
  return screen.getAllByRole('option');
}

function sortLabelGap(): number {
  render(<Toolbar />);
  const text = screen.getByText('Sort', { selector: 'span' }).getBoundingClientRect();
  return trigger().getBoundingClientRect().left - text.right;
}

describe('sort label spacing', () => {
  it(`puts ${SORT_GAP_TOKEN} between "Sort" and its dropdown`, () => {
    expect(sortLabelGap()).toBe(resolvePx(SORT_GAP_TOKEN));
  });

  it('is wider than the old gap', () => {
    expect(sortLabelGap()).toBeGreaterThan(OLD_SORT_LABEL_GAP_PX);
  });
});

describe('sort dropdown', () => {
  it('keeps its width and height, and shows the whole label, for every chosen option', async () => {
    render(<Toolbar />);
    const { width, height } = trigger().getBoundingClientRect();
    // Last to first, so that each choice changes the sort.
    for (const label of SORT_LABELS.toReversed()) {
      const options = await openSort();
      await userEvent.click(options.find((option) => option.textContent === label)!);
      await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
      expect(trigger().textContent).toBe(label);
      const box = trigger().getBoundingClientRect();
      expect([box.width, box.height]).toEqual([width, height]);
      const text = screen.getByTitle(label);
      expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth);
    }
  });

  it('lists every option in order, with nothing covering its centre', async () => {
    render(<Toolbar />);
    const options = await openSort();
    expect(options.map((option) => option.textContent)).toEqual(SORT_LABELS);
    for (const option of options) {
      const { left, top, width, height } = option.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      expect(option.contains(hit), `${option.textContent} is covered by ${hit?.outerHTML}`).toBe(true);
    }
  });
});
