// The worktree grid measured in Chromium: every column starts at the same
// `left` in every row (ADR-0020 clause 6), and a row's skeleton is exactly as
// tall as the row (ADR-0019 clause 1).

import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenersApi, RepoEntry, WorktreeInfo, WorktreeSummaryResult } from '../../../shared/types';
import type { NotesState } from '../../hooks/useNotes';
import { createWorktreeRowsStore } from '../../store/worktreeRowsStore';
import { NotesProvider } from '../EntryNote';
import { OpenersProvider } from '../OpenActions';
import * as fx from '../repoCard/fixtures';
import { RepoCard } from '../repoCard/RepoCard';
import { WorktreeRowsProvider } from '../WorktreeSection';

afterEach(cleanup);

const openers: OpenersApi = {
  openInVSCode: vi.fn(async () => ({ ok: true as const })),
  revealInFinder: vi.fn(async () => ({ ok: true as const })),
  openTerminal: vi.fn(async () => ({ ok: true as const })),
};

const notes: NotesState = { status: 'ready', texts: new Map(), save: vi.fn(async () => ({ ok: true as const, note: null })) };

function renderSection(worktrees: WorktreeInfo[], summaries: [string, WorktreeSummaryResult][]) {
  const entry: RepoEntry = {
    ...fx.withWorktrees,
    details: { ...fx.withWorktrees.details!, worktrees },
    worktreeSummaries: new Map(summaries),
  };
  const store = createWorktreeRowsStore(null);
  store.toggleSection(entry.id);
  render(
    <OpenersProvider value={openers}>
      <NotesProvider value={notes}>
        <WorktreeRowsProvider value={store}>
          <RepoCard entry={entry} now={fx.NOW} />
        </WorktreeRowsProvider>
      </NotesProvider>
    </OpenersProvider>,
  );
  return within(screen.getByTestId('worktree-grid'));
}

const summary = (staged: number, upstream: { ahead: number; behind: number } | null): WorktreeSummaryResult => ({
  summary: {
    head: { kind: 'branch', name: 'b' },
    changes: { staged, modified: 0, untracked: 0 },
    upstream: upstream === null ? null : { name: 'origin/b', ...upstream },
  },
});

const left = (element: Element) => element.getBoundingClientRect().left;

describe('the worktree grid (ADR-0020 clause 6)', () => {
  it('starts each of the five columns at the same left in 3 rows with different path lengths', () => {
    const paths = [`${fx.HOME}/a`, `${fx.HOME}/Coding/${'medium-'.repeat(4)}`, `${fx.HOME}/Coding/${'long-'.repeat(60)}`];
    const grid = renderSection(
      [
        { path: paths[0]!, branch: 'main', prunable: false, missing: false },
        { path: paths[1]!, branch: null, prunable: false, missing: false },
        { path: paths[2]!, branch: `feature/${'x'.repeat(80)}`, prunable: false, missing: false },
      ],
      [
        [paths[0]!, summary(0, null)],
        [paths[1]!, summary(12, { ahead: 3, behind: 0 })],
        [paths[2]!, summary(1, { ahead: 10, behind: 200 })],
      ],
    );
    const rows = grid.getAllByTestId('worktree');
    expect(rows).toHaveLength(3);

    const columns = {
      path: rows.map((row) => within(row).getByTestId('worktree-toggle')),
      branch: rows.map((row) => within(row).getByTestId('worktree-branch-cell')),
      changes: rows.map((row) => within(row).getByTestId('worktree-changes')),
      upstream: rows.map((row) => within(row).getByTestId('worktree-upstream').parentElement!),
      actions: rows.map((row) => within(row).getByTestId('open-actions').parentElement!),
    };
    const starts = Object.values(columns).map((cells) => {
      const lefts = cells.map(left);
      expect(new Set(lefts).size, `lefts ${lefts.join(', ')}`).toBe(1);
      return lefts[0]!;
    });
    // Five distinct columns, in order.
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
    expect(new Set(starts).size).toBe(5);
    // The long path cuts rather than pushing the branch column.
    const longPath = within(rows[2]!).getByTestId('worktree-path');
    expect(longPath.scrollWidth).toBeGreaterThan(longPath.clientWidth);
  });

  it('keeps the columns aligned when a row shows Prunable across changes and upstream', () => {
    const paths = [`${fx.HOME}/one`, `${fx.HOME}/two-longer`];
    const grid = renderSection(
      [
        { path: paths[0]!, branch: 'main', prunable: false, missing: false },
        { path: paths[1]!, branch: 'gone', prunable: true, missing: false },
      ],
      [[paths[0]!, summary(0, null)]],
    );
    const [ok, prunable] = grid.getAllByTestId('worktree');
    expect(left(within(prunable!).getByTestId('worktree-state'))).toBe(left(within(ok!).getByTestId('worktree-changes')));
    expect(left(within(prunable!).getByTestId('open-actions'))).toBe(left(within(ok!).getByTestId('open-actions')));
  });
});

describe('WorktreeRowSkeleton (ADR-0019 clause 1)', () => {
  const PATH = `${fx.HOME}/Coding/wt`;
  const list: WorktreeInfo[] = [{ path: PATH, branch: 'feature', prunable: false, missing: false }];

  function heightOf(summaries: [string, WorktreeSummaryResult][], testId: string): number {
    const grid = renderSection(list, summaries);
    const height = grid.getByTestId(testId).offsetHeight;
    cleanup();
    return height;
  }

  it.each<[string, WorktreeSummaryResult]>([
    ['a dirty summary with an upstream', summary(5, { ahead: 2, behind: 3 })],
    ['a clean summary with no upstream', summary(0, null)],
    ['a failed summary', { error: `git status failed: ${'fatal: '.repeat(40)}` }],
  ])('is as tall as the row with %s', (_name, result) => {
    const skeleton = heightOf([], 'worktree-row-skeleton');
    const rowHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-height-md'));
    expect(skeleton).toBe(rowHeight);
    expect(heightOf([[PATH, result]], 'worktree')).toBe(skeleton);
  });

  it('is as tall as a prunable row', () => {
    const skeleton = heightOf([], 'worktree-row-skeleton');
    const grid = renderSection([{ ...list[0]!, prunable: true }], []);
    expect(grid.getByTestId('worktree').offsetHeight).toBe(skeleton);
  });
});
