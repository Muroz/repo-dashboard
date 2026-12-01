// @vitest-environment jsdom
// ADR-0017 clause 5: each upstream state's pill and card edge take the status
// token that styles/upstreamTone.ts picks for it. StyleX passes dynamic values
// as inline custom properties, so the test reads the token names from the
// element's inline style.

import '../../src/renderer/notes/testDom';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenersApi, RepoEntry } from '../../src/shared/types';
import { NotesProvider } from '../../src/renderer/components/EntryNote';
import { OpenersProvider } from '../../src/renderer/components/OpenActions';
import * as fx from '../../src/renderer/components/repoCard/fixtures';
import { RepoCard } from '../../src/renderer/components/repoCard/RepoCard';

afterEach(cleanup);

const openers: OpenersApi = {
  openInVSCode: vi.fn(async () => ({ ok: true as const })),
  revealInFinder: vi.fn(async () => ({ ok: true as const })),
  openTerminal: vi.fn(async () => ({ ok: true as const })),
};

function renderCard(entry: RepoEntry) {
  render(
    <OpenersProvider value={openers}>
      <NotesProvider value={{ status: 'ready', texts: new Map(), save: vi.fn() }}>
        <RepoCard entry={entry} now={fx.NOW} />
      </NotesProvider>
    </OpenersProvider>,
  );
  return screen.getByTestId('repo-card');
}

/** Every value in the element's inline style, which is where StyleX puts dynamic values. */
function inlineValues(element: HTMLElement): string[] {
  const values: string[] = [];
  for (let i = 0; i < element.style.length; i += 1) {
    values.push(element.style.getPropertyValue(element.style.item(i)).trim());
  }
  return values.sort();
}

const ref = (token: string) => `var(${token})`;

describe('RepoCard upstream tone', () => {
  it.each([
    ['up to date', fx.upToDate, 'success', 'Up to date', false],
    ['ahead only', fx.aheadOnly, 'accent', '2 ahead', false],
    ['behind only', fx.behindOnly, 'warning', '3 behind', true],
    ['ahead and behind', fx.diverged, 'error', '2 ahead, 3 behind', true],
    ['no upstream', fx.noUpstream, 'neutral', 'No upstream', false],
  ] as const)('paints the %s pill with the %s status tokens', (_name, entry, tone, label, edged) => {
    const card = renderCard(entry);
    const pill = within(card).getByTestId('upstream-pill');

    expect(pill.textContent).toBe(label);
    expect(pill.getAttribute('data-tone')).toBe(tone);
    expect(card.getAttribute('data-tone')).toBe(tone);
    expect(inlineValues(pill)).toEqual(
      [ref(`--color-status-${tone}-bg`), ref(`--color-status-${tone}-fg`)].sort(),
    );
    expect(inlineValues(card)).toEqual(edged ? [ref(`--color-status-${tone}-fg`)] : []);
  });

  it('sets no tone while the details load', () => {
    const card = renderCard(fx.loading);
    expect(card.hasAttribute('data-tone')).toBe(false);
  });
});
