// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  OpenersApi,
  RepoEntry,
  WorktreeDetails,
  WorktreeDetailsApi,
  WorktreeDetailsResult,
  WorktreeInfo,
  WorktreeRef,
} from '../../shared/types';
import type { NotesState } from '../hooks/useNotes';
import { createWorktreeRowsStore, WORKTREE_DETAILS_FAILED, type WorktreeRowsStore } from '../store/worktreeRowsStore';
import { NotesProvider } from './EntryNote';
import { OpenersProvider } from './OpenActions';
import * as fx from './repoCard/fixtures';
import { RepoCard } from './repoCard/RepoCard';
import { WorktreeRowsProvider } from './WorktreeList';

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

const FEATURE = `${fx.HOME}/Coding/with-worktrees-feature`;

const LOADED: WorktreeDetails = {
  head: { kind: 'branch', name: 'feature' },
  changes: { staged: 1, modified: 2, untracked: 0 },
  upstream: { name: 'origin/feature', ahead: 0, behind: 3 },
  lastCommit: { subject: 'Try the new parser', author: 'Ada Lovelace', date: '2026-11-28T12:00:00Z' },
};

/** A fake bridge whose replies the test settles by hand, in any order. */
function deferredApi() {
  const pending: { ref: WorktreeRef; resolve: (r: WorktreeDetailsResult) => void; reject: (e: unknown) => void }[] = [];
  const getWorktreeDetails = vi.fn(
    (ref: WorktreeRef) =>
      new Promise<WorktreeDetailsResult>((resolve, reject) => {
        pending.push({ ref, resolve, reject });
      }),
  );
  const api: WorktreeDetailsApi = { getWorktreeDetails, cancelWorktreeDetails: vi.fn(async () => {}) };
  return { api, getWorktreeDetails, pending };
}

/** Renders the card with its worktree section open, as after the user opens it. */
function renderCard(entry: RepoEntry, store: WorktreeRowsStore) {
  if (!store.isSectionOpen(entry.id)) store.toggleSection(entry.id);
  const ui = (current: RepoEntry) => (
    <OpenersProvider value={openers}>
      <NotesProvider value={notes}>
        <WorktreeRowsProvider value={store}>
          <RepoCard entry={current} now={fx.NOW} />
        </WorktreeRowsProvider>
      </NotesProvider>
    </OpenersProvider>
  );
  const view = render(ui(entry));
  return { rerender: (next: RepoEntry) => view.rerender(ui(next)), unmount: view.unmount };
}

const section = () => screen.getByRole('region', { name: /Current worktrees/ });
const rowFor = (path: string) =>
  within(section())
    .getAllByTestId('worktree')
    .find((row) => within(row).getByTestId('worktree-path').textContent === path)!;
const toggleFor = (path: string) => within(rowFor(path)).getByRole('button', { name: `Details for worktree ${path}` });

const withList = (worktrees: WorktreeInfo[]): RepoEntry => ({
  ...fx.withWorktrees,
  details: { ...fx.withWorktrees.details!, worktrees },
});

describe('WorktreeList', () => {
  it('heads the section "Current worktrees" with the number of worktrees', () => {
    renderCard(fx.withWorktrees, createWorktreeRowsStore(deferredApi().api));
    expect(within(section()).getByRole('heading').textContent).toBe('Current worktrees (4)');
    expect(within(section()).getAllByTestId('worktree')).toHaveLength(4);
  });

  it('shows every readable row closed, with no details and no git call', () => {
    const { api, getWorktreeDetails } = deferredApi();
    renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    for (const path of ['~/Coding/with-worktrees-feature', '~/Coding/with-worktrees-detached']) {
      expect(toggleFor(path).getAttribute('aria-expanded')).toBe('false');
    }
    expect(within(section()).queryByTestId('worktree-details')).toBeNull();
    expect(getWorktreeDetails).not.toHaveBeenCalled();
  });

  it('gives a prunable or missing row its label and no disclosure button', () => {
    const missingOnly = { path: `${fx.HOME}/Coding/wt-missing`, branch: 'm', prunable: false, missing: true };
    renderCard(withList([...fx.withWorktrees.details!.worktrees, missingOnly]), createWorktreeRowsStore(null));
    const expectations = [
      ['~/Coding/with-worktrees-gone', ['prunable', 'missing']],
      ['/Volumes/ext/with-worktrees-ext', ['prunable']],
      ['~/Coding/wt-missing', ['missing']],
    ] as const;
    for (const [path, labels] of expectations) {
      const row = rowFor(path);
      expect(within(row).queryByTestId('worktree-toggle')).toBeNull();
      expect(within(row).queryByRole('button', { name: /Details for worktree/ })).toBeNull();
      for (const label of labels) expect(within(row).getByText(label)).toBeTruthy();
      // The open actions stay.
      expect(within(row).getByRole('button', { name: `Open worktree ${path} in VS Code` })).toBeTruthy();
    }
  });

  it('loads on first expand: loading, then branch, counts, upstream pill and last commit, keeping the actions', async () => {
    const { api, getWorktreeDetails, pending } = deferredApi();
    renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    const path = '~/Coding/with-worktrees-feature';

    fireEvent.click(toggleFor(path));
    expect(toggleFor(path).getAttribute('aria-expanded')).toBe('true');
    const details = within(rowFor(path)).getByTestId('worktree-details');
    expect(toggleFor(path).getAttribute('aria-controls')).toBe(details.id);
    expect(within(details).getByRole('status', { name: 'Loading worktree details' })).toBe(
      within(details).getByTestId('worktree-row-skeleton'),
    );
    expect(getWorktreeDetails.mock.calls).toEqual([[{ repoId: fx.withWorktrees.id, index: 0 }]]);

    await act(async () => pending[0]!.resolve({ ok: true, details: LOADED }));
    const loaded = within(rowFor(path)).getByTestId('worktree-details');
    expect(within(loaded).queryByRole('status')).toBeNull();
    expect(within(loaded).getByTestId('branch').textContent).toBe('feature');
    expect(within(loaded).getByTestId('staged').textContent).toBe('1 staged');
    expect(within(loaded).getByTestId('modified').textContent).toBe('2 modified');
    expect(within(loaded).getByTestId('untracked').textContent).toBe('0 untracked');
    const pill = within(loaded).getByTestId('upstream-pill');
    expect(pill.textContent).toBe('3 behind');
    expect(pill.dataset.upstreamState).toBe('behind');
    expect(within(loaded).getByTestId('commit-subject').textContent).toBe('Try the new parser');
    expect(within(loaded).getByTestId('commit-author').textContent).toBe('Ada Lovelace');
    expect(within(loaded).getByTestId('commit-date').textContent).toBe('yesterday');

    for (const name of [`Open worktree ${path} in VS Code`, `Reveal worktree ${path} in Finder`]) {
      expect(within(rowFor(path)).getByRole('button', { name })).toBeTruthy();
    }
    fireEvent.click(within(rowFor(path)).getByRole('button', { name: `Open worktree ${path} in Terminal` }));
    expect(openers.openTerminal).toHaveBeenLastCalledWith(FEATURE);
  });

  it('shows Detached, Clean, No upstream and No commits yet for such a worktree', async () => {
    const { api, pending } = deferredApi();
    renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    fireEvent.click(toggleFor('~/Coding/with-worktrees-detached'));
    await act(async () =>
      pending[0]!.resolve({
        ok: true,
        details: {
          head: { kind: 'detached', shortHash: 'abc1234' },
          changes: { staged: 0, modified: 0, untracked: 0 },
          upstream: null,
          lastCommit: null,
        },
      }),
    );
    const details = within(rowFor('~/Coding/with-worktrees-detached')).getByTestId('worktree-details');
    expect(within(details).getByTestId('detached').textContent).toBe('Detached abc1234');
    expect(within(details).getByTestId('clean').textContent).toBe('Clean');
    expect(within(details).getByTestId('upstream-pill').textContent).toBe('No upstream');
    expect(within(details).getByTestId('commit').textContent).toBe('No commits yet');
  });

  it.each([
    { name: 'a refused request', settle: (p: ReturnType<typeof deferredApi>['pending'][number]) => p.resolve({ ok: false, code: 'UNAVAILABLE', state: 'missing', message: 'gone' }), text: 'gone' },
    { name: 'a rejected call', settle: (p: ReturnType<typeof deferredApi>['pending'][number]) => p.reject(new Error('x')), text: WORKTREE_DETAILS_FAILED },
  ])('shows an error for $name', async ({ settle, text }) => {
    const { api, pending } = deferredApi();
    renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    fireEvent.click(toggleFor('~/Coding/with-worktrees-feature'));
    await act(async () => settle(pending[0]!));
    const details = within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-details');
    expect(within(details).getByRole('alert').textContent).toBe(text);
  });

  it('keeps a row loading when main answers that its read was cancelled', async () => {
    const { api, pending } = deferredApi();
    renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    fireEvent.click(toggleFor('~/Coding/with-worktrees-feature'));
    await act(async () => pending[0]!.resolve({ cancelled: true }));
    const details = within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-details');
    expect(within(details).getByRole('status')).toBeTruthy();
    expect(within(details).queryByRole('alert')).toBeNull();
  });

  it('shows an error, and asks main nothing, for a row the repo no longer lists', () => {
    const { api, getWorktreeDetails } = deferredApi();
    const store = createWorktreeRowsStore(api);
    store.sync(fx.withWorktrees.id, fx.withWorktrees.details!.worktrees);
    store.toggle(fx.withWorktrees.id, '/not/listed');
    expect(store.get(fx.withWorktrees.id, '/not/listed').details).toEqual({
      status: 'error',
      message: WORKTREE_DETAILS_FAILED,
    });
    expect(getWorktreeDetails).not.toHaveBeenCalled();
  });

  it('shows an error on expand when no store is given', () => {
    render(
      <OpenersProvider value={openers}>
        <NotesProvider value={notes}>
          <RepoCard entry={fx.withWorktrees} now={fx.NOW} />
        </NotesProvider>
      </OpenersProvider>,
    );
    fireEvent.click(screen.getByTestId('worktrees-toggle'));
    fireEvent.click(toggleFor('~/Coding/with-worktrees-feature'));
    expect(within(rowFor('~/Coding/with-worktrees-feature')).getByRole('alert').textContent).toBe(WORKTREE_DETAILS_FAILED);
  });

  it('closes on a second click and reopens with the details it read, without another call', async () => {
    const { api, getWorktreeDetails, pending } = deferredApi();
    renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    const path = '~/Coding/with-worktrees-feature';
    fireEvent.click(toggleFor(path));
    await act(async () => pending[0]!.resolve({ ok: true, details: LOADED }));
    fireEvent.click(toggleFor(path));
    expect(toggleFor(path).getAttribute('aria-expanded')).toBe('false');
    expect(within(rowFor(path)).queryByTestId('worktree-details')).toBeNull();
    fireEvent.click(toggleFor(path));
    expect(within(rowFor(path)).getByTestId('branch').textContent).toBe('feature');
    expect(getWorktreeDetails).toHaveBeenCalledTimes(1);
  });

  it('keeps an open row open across a Refresh, reads it again and forgets rows no longer listed', async () => {
    const { api, getWorktreeDetails, pending } = deferredApi();
    const store = createWorktreeRowsStore(api);
    const view = renderCard(fx.withWorktrees, store);
    const feature = '~/Coding/with-worktrees-feature';
    const detached = '~/Coding/with-worktrees-detached';
    fireEvent.click(toggleFor(detached));
    await act(async () => pending[0]!.resolve({ ok: true, details: LOADED }));
    fireEvent.click(toggleFor(detached));
    fireEvent.click(toggleFor(feature));

    // A rerender with the same list, as after a filter change, reads nothing.
    view.rerender({ ...fx.withWorktrees });
    expect(getWorktreeDetails).toHaveBeenCalledTimes(2);

    // The Refresh lists the feature worktree again, as a new array, and drops
    // the detached one.
    const [first, , ...rest] = fx.withWorktrees.details!.worktrees;
    view.rerender(withList([{ ...first! }, ...rest]));
    expect(toggleFor(feature).getAttribute('aria-expanded')).toBe('true');
    expect(within(rowFor(feature)).getByRole('status')).toBeTruthy();
    expect(getWorktreeDetails.mock.calls.slice(2)).toEqual([[{ repoId: fx.withWorktrees.id, index: 0 }]]);
    // The reply to the read from before the Refresh is stale and must not show.
    await act(async () => pending[1]!.resolve({ ok: true, details: { ...LOADED, lastCommit: null } }));
    expect(within(rowFor(feature)).getByRole('status')).toBeTruthy();
    await act(async () =>
      pending[2]!.resolve({ ok: true, details: { ...LOADED, head: { kind: 'branch', name: 'fresh' } } }),
    );
    expect(within(rowFor(feature)).getByTestId('branch').textContent).toBe('fresh');

    // The detached worktree comes back in a later scan: its row starts closed.
    view.rerender(fx.withWorktrees);
    expect(toggleFor(detached).getAttribute('aria-expanded')).toBe('false');
    expect(store.get(fx.withWorktrees.id, `${fx.HOME}/Coding/with-worktrees-detached`)).toEqual({
      open: false,
      details: undefined,
    });
  });

  it.each([
    { name: 'details', first: { ok: true, details: LOADED } as const, shown: (row: HTMLElement) => within(row).getByTestId('branch').textContent, before: 'feature' },
    { name: 'an error', first: { ok: false, code: 'FAILED', message: 'git failed' } as const, shown: (row: HTMLElement) => within(row).getByRole('alert').textContent, before: 'git failed' },
  ])('keeps the $name an open row shows across a Refresh, with no skeleton, until the new read arrives', async ({ first, shown, before }) => {
    const { api, pending } = deferredApi();
    const view = renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    const feature = '~/Coding/with-worktrees-feature';
    fireEvent.click(toggleFor(feature));
    await act(async () => pending[0]!.resolve(first));
    const details = () => within(rowFor(feature)).getByTestId('worktree-details');
    expect(shown(details())).toBe(before);

    view.rerender(withList(fx.withWorktrees.details!.worktrees.map((w) => ({ ...w }))));
    expect(pending).toHaveLength(2);
    expect(within(details()).queryByRole('status')).toBeNull();
    expect(shown(details())).toBe(before);

    await act(async () => pending[1]!.resolve({ ok: true, details: { ...LOADED, head: { kind: 'branch', name: 'fresh' } } }));
    expect(within(details()).getByTestId('branch').textContent).toBe('fresh');
  });

  it('keeps an open row open when its card unmounts and mounts again with the same list', async () => {
    const { api, getWorktreeDetails, pending } = deferredApi();
    const store = createWorktreeRowsStore(api);
    const first = renderCard(fx.withWorktrees, store);
    fireEvent.click(toggleFor('~/Coding/with-worktrees-feature'));
    await act(async () => pending[0]!.resolve({ ok: true, details: LOADED }));
    first.unmount();
    renderCard(fx.withWorktrees, store);
    expect(toggleFor('~/Coding/with-worktrees-feature').getAttribute('aria-expanded')).toBe('true');
    expect(within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('branch').textContent).toBe('feature');
    expect(getWorktreeDetails).toHaveBeenCalledTimes(1);
  });

  it('drops a reply to a row closed while loading when a Refresh comes before it', async () => {
    const { api, getWorktreeDetails, pending } = deferredApi();
    const store = createWorktreeRowsStore(api);
    const view = renderCard(fx.withWorktrees, store);
    const feature = '~/Coding/with-worktrees-feature';
    fireEvent.click(toggleFor(feature));
    fireEvent.click(toggleFor(feature));

    const [first, ...rest] = fx.withWorktrees.details!.worktrees;
    view.rerender(withList([{ ...first! }, ...rest]));
    await act(async () => pending[0]!.resolve({ ok: true, details: LOADED }));
    expect(store.get(fx.withWorktrees.id, FEATURE)).toEqual({ open: false, details: undefined });

    // The next open reads again instead of showing the old reply.
    fireEvent.click(toggleFor(feature));
    expect(within(rowFor(feature)).getByRole('status')).toBeTruthy();
    expect(getWorktreeDetails).toHaveBeenCalledTimes(2);
  });

  it.each([{ flag: 'prunable' as const }, { flag: 'missing' as const }])(
    'drops a row that turns $flag on a Refresh, and drops the cached details of a closed row',
    async ({ flag }) => {
    const { api, getWorktreeDetails, pending } = deferredApi();
    const store = createWorktreeRowsStore(api);
    const view = renderCard(fx.withWorktrees, store);
    const feature = '~/Coding/with-worktrees-feature';
    const detached = '~/Coding/with-worktrees-detached';
    fireEvent.click(toggleFor(feature));
    fireEvent.click(toggleFor(detached));
    await act(async () => pending[0]!.resolve({ ok: true, details: LOADED }));
    await act(async () => pending[1]!.resolve({ ok: true, details: LOADED }));
    fireEvent.click(toggleFor(detached));

    const [featureWt, detachedWt, ...rest] = fx.withWorktrees.details!.worktrees;
    view.rerender(withList([{ ...featureWt!, [flag]: true }, { ...detachedWt! }, ...rest]));
    expect(within(rowFor(feature)).queryByTestId('worktree-toggle')).toBeNull();
    expect(within(rowFor(feature)).queryByTestId('worktree-details')).toBeNull();
    expect(store.get(fx.withWorktrees.id, FEATURE)).toEqual({ open: false, details: undefined });
    expect(getWorktreeDetails).toHaveBeenCalledTimes(2);

    // The closed row reads its details again on the next open.
    fireEvent.click(toggleFor(detached));
    expect(within(rowFor(detached)).getByRole('status')).toBeTruthy();
    expect(getWorktreeDetails).toHaveBeenCalledTimes(3);
    },
  );
});
