// @vitest-environment jsdom

// The "Current worktrees" section of a repo card (ADR-0020): one grid row per
// worktree, each expanding inline to the same `RepoDetails` the card shows.
// Column alignment and skeleton height need real layout, so they live in
// `WorktreeSection.layout.test.tsx`.

import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  OpenersApi,
  OpenTarget,
  RepoEntry,
  WorktreeDetails,
  WorktreeDetailsApi,
  WorktreeDetailsResult,
  WorktreeInfo,
  WorktreeRef,
  WorktreeSummaryResult,
} from '../../../shared/types';
import type { NotesState } from '../../hooks/useNotes';
import { UPSTREAM_COLORS, upstreamTone } from '../../repo/upstreamColors';
import { createWorktreeRowsStore, WORKTREE_DETAILS_FAILED, type WorktreeRowsStore } from '../../store/worktreeRowsStore';
import { NotesProvider } from '../EntryNote';
import { OpenersProvider } from '../OpenActions';
import { RepoDetails } from '../RepoDetails';
import * as fx from '../repoCard/fixtures';
import { RepoCard } from '../repoCard/RepoCard';
import { FastForwardProvider } from '../UpdateButton';
import { SUMMARY_FAILED_LABEL } from '../WorktreeRow';
import { WorktreeRowsProvider } from '../WorktreeSection';

// A pass-through spy, so a test can see which places render `RepoDetails`.
vi.mock('../RepoDetails', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../RepoDetails')>();
  return { ...actual, RepoDetails: vi.fn(actual.RepoDetails) };
});

afterEach(cleanup);

function fakeOpeners() {
  const ok = async () => ({ ok: true as const });
  return {
    openInVSCode: vi.fn((_target: OpenTarget) => ok()),
    revealInFinder: vi.fn((_target: OpenTarget) => ok()),
    openTerminal: vi.fn((_target: OpenTarget) => ok()),
  } satisfies OpenersApi;
}

let openers = fakeOpeners();
beforeEach(() => {
  openers = fakeOpeners();
  vi.mocked(RepoDetails).mockClear();
});

const notes: NotesState = { status: 'ready', texts: new Map(), save: vi.fn(async () => ({ ok: true as const, note: null })) };

const FEATURE = `${fx.HOME}/Coding/with-worktrees-feature`;
const DETACHED = `${fx.HOME}/Coding/with-worktrees-detached`;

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
  const cancelWorktreeDetails = vi.fn(async (_ref: WorktreeRef) => {});
  const api: WorktreeDetailsApi = { getWorktreeDetails, cancelWorktreeDetails };
  return { api, getWorktreeDetails, cancelWorktreeDetails, pending };
}

const fastForward = { api: { fastForward: vi.fn() }, enabled: true, onUpdated: vi.fn() };

/** Renders the card with its worktree section open, as after the user opens it. */
function renderCard(entry: RepoEntry, store: WorktreeRowsStore = createWorktreeRowsStore(deferredApi().api)) {
  if (!store.isSectionOpen(entry.id)) store.toggleSection(entry.id);
  const ui = (current: RepoEntry) => (
    <OpenersProvider value={openers}>
      <NotesProvider value={notes}>
        <FastForwardProvider value={fastForward}>
          <WorktreeRowsProvider value={store}>
            <RepoCard entry={current} now={fx.NOW} />
          </WorktreeRowsProvider>
        </FastForwardProvider>
      </NotesProvider>
    </OpenersProvider>
  );
  const view = render(ui(entry));
  return { card: screen.getByTestId('repo-card'), rerender: (next: RepoEntry) => view.rerender(ui(next)) };
}

const section = () => screen.getByRole('region', { name: 'Current worktrees' });
const rows = () => within(section()).getAllByTestId('worktree');
const rowFor = (shown: string) => rows().find((row) => within(row).getByTestId('worktree-path').textContent === shown)!;
const toggleFor = (shown: string) => within(rowFor(shown)).getByRole('button', { name: `Details for worktree ${shown}` });

const ROW_ACTIONS = ['Open', 'Reveal in Finder', 'Open Terminal'] as const;
/** A row's Open, Reveal in Finder and Open Terminal buttons, in that order. */
const rowActionButtons = (row: HTMLElement) => [
  within(row).getByText('Open') as HTMLButtonElement,
  within(row).getByRole('button', { name: 'Reveal in Finder' }) as HTMLButtonElement,
  within(row).getByRole('button', { name: 'Open Terminal' }) as HTMLButtonElement,
];

function withList(worktrees: WorktreeInfo[], summaries: [string, WorktreeSummaryResult][] = []): RepoEntry {
  return {
    ...fx.withWorktrees,
    details: { ...fx.withWorktrees.details!, worktrees },
    worktreeSummaries: new Map(summaries),
  };
}

const clean = { staged: 0, modified: 0, untracked: 0 };

describe('the section', () => {
  it('is headed exactly "Current worktrees" and holds one grid with a row per worktree', () => {
    renderCard(fx.withWorktrees);
    expect(within(section()).getByRole('heading').textContent).toBe('Current worktrees');
    expect(within(section()).getByTestId('worktrees-count').textContent).toBe('(4)');
    const grids = within(section()).getAllByTestId('worktree-grid');
    expect(grids).toHaveLength(1);
    expect(rows().every((row) => row.parentElement === grids[0])).toBe(true);
    expect(rows()).toHaveLength(4);
  });
});

describe('after the last worktree goes away (ADR-0028 clause 2)', () => {
  it('renders closed when worktrees come back, and opens only on a click', () => {
    const { api } = deferredApi();
    const store = createWorktreeRowsStore(api);
    const { card, rerender } = renderCard(fx.withWorktrees, store);
    expect(within(section()).getByTestId('worktrees-toggle').getAttribute('aria-expanded')).toBe('true');

    // Each step is what App does: reconcile on `scanFinished`, then render.
    const scanFinds = (entry: RepoEntry) => {
      act(() => store.reconcile(new Map([[entry.id, entry.details!.worktrees]])));
      rerender(entry);
    };
    scanFinds(withList([]));
    expect(within(card).queryByTestId('worktrees')).toBeNull();
    scanFinds(fx.withWorktrees);

    const toggle = within(section()).getByTestId('worktrees-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(section()).queryByTestId('worktree-grid')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(rows()).toHaveLength(4);
  });
});

describe('RepoDetails is the one details component (ADR-0020 clauses 1 and 7)', () => {
  it('renders in the card with showUpdate and in an expanded row without it', async () => {
    const { api, pending } = deferredApi();
    const { card } = renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    const calls = () => vi.mocked(RepoDetails).mock.calls.map(([props]) => props.showUpdate);
    expect(new Set(calls())).toEqual(new Set([true]));

    fireEvent.click(toggleFor('~/Coding/with-worktrees-feature'));
    await act(async () => pending[0]!.resolve({ ok: true, details: LOADED }));
    expect(calls()).toContain(false);
    const details = within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-details');
    expect(within(details).getAllByTestId('repo-details')).toHaveLength(1);
    // The card's own details are the other one.
    expect(within(card).getAllByTestId('repo-details')).toHaveLength(2);
  });

  it('shows no Update button inside an expanded row, even for a worktree that is only behind', async () => {
    const { api, pending } = deferredApi();
    const behindCard: RepoEntry = {
      ...fx.withWorktrees,
      details: { ...fx.withWorktrees.details!, upstream: { name: 'origin/main', ahead: 0, behind: 2 } },
    };
    const { card } = renderCard(behindCard, createWorktreeRowsStore(api));
    fireEvent.click(toggleFor('~/Coding/with-worktrees-feature'));
    await act(async () => pending[0]!.resolve({ ok: true, details: LOADED }));
    const details = within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-details');
    expect(within(details).getByTestId('behind').textContent).toBe('3 behind');
    expect(within(details).queryByTestId('update-button')).toBeNull();
    // The card itself still offers it, so the check above is not vacuous.
    expect(within(card).getAllByTestId('update-button')).toHaveLength(1);
  });

  // The commit-list read takes a path, and a row must send main no worktree path.
  it.each(['ahead', 'behind'] as const)('lists no %s commits inside an expanded row, while the card does', async (side) => {
    const { api, pending } = deferredApi();
    const upstream = { name: 'origin/main', ahead: 2, behind: 2 };
    const { card } = renderCard(
      { ...fx.withWorktrees, details: { ...fx.withWorktrees.details!, upstream } },
      createWorktreeRowsStore(api),
    );
    fireEvent.click(toggleFor('~/Coding/with-worktrees-feature'));
    await act(async () => pending[0]!.resolve({ ok: true, details: { ...LOADED, upstream } }));
    const details = within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-details');
    expect(within(details).getByTestId(side).textContent).toBe(`2 ${side}`);
    expect(within(details).queryByTestId(`${side}-commits-button`)).toBeNull();
    expect(within(card).getAllByTestId(`${side}-commits-button`)).toHaveLength(1);
  });
});

describe('row cells', () => {
  it('shows the path from worktreeDisplayPath, on one line, with the full path in title', () => {
    const inside = `${fx.withWorktrees.id}/.worktrees/fix`;
    renderCard(
      withList(
        [
          { path: inside, branch: 'fix', prunable: false, missing: false },
          { path: FEATURE, branch: 'feature', prunable: false, missing: false },
          { path: '/srv/elsewhere', branch: 'x', prunable: false, missing: false },
        ],
        [inside, FEATURE, '/srv/elsewhere'].map((path) => [path, { summary: { head: { kind: 'branch', name: 'b' }, changes: clean, upstream: null } }]),
      ),
    );
    const paths = rows().map((row) => within(row).getByTestId('worktree-path'));
    expect(paths.map((path) => path.textContent)).toEqual(['.worktrees/fix', '~/Coding/with-worktrees-feature', '/srv/elsewhere']);
    expect(paths.map((path) => path.title)).toEqual([inside, FEATURE, '/srv/elsewhere']);
  });

  it('shows the branch name, or Detached', () => {
    renderCard(fx.withWorktrees);
    expect(within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-branch').textContent).toBe('feature');
    expect(within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-branch').title).toBe('feature');
    const detached = rowFor('~/Coding/with-worktrees-detached');
    expect(within(detached).getByTestId('worktree-branch-cell').textContent).toBe('Detached');
    expect(within(detached).queryByTestId('worktree-branch')).toBeNull();
  });

  it('shows Clean, or the staged, modified and untracked counts', () => {
    renderCard(fx.withWorktrees);
    const feature = within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-changes');
    expect(['staged', 'modified', 'untracked'].map((id) => within(feature).getByTestId(id).textContent)).toEqual([
      '1 staged',
      '2 modified',
      '3 untracked',
    ]);
    expect(within(feature).queryByTestId('clean')).toBeNull();
    const detached = within(rowFor('~/Coding/with-worktrees-detached')).getByTestId('worktree-changes');
    expect(detached.textContent).toBe('Clean');
  });

  it.each([
    { name: 'no upstream', upstream: null, state: 'none', label: 'No upstream' },
    { name: 'up to date', upstream: { name: 'o/f', ahead: 0, behind: 0 }, state: 'upToDate', label: 'Up to date' },
    { name: 'ahead', upstream: { name: 'o/f', ahead: 2, behind: 0 }, state: 'ahead', label: '2 ahead' },
    { name: 'behind', upstream: { name: 'o/f', ahead: 0, behind: 3 }, state: 'behind', label: '3 behind' },
    { name: 'diverged', upstream: { name: 'o/f', ahead: 2, behind: 3 }, state: 'diverged', label: '2 ahead, 3 behind' },
  ] as const)('shows a $name upstream with the card pill label and status token', ({ upstream, state, label }) => {
    renderCard(
      withList(
        [{ path: FEATURE, branch: 'feature', prunable: false, missing: false }],
        [[FEATURE, { summary: { head: { kind: 'branch', name: 'feature' }, changes: clean, upstream } }]],
      ),
    );
    const pill = within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-upstream');
    expect(pill.textContent).toBe(label);
    expect(pill.dataset.upstreamState).toBe(state);
    expect(pill.dataset.tone).toBe(upstreamTone(state));
    const painted = Array.from({ length: pill.style.length }, (_, i) => pill.style.getPropertyValue(pill.style.item(i)).trim());
    expect(painted.sort()).toEqual([UPSTREAM_COLORS[state].bg, UPSTREAM_COLORS[state].fg].sort());
  });

  it('shows a failed summary as a short label with the message in title', () => {
    renderCard(withList([{ path: FEATURE, branch: 'feature', prunable: false, missing: false }], [[FEATURE, { error: 'git status failed' }]]));
    const error = within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-summary-error');
    expect(error.textContent).toBe(SUMMARY_FAILED_LABEL);
    expect(error.title).toBe('git status failed');
    expect(within(rowFor('~/Coding/with-worktrees-feature')).queryByTestId('worktree-changes')).toBeNull();
  });
});

describe('prunable and missing rows (ADR-0020 clause 5)', () => {
  const MISSING = `${fx.HOME}/Coding/wt-missing`;

  it.each([
    { label: 'Prunable', shown: '~/Coding/with-worktrees-gone', index: 2, entry: fx.withWorktrees },
    { label: 'Prunable', shown: '/Volumes/ext/with-worktrees-ext', index: 3, entry: fx.withWorktrees },
    {
      label: 'Missing',
      shown: '~/Coding/wt-missing',
      index: 4,
      entry: withList([...fx.withWorktrees.details!.worktrees, { path: MISSING, branch: 'm', prunable: false, missing: true }], [
        ...fx.withWorktrees.worktreeSummaries!,
      ]),
    },
  ])('labels $shown $label in place of changes and upstream, disables expand and keeps the actions', async ({ label, shown, index, entry }) => {
    const { api, getWorktreeDetails } = deferredApi();
    renderCard(entry, createWorktreeRowsStore(api));
    const row = rowFor(shown);
    expect(within(row).getByTestId('worktree-state').textContent).toBe(label);
    expect(within(row).queryByTestId('worktree-changes')).toBeNull();
    expect(within(row).queryByTestId('worktree-upstream')).toBeNull();

    const toggle = within(row).getByTestId('worktree-toggle') as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(getWorktreeDetails).not.toHaveBeenCalled();

    for (const button of rowActionButtons(row)) {
      expect(button.disabled).toBe(false);
      fireEvent.click(button);
    }
    await act(async () => {});
    const ref = { repoId: fx.withWorktrees.id, index };
    expect(openers.openInVSCode).toHaveBeenCalledWith(ref);
    expect(openers.revealInFinder).toHaveBeenCalledWith(ref);
    expect(openers.openTerminal).toHaveBeenCalledWith(ref);
  });
});

describe('before the summary arrives (ADR-0019 clause 1)', () => {
  it('shows WorktreeRowSkeleton in place of the row, then the row', () => {
    const list = [{ path: FEATURE, branch: 'feature', prunable: false, missing: false }];
    const { rerender } = renderCard(withList(list));
    expect(within(section()).getByRole('status', { name: 'Loading worktree' })).toBe(
      within(section()).getByTestId('worktree-row-skeleton'),
    );
    expect(within(section()).queryByTestId('worktree')).toBeNull();

    rerender(withList(list, [[FEATURE, { summary: { head: { kind: 'branch', name: 'feature' }, changes: clean, upstream: null } }]]));
    expect(within(section()).queryByTestId('worktree-row-skeleton')).toBeNull();
    expect(rows()).toHaveLength(1);
  });

  it('shows no skeleton for a prunable or missing row, which never gets a summary', () => {
    renderCard(withList([{ path: FEATURE, branch: 'feature', prunable: true, missing: false }]));
    expect(within(section()).queryByTestId('worktree-row-skeleton')).toBeNull();
    expect(within(rows()[0]!).getByTestId('worktree-state').textContent).toBe('Prunable');
  });
});

describe('expanding a row (ADR-0020 clause 4)', () => {
  const expandedIn = (card: HTMLElement) =>
    within(card)
      .getAllByTestId('worktree-toggle')
      .filter((toggle) => toggle.getAttribute('aria-expanded') === 'true');

  it('opens a Disclosure below the row and reads { repoId, index }', async () => {
    const { api, getWorktreeDetails, pending } = deferredApi();
    renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    const toggle = toggleFor('~/Coding/with-worktrees-detached');
    fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const region = within(rowFor('~/Coding/with-worktrees-detached')).getByTestId('worktree-details');
    expect(toggle.getAttribute('aria-controls')).toBe(region.id);
    expect(toggle.nextElementSibling).toBe(region);
    expect(region.hasAttribute('data-open')).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(getWorktreeDetails.mock.calls).toEqual([[{ repoId: fx.withWorktrees.id, index: 1 }]]);
    expect(within(region).getByRole('status', { name: 'Loading worktree details' })).toBeTruthy();

    await act(async () => pending[0]!.resolve({ ok: true, details: { ...LOADED, head: { kind: 'detached', shortHash: 'abc1234' } } }));
    expect(within(region).getByTestId('detached').textContent).toBe('Detached abc1234');
    expect(within(region).getByTestId('commit-subject').textContent).toBe('Try the new parser');
    expect(within(region).getByTestId('behind').textContent).toBe('3 behind');
  });

  it('collapses the first row when a second opens, and cancels its read if it has not resolved', () => {
    const { api, getWorktreeDetails, cancelWorktreeDetails } = deferredApi();
    const { card } = renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    fireEvent.click(toggleFor('~/Coding/with-worktrees-feature'));
    expect(expandedIn(card)).toHaveLength(1);

    fireEvent.click(toggleFor('~/Coding/with-worktrees-detached'));
    expect(expandedIn(card)).toEqual([toggleFor('~/Coding/with-worktrees-detached')]);
    expect(toggleFor('~/Coding/with-worktrees-feature').getAttribute('aria-expanded')).toBe('false');
    expect(within(section()).getByTestId('worktree-grid').querySelectorAll('[aria-expanded="true"]')).toHaveLength(1);
    expect(cancelWorktreeDetails.mock.calls).toEqual([[{ repoId: fx.withWorktrees.id, index: 0 }]]);
    expect(getWorktreeDetails.mock.calls).toEqual([
      [{ repoId: fx.withWorktrees.id, index: 0 }],
      [{ repoId: fx.withWorktrees.id, index: 1 }],
    ]);
  });

  it('cancels nothing when the first row had already resolved', async () => {
    const { api, cancelWorktreeDetails, pending } = deferredApi();
    const { card } = renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    fireEvent.click(toggleFor('~/Coding/with-worktrees-feature'));
    await act(async () => pending[0]!.resolve({ ok: true, details: LOADED }));
    fireEvent.click(toggleFor('~/Coding/with-worktrees-detached'));
    expect(expandedIn(card)).toHaveLength(1);
    expect(cancelWorktreeDetails).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'a refused request', settle: (p: ReturnType<typeof deferredApi>['pending'][number]) => p.resolve({ ok: false, code: 'FAILED', message: 'git failed' }), text: 'git failed' },
    { name: 'a rejected call', settle: (p: ReturnType<typeof deferredApi>['pending'][number]) => p.reject(new Error('x')), text: WORKTREE_DETAILS_FAILED },
  ])('shows an error in the details space for $name', async ({ settle, text }) => {
    const { api, pending } = deferredApi();
    renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    fireEvent.click(toggleFor('~/Coding/with-worktrees-feature'));
    await act(async () => settle(pending[0]!));
    const region = within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-details');
    expect(within(region).getByRole('alert').textContent).toBe(text);
    expect(within(region).queryByRole('status')).toBeNull();
  });

  it('keeps a row loading when main answers that its read was cancelled', async () => {
    const { api, pending } = deferredApi();
    renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    fireEvent.click(toggleFor('~/Coding/with-worktrees-feature'));
    await act(async () => pending[0]!.resolve({ cancelled: true }));
    const region = within(rowFor('~/Coding/with-worktrees-feature')).getByTestId('worktree-details');
    expect(within(region).getByRole('status')).toBeTruthy();
    expect(within(region).queryByRole('alert')).toBeNull();
  });

  it('closes on a second click and reopens with the details it read, without another call', async () => {
    const { api, getWorktreeDetails, pending } = deferredApi();
    renderCard(fx.withWorktrees, createWorktreeRowsStore(api));
    const shown = '~/Coding/with-worktrees-feature';
    fireEvent.click(toggleFor(shown));
    await act(async () => pending[0]!.resolve({ ok: true, details: LOADED }));
    fireEvent.click(toggleFor(shown));
    expect(toggleFor(shown).getAttribute('aria-expanded')).toBe('false');
    expect(within(rowFor(shown)).getByTestId('worktree-details').hasAttribute('data-open')).toBe(false);
    fireEvent.click(toggleFor(shown));
    expect(within(rowFor(shown)).getByTestId('branch').textContent).toBe('feature');
    expect(getWorktreeDetails).toHaveBeenCalledTimes(1);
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
});

describe('hostile worktree fields (ADR-0020 clause 8)', () => {
  const HOSTILE = '<img src=x onerror=alert(1)>';

  it('renders a branch, path and details made of markup as text, creating no img', async () => {
    const path = `${fx.HOME}/Coding/${HOSTILE}`;
    const { api, pending } = deferredApi();
    const { card } = renderCard(
      withList(
        [{ path, branch: HOSTILE, prunable: false, missing: false }],
        [[path, { summary: { head: { kind: 'branch', name: HOSTILE }, changes: clean, upstream: { name: HOSTILE, ahead: 1, behind: 0 } } }]],
      ),
      createWorktreeRowsStore(api),
    );
    const row = rows()[0]!;
    expect(within(row).getByTestId('worktree-branch').textContent).toBe(HOSTILE);
    expect(within(row).getByTestId('worktree-path').textContent).toBe(`~/Coding/${HOSTILE}`);

    fireEvent.click(within(row).getByTestId('worktree-toggle'));
    await act(async () =>
      pending[0]!.resolve({
        ok: true,
        details: {
          head: { kind: 'branch', name: HOSTILE },
          changes: clean,
          upstream: { name: HOSTILE, ahead: 1, behind: 0 },
          lastCommit: { subject: HOSTILE, author: HOSTILE, date: HOSTILE },
        },
      }),
    );
    const region = within(row).getByTestId('worktree-details');
    expect(within(region).getByTestId('branch').textContent).toBe(HOSTILE);
    expect(within(region).getByTestId('commit-subject').textContent).toBe(HOSTILE);
    expect(card.querySelector('img')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
  });

  it('uses no raw-HTML prop in the section, row, details or skeleton files', () => {
    // Built from parts, so a grep of the diff for the prop finds no file at all.
    const rawHtmlProp = ['dangerously', 'Set', 'Inner', 'HTML'].join('');
    const files = [
      'src/renderer/components/WorktreeSection.tsx',
      'src/renderer/components/WorktreeRow.tsx',
      'src/renderer/components/RepoDetails.tsx',
      'src/renderer/components/worktreeGrid.ts',
      'src/renderer/components/skeletons/WorktreeRowSkeleton.tsx',
      'src/renderer/components/skeletons/WorktreeDetailsSkeleton.tsx',
      'src/renderer/components/repoCard/RepoCard.tsx',
      'src/renderer/components/OpenActions.tsx',
    ];
    for (const file of files) expect(readFileSync(file, 'utf8')).not.toContain(rawHtmlProp);
  });
});

describe('open actions (ADR-0020 clause 8)', () => {
  it.each([
    { button: 'Open', method: 'openInVSCode' },
    { button: 'Reveal in Finder', method: 'revealInFinder' },
    { button: 'Open Terminal', method: 'openTerminal' },
  ] as const)('$button sends exactly { repoId, index } for the row', async ({ button, method }) => {
    renderCard(fx.withWorktrees);
    fireEvent.click(rowActionButtons(rowFor('~/Coding/with-worktrees-detached'))[ROW_ACTIONS.indexOf(button)]!);
    await act(async () => {});
    expect(openers[method].mock.calls).toEqual([[{ repoId: fx.withWorktrees.id, index: 1 }]]);
    expect(openers[method].mock.calls.flat()).not.toContain(DETACHED);
  });

  // Mid-Refresh, main may resolve the index against a newer list than the row's.
  it.each([
    { name: 'stale', entry: { ...fx.withWorktrees, detailsStale: true as const }, disabled: true },
    { name: 'current', entry: fx.withWorktrees, disabled: false },
  ])('with $name details, every row action is disabled: $disabled', async ({ entry, disabled }) => {
    const { card } = renderCard(entry);
    const rowButtons = rows().flatMap(rowActionButtons);
    expect(rowButtons).toHaveLength(12);
    for (const button of rowButtons) {
      expect(button.disabled).toBe(disabled);
      fireEvent.click(button);
    }
    await act(async () => {});
    const sent = [openers.openInVSCode, openers.revealInFinder, openers.openTerminal].flatMap((spy) => spy.mock.calls);
    expect(sent).toHaveLength(disabled ? 0 : 12);
    // The card's own actions send its path, which main checks itself, so they stay on.
    const cardActions = within(card).getAllByTestId('open-actions')[0]!;
    expect(within(cardActions).getAllByRole('button').every((button) => !(button as HTMLButtonElement).disabled)).toBe(true);
  });
});
