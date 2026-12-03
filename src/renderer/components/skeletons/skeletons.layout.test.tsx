// ADR-0019 clauses 1 to 3, measured in Chromium: each skeleton is as tall as
// the content that replaces it, long text never grows a region, and an error
// takes the skeleton's space.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommitSummary, OpenersApi, RepoEntry, WorktreeDetails } from '../../../shared/types';
import type { NotesState } from '../../hooks/useNotes';
import { CommitList } from '../CommitListDisclosure';
import { EntryNote, NotesProvider } from '../EntryNote';
import { FetchHelpProvider } from '../FetchHelpDialog';
import { OpenersProvider } from '../OpenActions';
import * as fx from '../repoCard/fixtures';
import { RepoCard } from '../repoCard/RepoCard';
import { GIT_DETAILS_ROWS, NOTE_BAR_ROWS, WORKTREE_DETAILS_ROWS } from '../rowLayout';
import { FastForwardProvider } from '../UpdateButton';
import { RepoDetails } from '../RepoDetails';
import { CommitListSkeleton } from './CommitListSkeleton';
import { ErrorRows } from './ErrorRows';
import { GitDetailsSkeleton } from './GitDetailsSkeleton';
import { NotePreviewSkeleton } from './NotePreviewSkeleton';
import { WorktreeDetailsSkeleton } from './WorktreeDetailsSkeleton';

afterEach(cleanup);

/** `--row-height-sm` in px, read from the loaded tokens. */
function rowHeight(): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-height-sm'));
}

const openers: OpenersApi = {
  openInVSCode: vi.fn(async () => ({ ok: true as const })),
  revealInFinder: vi.fn(async () => ({ ok: true as const })),
  openTerminal: vi.fn(async () => ({ ok: true as const })),
};

function notesState(status: NotesState['status'], texts: Record<string, string> = {}): NotesState {
  return { status, texts: new Map(Object.entries(texts)), save: vi.fn(async () => ({ ok: true as const, note: null })) };
}

function withProviders(ui: ReactElement, notes = notesState('ready')) {
  return (
    <FetchHelpProvider>
      <OpenersProvider value={openers}>
        <NotesProvider value={notes}>{ui}</NotesProvider>
      </OpenersProvider>
    </FetchHelpProvider>
  );
}

/** Renders one element alone and returns its height. */
function heightOf(ui: ReactElement, testId: string): number {
  render(withProviders(ui));
  const height = screen.getByTestId(testId).offsetHeight;
  cleanup();
  return height;
}

function cardHeight(entry: RepoEntry, notes?: NotesState): number {
  render(withProviders(<RepoCard entry={entry} now={fx.NOW} />, notes));
  const height = screen.getByTestId('repo-card').offsetHeight;
  cleanup();
  return height;
}

const LONG_BRANCH = `feature/${'x'.repeat(292)}`;

const withLongBranch: RepoEntry = {
  ...fx.cleanWithUpstream,
  details: { ...fx.cleanWithUpstream.details!, head: { kind: 'branch', name: LONG_BRANCH } },
};

const LOADED_CARDS: [string, RepoEntry][] = [
  ['cleanWithUpstream', fx.cleanWithUpstream],
  ['dirty', fx.dirty],
  ['detached', fx.detached],
  ['emptyRepo', fx.emptyRepo],
  ['noRemote', fx.noRemote],
  ['noTypes', fx.noTypes],
  ['severalTypes', fx.severalTypes],
  ['fetchFailed', fx.fetchFailed],
  ['fetchSshKey', fx.fetchSshKey],
  ['withWorktrees', fx.withWorktrees],
  ['300-character branch', withLongBranch],
  [
    'a long fetch error',
    { ...fx.fetchFailed, details: { ...fx.fetchFailed.details!, fetchError: `git fetch failed: ${'fatal: '.repeat(80)}` } },
  ],
];

describe('GitDetailsSkeleton', () => {
  it('is GIT_DETAILS_ROWS rows of --row-height-sm tall', () => {
    expect(rowHeight()).toBe(24);
    expect(heightOf(<GitDetailsSkeleton />, 'git-details-skeleton')).toBe(GIT_DETAILS_ROWS * rowHeight());
  });

  it('shows as the loading status of a card without details', () => {
    render(withProviders(<RepoCard entry={fx.loading} now={fx.NOW} />));
    const card = screen.getByTestId('repo-card');
    expect(within(card).getByRole('status', { name: 'Loading details' })).toBe(
      within(card).getByTestId('git-details-skeleton'),
    );
  });

  it.each(LOADED_CARDS)('is as tall as the loaded details of %s', (_name, entry) => {
    const skeleton = heightOf(<GitDetailsSkeleton />, 'git-details-skeleton');
    render(withProviders(<RepoCard entry={entry} now={fx.NOW} />));
    expect(screen.getByTestId('git-details').offsetHeight).toBe(skeleton);
  });

  it.each(LOADED_CARDS)('keeps a card the same height from loading to the loaded %s', (_name, entry) => {
    expect(cardHeight(entry)).toBe(cardHeight(fx.loading));
  });
});

describe('a 300-character branch name (ADR-0019 clause 2)', () => {
  it('keeps the git details at the skeleton height and cuts the name on one line', () => {
    const skeleton = heightOf(<GitDetailsSkeleton />, 'git-details-skeleton');
    render(withProviders(<RepoCard entry={withLongBranch} now={fx.NOW} />));
    expect(screen.getByTestId('git-details').offsetHeight).toBe(skeleton);
    const branch = screen.getByTestId('branch');
    expect(LONG_BRANCH).toHaveLength(300);
    expect(branch.title).toBe(LONG_BRANCH);
    expect(branch.offsetHeight).toBeLessThanOrEqual(rowHeight());
    expect(branch.scrollWidth).toBeGreaterThan(branch.clientWidth);
  });
});

describe('a long Update error (ADR-0019 clause 2)', () => {
  it('keeps the git details at the skeleton height', async () => {
    const skeleton = heightOf(<GitDetailsSkeleton />, 'git-details-skeleton');
    const message = `git merge failed: ${'fatal: not possible to fast-forward. '.repeat(20)}`;
    const fastForward = {
      api: { fastForward: vi.fn(async () => ({ ok: false as const, code: 'FAILED' as const, message })) },
      enabled: true,
      onUpdated: vi.fn(),
    };
    render(
      withProviders(
        <FastForwardProvider value={fastForward}>
          <RepoCard entry={fx.behindOnly} now={fx.NOW} />
        </FastForwardProvider>,
      ),
    );
    fireEvent.click(screen.getByTestId('update-button'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Update' }));
    expect((await screen.findByTestId('update-error')).textContent).toBe(message);
    expect(screen.getByTestId('git-details').offsetHeight).toBe(skeleton);
  });
});

describe('a git details error (ADR-0019 clause 3)', () => {
  const longError: RepoEntry = { ...fx.failed, error: `git status failed: ${'fatal: bad object. '.repeat(60)}` };
  // A scan that finds no git ends loading entries with no message of their own.
  const { error: _error, ...noMessage } = fx.failed;

  it.each<[string, RepoEntry]>([
    ['a short message', fx.failed],
    ['a message longer than the rows', longError],
    ['no message', noMessage],
  ])('takes the skeleton height with %s', (_name, entry) => {
    const skeleton = heightOf(<GitDetailsSkeleton />, 'git-details-skeleton');
    render(withProviders(<RepoCard entry={entry} now={fx.NOW} />));
    const error = screen.getByTestId('git-details-error');
    expect(error.offsetHeight).toBe(skeleton);
    expect(error.textContent).toBe(entry.error ?? '');
    expect(error.title).toBe(entry.error ?? '');
    expect(screen.queryByTestId('git-details-skeleton')).toBeNull();
    cleanup();
    expect(cardHeight(entry)).toBe(cardHeight(fx.loading));
  });
});

const WORKTREE_LOADED: WorktreeDetails = {
  head: { kind: 'branch', name: LONG_BRANCH },
  changes: { staged: 1, modified: 2, untracked: 3 },
  upstream: { name: 'origin/feature', ahead: 1, behind: 2 },
  lastCommit: { subject: `Long subject ${'y'.repeat(300)}`, author: 'Ada Lovelace', date: '2026-11-28T12:00:00Z' },
};

describe('WorktreeDetailsSkeleton', () => {
  it("is WORKTREE_DETAILS_ROWS rows tall, like a worktree's RepoDetails and an error", () => {
    const skeleton = heightOf(<WorktreeDetailsSkeleton />, 'worktree-details-skeleton');
    expect(skeleton).toBe(WORKTREE_DETAILS_ROWS * rowHeight());
    const details = (loaded: WorktreeDetails) => (
      <RepoDetails details={loaded} now={fx.NOW} showUpdate={false} />
    );
    expect(heightOf(details(WORKTREE_LOADED), 'repo-details')).toBe(skeleton);
    const empty: WorktreeDetails = {
      head: { kind: 'detached', shortHash: 'abc1234' },
      changes: { staged: 0, modified: 0, untracked: 0 },
      upstream: null,
      lastCommit: null,
    };
    expect(heightOf(details(empty), 'repo-details')).toBe(skeleton);
    expect(heightOf(<ErrorRows rows={WORKTREE_DETAILS_ROWS} message="gone" testId="error" />, 'error')).toBe(skeleton);
  });
});

function commits(count: number): CommitSummary[] {
  return Array.from({ length: count }, (_, i) => ({
    shortHash: `abc${String(i).padStart(4, '0')}`,
    subject: i === 0 ? `A long subject ${'z'.repeat(300)}` : `Commit ${i}`,
    author: 'Ada',
    date: '2026-11-20T00:00:00Z',
  }));
}

describe('CommitListSkeleton', () => {
  it.each([
    ['3 commits', 3, commits(3), 0],
    ['no commits', 0, [], 0],
    ['more than the list holds', 150, commits(100), 50],
  ])('is as tall as the loaded list for %s', (_name, count, listed, more) => {
    const skeleton = heightOf(<CommitListSkeleton count={count} />, 'commit-list-skeleton');
    const loaded = heightOf(<CommitList label="Commits" commits={listed} more={more} now={fx.NOW} />, 'commit-list');
    expect(loaded).toBe(skeleton);
    expect(skeleton).toBe((Math.max(1, listed.length) + (more > 0 ? 1 : 0)) * rowHeight());
  });
});

describe('NotePreviewSkeleton', () => {
  const id = fx.cleanWithUpstream.id;
  const longNote = `Release ${'on Friday '.repeat(40)}\nsecond line`;

  it('is as tall as the note bar with a preview', () => {
    const skeleton = heightOf(<NotePreviewSkeleton />, 'note-preview-skeleton');
    expect(skeleton).toBe(NOTE_BAR_ROWS * rowHeight());

    render(withProviders(<EntryNote realpath={id} label="clean" />, notesState('ready', { [id]: longNote })));
    expect(screen.getByTestId('note-preview')).toBeTruthy();
    expect(screen.getByTestId('note-bar').offsetHeight).toBe(skeleton);
    cleanup();

    render(withProviders(<EntryNote realpath={id} label="clean" />, notesState('loading')));
    expect(screen.getByRole('status', { name: 'Loading note' })).toBeTruthy();
    expect(screen.getByTestId('note-bar').offsetHeight).toBe(skeleton);
  });

  it('keeps the card height from notes loading to a long note', () => {
    expect(cardHeight(fx.cleanWithUpstream, notesState('ready', { [id]: longNote }))).toBe(
      cardHeight(fx.cleanWithUpstream, notesState('loading')),
    );
  });
});
