// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenResult, OpenTarget, OpenersApi, RepoEntry } from '../../shared/types';
import { NotesProvider } from '../components/EntryNote';
import { INSTALL_CODE_MESSAGE, OpenActions, OpenersProvider } from '../components/OpenActions';
import type { NotesState } from '../hooks/useNotes';
import * as fx from '../components/repoCard/fixtures';
import { RepoCard } from '../components/repoCard/RepoCard';

function fakeOpeners(result: () => Promise<OpenResult> = async () => ({ ok: true })) {
  return {
    openInVSCode: vi.fn((_target: OpenTarget) => result()),
    revealInFinder: vi.fn((_target: OpenTarget) => result()),
    openTerminal: vi.fn((_target: OpenTarget) => result()),
  } satisfies OpenersApi;
}

const notes: NotesState = { status: 'ready', texts: new Map(), save: vi.fn() };

function renderCard(entry: RepoEntry, openers = fakeOpeners()) {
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
  return { openers, card };
}

/** Lets the opener promise resolve and React apply the result. */
const settle = () => act(async () => {});

afterEach(cleanup);

const ACTIONS = [
  { button: 'Open', method: 'openInVSCode' },
  { button: 'Finder', method: 'revealInFinder' },
  { button: 'Terminal', method: 'openTerminal' },
] as const;

/** The entry's own actions; worktree rows come after it in the card. */
const entryActions = (card: HTMLElement) => within(card).getAllByTestId('open-actions')[0]!;

describe('OpenActions on a repo card', () => {
  it.each(ACTIONS)('the entry $button button sends the entry path to $method only', async ({ button, method }) => {
    const { openers, card } = renderCard(fx.withWorktrees);
    fireEvent.click(within(entryActions(card)).getByText(button));
    await settle();

    expect(openers[method]).toHaveBeenCalledTimes(1);
    expect(openers[method]).toHaveBeenCalledWith(fx.withWorktrees.path);
    for (const other of ACTIONS.filter((action) => action.method !== method)) {
      expect(openers[other.method]).not.toHaveBeenCalled();
    }
  });

  it('labels the buttons with the folder for screen readers', () => {
    const { card } = renderCard(fx.cleanWithUpstream);
    expect(within(card).getByRole('button', { name: 'Open clean in VS Code' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Reveal clean in Finder' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Open clean in Terminal' })).toBeTruthy();
  });

  it.each([fx.loading, fx.failed])('shows the entry actions before or without details: $status', async (entry) => {
    const { openers, card } = renderCard(entry);
    fireEvent.click(within(entryActions(card)).getByText('Open'));
    await settle();
    expect(openers.openInVSCode).toHaveBeenCalledWith(entry.path);
  });

  it.each(ACTIONS)("each worktree row's $button button sends { repoId, index }, never a path", async ({ button, method }) => {
    const { openers, card } = renderCard(fx.withWorktrees);
    const rows = within(card).getAllByTestId('worktree');
    const worktrees = fx.withWorktrees.details!.worktrees;
    expect(rows).toHaveLength(worktrees.length);

    for (const row of rows) fireEvent.click(within(row).getByText(button));
    await settle();

    // Prunable and missing rows keep their actions too (ADR-0020 clause 5).
    expect(openers[method].mock.calls).toEqual(worktrees.map((_, index) => [{ repoId: fx.withWorktrees.id, index }]));
    for (const [target] of openers[method].mock.calls) expect(Object.keys(target as object)).toEqual(['repoId', 'index']);
  });
});

describe('OpenActions results', () => {
  function renderActions(openers: OpenersApi) {
    render(
      <OpenersProvider value={openers}>
        <OpenActions target="/code/app" label="app" />
      </OpenersProvider>,
    );
  }

  it('explains how to install the code command when VS Code returns ENOENT', async () => {
    renderActions(fakeOpeners(async () => ({ ok: false, code: 'ENOENT' })));
    fireEvent.click(screen.getByText('Open'));
    await settle();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(INSTALL_CODE_MESSAGE);
    expect(alert.textContent).toContain("Command Palette → 'Shell Command: Install code command in PATH'");
  });

  it('tells the user to refresh when main rejects the path', async () => {
    renderActions(fakeOpeners(async () => ({ ok: false, code: 'UNKNOWN_PATH' })));
    fireEvent.click(screen.getByText('Terminal'));
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('not in the current scan');
  });

  it.each([
    ['a FAILED result', async (): Promise<OpenResult> => ({ ok: false, code: 'FAILED' })],
    ['a rejected call', async (): Promise<OpenResult> => Promise.reject(new Error('ipc closed'))],
  ])('shows a plain failure for %s', async (_name, result) => {
    renderActions(fakeOpeners(result));
    fireEvent.click(screen.getByText('Finder'));
    await settle();
    expect(screen.getByRole('alert').textContent).toBe('Could not open this folder.');
  });

  it('clears the message once an action succeeds', async () => {
    const results: OpenResult[] = [{ ok: false, code: 'ENOENT' }, { ok: true }];
    renderActions(fakeOpeners(async () => results.shift()!));
    fireEvent.click(screen.getByText('Open'));
    await settle();
    expect(screen.queryByRole('alert')).not.toBeNull();

    fireEvent.click(screen.getByText('Finder'));
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['a late failure after a newer success', async (): Promise<OpenResult> => ({ ok: false, code: 'ENOENT' }), { ok: true }, null],
    ['a late rejection after a newer success', async (): Promise<OpenResult> => Promise.reject(new Error('ipc closed')), { ok: true }, null],
    ['a late success after a newer failure', async (): Promise<OpenResult> => ({ ok: true }), { ok: false, code: 'FAILED' }, 'Could not open this folder.'],
  ] as const)('ignores %s', async (_name, staleResult, newResult, expected) => {
    let releaseStale!: () => void;
    const stale = new Promise<void>((resolve) => (releaseStale = resolve)).then(staleResult);
    const results = [stale, Promise.resolve(newResult as OpenResult)];
    renderActions(fakeOpeners(() => results.shift()!));

    fireEvent.click(screen.getByText('Open'));
    fireEvent.click(screen.getByText('Finder'));
    await settle();
    releaseStale();
    await settle();

    expect(screen.queryByRole('alert')?.textContent ?? null).toBe(expected);
  });

  it('fails loudly without a provider rather than rendering dead buttons', () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<OpenActions target="/code/app" label="app" />)).toThrow('OpenersProvider');
    errorLog.mockRestore();
  });
});
