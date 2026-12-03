// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenersApi, RepoEntry } from '../../shared/types';
import { glossary, TERMS } from '../glossary';
import type { NotesState } from '../hooks/useNotes';
import { NotesProvider } from './EntryNote';
import { OpenersProvider } from './OpenActions';
import * as fx from './repoCard/fixtures';
import { RepoCard } from './repoCard/RepoCard';

afterEach(cleanup);

const openers: OpenersApi = {
  openInVSCode: vi.fn(async () => ({ ok: true as const })),
  revealInFinder: vi.fn(async () => ({ ok: true as const })),
  openTerminal: vi.fn(async () => ({ ok: true as const })),
};

const notes: NotesState = {
  status: 'ready',
  texts: new Map(),
  save: vi.fn(async () => ({ ok: true as const, note: null })),
};

function renderCard(entry: RepoEntry) {
  render(
    <OpenersProvider value={openers}>
      <NotesProvider value={notes}>
        <RepoCard entry={entry} now={fx.NOW} />
      </NotesProvider>
    </OpenersProvider>,
  );
  const card = screen.getByTestId('repo-card');
  // The worktree section starts closed; open it so its rows render.
  const worktrees = within(card).queryByTestId('worktrees-toggle');
  if (worktrees !== null) fireEvent.click(worktrees);
  return card;
}

/** The label element on `card` whose own text is `text`. */
const labelFor = (card: HTMLElement, text: string) =>
  within(card).getByText((_content, element) => element?.getAttribute('tabindex') === '0' && element.textContent === text);

function expectExplained(label: HTMLElement, explanation: string) {
  const tooltip = screen.getByRole('tooltip');
  expect(tooltip.textContent).toBe(explanation);
  expect(label.getAttribute('aria-describedby')).toBe(tooltip.id);
}

describe('TermLabel on a card', () => {
  it('explains No upstream on keyboard focus, linked by aria-describedby', () => {
    const label = labelFor(renderCard(fx.noUpstream), 'No upstream');
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(label.hasAttribute('aria-describedby')).toBe(false);

    act(() => label.focus());
    expect(document.activeElement).toBe(label);
    expectExplained(label, glossary.noUpstream.explanation);

    act(() => label.blur());
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(label.hasAttribute('aria-describedby')).toBe(false);
  });

  it('shows the explanation on hover and hides it when the pointer leaves', () => {
    const label = labelFor(renderCard(fx.cleanWithUpstream), 'Clean');
    fireEvent.mouseEnter(label);
    expectExplained(label, glossary.clean.explanation);
    fireEvent.mouseLeave(label);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('hides the explanation on Escape and ignores other keys', () => {
    const label = labelFor(renderCard(fx.noRemote), 'No remote');
    act(() => label.focus());
    fireEvent.keyDown(label, { key: 'Enter' });
    expectExplained(label, glossary.noRemote.explanation);
    fireEvent.keyDown(label, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it.each([
    { term: 'prunable' as const, text: 'Prunable', worktree: { prunable: true, missing: false } },
    { term: 'missing' as const, text: 'Missing', worktree: { prunable: false, missing: true } },
  ])('explains $text on a worktree row on hover and focus', ({ term, text, worktree }) => {
    const entry: RepoEntry = {
      ...fx.withWorktrees,
      details: { ...fx.withWorktrees.details!, worktrees: [{ path: '/wt', branch: 'b', ...worktree }] },
    };
    const card = renderCard(entry);
    const label = within(within(card).getByTestId('worktree-state')).getByText(text);
    fireEvent.mouseEnter(label);
    expectExplained(label, glossary[term].explanation);
    fireEvent.mouseLeave(label);
    act(() => label.focus());
    expectExplained(label, glossary[term].explanation);
  });

  type Step = 'enter' | 'leave' | 'focus' | 'blur' | 'escape';
  const run: Record<Step, (label: HTMLElement) => void> = {
    enter: (label) => fireEvent.mouseEnter(label),
    leave: (label) => fireEvent.mouseLeave(label),
    focus: (label) => act(() => label.focus()),
    blur: (label) => act(() => label.blur()),
    escape: (label) => fireEvent.keyDown(label, { key: 'Escape' }),
  };

  it.each<[Step[], boolean]>([
    [['focus', 'enter', 'leave'], true],
    [['enter', 'focus', 'blur'], true],
    [['focus', 'enter', 'blur', 'leave'], false],
    [['enter', 'focus', 'leave', 'blur'], false],
    [['enter', 'focus', 'escape'], false],
    [['focus', 'escape', 'enter'], true],
    [['enter', 'escape', 'leave', 'enter'], true],
    [['focus', 'escape', 'blur', 'focus'], true],
  ])('after %j the tooltip is open: %s', (steps, open) => {
    const label = labelFor(renderCard(fx.noUpstream), 'No upstream');
    for (const step of steps) run[step](label);
    if (open) expectExplained(label, glossary.noUpstream.explanation);
    else expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('makes every card and worktree label focusable with its own explanation', () => {
    const shown = new Set<string>();
    // `withWorktrees` has no worktree that is only missing; a prunable one shows Prunable.
    const missingWorktree: RepoEntry = {
      ...fx.withWorktrees,
      details: { ...fx.withWorktrees.details!, worktrees: [{ path: '/wt', branch: 'b', prunable: false, missing: true }] },
    };
    for (const entry of [fx.cleanWithUpstream, fx.dirty, fx.detached, fx.noRemote, fx.withWorktrees, missingWorktree]) {
      const card = renderCard(entry);
      for (const label of card.querySelectorAll<HTMLElement>('[data-term]')) {
        const term = label.dataset.term as keyof typeof glossary;
        expect(label.tabIndex).toBe(0);
        const text = label.textContent;
        fireEvent.mouseEnter(label);
        expectExplained(label, glossary[term].explanation);
        // The open tooltip must not become part of the label's own text.
        expect(label.textContent).toBe(text);
        expect(label.contains(screen.getByRole('tooltip'))).toBe(false);
        fireEvent.mouseLeave(label);
        shown.add(term);
      }
      cleanup();
    }
    expect([...shown].sort()).toEqual([...TERMS].sort());
  });

  it('keeps the shown text unchanged while closed', () => {
    const card = renderCard(fx.cleanWithUpstream);
    expect(within(card).getByTestId('ahead').textContent).toBe('2 ahead');
    expect(card.querySelector('[data-term="remote"]')!.textContent).toBe('https://github.com/bob/app.git');
  });
});
