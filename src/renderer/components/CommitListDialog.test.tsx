// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CommitSummary,
  CommitsApi,
  CommitsBetweenRequest,
  CommitsBetweenResult,
  OpenersApi,
  RepoEntry,
} from '../../shared/types';
import type { NotesState } from '../hooks/useNotes';
import { CommitCountButton, CommitsProvider } from './CommitListDialog';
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

const notes: NotesState = { status: 'ready', texts: new Map(), save: vi.fn(async () => ({ ok: true as const, note: null })) };

const AHEAD: CommitSummary[] = [
  { shortHash: 'aaa1111', subject: 'Add the list', author: 'Alan Turing', date: '2026-11-28T12:00:00Z' },
  { shortHash: 'bbb2222', subject: 'Start the list', author: 'Ada Lovelace', date: '2026-11-26T12:00:00Z' },
];
const BEHIND: CommitSummary[] = [
  { shortHash: 'ccc3333', subject: 'Fix upstream', author: 'Grace Hopper', date: '2026-11-29T09:00:00Z' },
];

function fakeCommits(reply?: (request: CommitsBetweenRequest) => Promise<CommitsBetweenResult>) {
  return {
    getCommitsBetween: vi.fn(
      reply ??
        (async ({ side }: CommitsBetweenRequest): Promise<CommitsBetweenResult> => ({
          ok: true,
          commits: side === 'ahead' ? AHEAD : BEHIND,
        })),
    ),
  } satisfies CommitsApi;
}

function renderCard(entry: RepoEntry, api: CommitsApi) {
  render(
    <OpenersProvider value={openers}>
      <CommitsProvider value={api}>
        <NotesProvider value={notes}>
          <RepoCard entry={entry} now={fx.NOW} />
        </NotesProvider>
      </CommitsProvider>
    </OpenersProvider>,
  );
  return screen.getByTestId('upstream-pill');
}

/** Lets the bridge promise resolve and React apply it. */
const settle = () => act(async () => {});

async function open(pill: HTMLElement, side: 'ahead' | 'behind', dialogName: string) {
  fireEvent.click(within(pill).getByTestId(`${side}-commits-button`));
  const dialog = screen.getByRole('dialog', { name: dialogName });
  await settle();
  return dialog;
}

const rows = (dialog: HTMLElement) =>
  within(dialog)
    .queryAllByTestId('listed-commit')
    .map((row) => ({
      hash: within(row).getByTestId('listed-commit-hash').textContent,
      subject: within(row).getByTestId('listed-commit-subject').textContent,
      author: within(row).getByTestId('listed-commit-author').textContent,
      relative: within(row).getByTestId('listed-commit-date').textContent,
      absolute: within(row).getByTestId('listed-commit-date').getAttribute('title'),
    }));

describe('the ahead and behind counts in the upstream pill', () => {
  it('are buttons with the pill text unchanged, and ask for no commits until clicked', () => {
    const api = fakeCommits();
    const pill = renderCard(fx.diverged, api);
    expect(pill.textContent).toBe('2 ahead, 3 behind');
    expect(within(pill).getAllByRole('button').map((button) => button.textContent)).toEqual(['2 ahead', '3 behind']);
    expect(api.getCommitsBetween).not.toHaveBeenCalled();
  });

  it.each([
    ['upToDate', fx.upToDate],
    ['noUpstream', fx.noUpstream],
    ['detached', fx.detached],
  ] as const)('are not shown on a %s pill', (_name, entry) => {
    expect(within(renderCard(entry, fakeCommits())).queryAllByRole('button')).toEqual([]);
  });

  it('lists the ahead commits with hash, subject, author and relative date, with the absolute date on hover', async () => {
    const api = fakeCommits();
    const pill = renderCard(fx.aheadOnly, api);
    expect(pill.textContent).toBe('2 ahead');

    const dialog = await open(pill, 'ahead', 'Commits ahead of origin/main');

    expect(api.getCommitsBetween.mock.calls).toEqual([[{ path: fx.aheadOnly.path, side: 'ahead' }]]);
    expect(rows(dialog)).toEqual([
      { hash: 'aaa1111', subject: 'Add the list', author: 'Alan Turing', relative: 'yesterday', absolute: '2026-11-28T12:00:00Z' },
      { hash: 'bbb2222', subject: 'Start the list', author: 'Ada Lovelace', relative: '3 days ago', absolute: '2026-11-26T12:00:00Z' },
    ]);
    expect(within(dialog).queryByTestId('more-commits')).toBeNull();
  });

  it('lists the behind commits', async () => {
    const api = fakeCommits();
    const pill = renderCard(fx.behindOnly, api);

    const dialog = await open(pill, 'behind', 'Commits behind origin/main');

    expect(api.getCommitsBetween.mock.calls).toEqual([[{ path: fx.behindOnly.path, side: 'behind' }]]);
    expect(rows(dialog)).toEqual([
      { hash: 'ccc3333', subject: 'Fix upstream', author: 'Grace Hopper', relative: '3 hours ago', absolute: '2026-11-29T09:00:00Z' },
    ]);
  });

  it('opens each side of a diverged pill on its own', async () => {
    const api = fakeCommits();
    const pill = renderCard(fx.diverged, api);

    const behind = await open(pill, 'behind', 'Commits behind origin/main');
    expect(rows(behind).map((row) => row.hash)).toEqual(['ccc3333']);
    fireEvent.click(within(behind).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    const ahead = await open(pill, 'ahead', 'Commits ahead of origin/main');
    expect(rows(ahead).map((row) => row.hash)).toEqual(['aaa1111', 'bbb2222']);
    expect(api.getCommitsBetween.mock.calls.map(([request]) => request.side)).toEqual(['behind', 'ahead']);
  });

  // The count comes from the last scan, so it can be stale by the time the
  // list loads: a commit, fetch or pull may have changed either side since.
  it.each([
    { name: 'past the first 100', side: 'behind', count: 130, loaded: 100, more: 'and 30 more' },
    { name: 'at exactly 100', side: 'ahead', count: 100, loaded: 100, more: null },
    { name: 'when the list is now shorter than the cap', side: 'behind', count: 130, loaded: 40, more: null },
    { name: 'when the scan count is now below the full list', side: 'ahead', count: 90, loaded: 100, more: null },
  ] as const)('says how many more commits there are $name', async ({ side, count, loaded, more }) => {
    const many = Array.from({ length: loaded }, (_, i) => ({ ...AHEAD[0]!, shortHash: `h${i}` }));
    const api = fakeCommits(async () => ({ ok: true, commits: many }));
    const upstream = { name: 'origin/main', ahead: side === 'ahead' ? count : 0, behind: side === 'behind' ? count : 0 };
    const entry: RepoEntry = { ...fx.aheadOnly, details: { ...fx.aheadOnly.details!, upstream } };

    const dialog = await open(renderCard(entry, api), side, `Commits ${side === 'ahead' ? 'ahead of' : 'behind'} origin/main`);

    expect(rows(dialog)).toHaveLength(loaded);
    expect(within(dialog).queryByTestId('more-commits')?.textContent ?? null).toBe(more);
  });

  it('shows a skeleton with one row per counted commit until the commits arrive', async () => {
    let resolve!: (result: CommitsBetweenResult) => void;
    const api = fakeCommits(() => new Promise((done) => (resolve = done)));
    const pill = renderCard(fx.aheadOnly, api);
    fireEvent.click(within(pill).getByTestId('ahead-commits-button'));
    const dialog = screen.getByRole('dialog');
    const skeleton = within(dialog).getByRole('status', { name: 'Loading commits' });
    expect(skeleton.children).toHaveLength(fx.aheadOnly.details!.upstream!.ahead);

    await act(async () => resolve({ ok: true, commits: AHEAD }));
    expect(within(dialog).queryByRole('status')).toBeNull();
    expect(rows(dialog)).toHaveLength(2);
  });

  it('shows No commits for an empty list', async () => {
    const api = fakeCommits(async () => ({ ok: true, commits: [] }));
    const dialog = await open(renderCard(fx.aheadOnly, api), 'ahead', 'Commits ahead of origin/main');
    expect(within(dialog).getByText('No commits.')).toBeTruthy();
  });

  it.each([
    ['UNKNOWN_PATH', async () => ({ ok: false, code: 'UNKNOWN_PATH' }) as const, 'This folder is not in the current scan. Refresh and try again.'],
    ['FAILED with git’s message', async () => ({ ok: false, code: 'FAILED', message: 'fatal: no upstream' }) as const, 'fatal: no upstream'],
    ['FAILED with no message', async () => ({ ok: false, code: 'FAILED' }) as const, 'Could not list the commits.'],
    ['a rejected promise', async () => Promise.reject(new Error('gone')), 'Could not list the commits.'],
  ] as const)('shows an error for %s', async (_name, reply, message) => {
    const api = fakeCommits(reply as () => Promise<CommitsBetweenResult>);
    const dialog = await open(renderCard(fx.aheadOnly, api), 'ahead', 'Commits ahead of origin/main');
    expect(within(dialog).getByRole('alert').textContent).toBe(message);
    expect(rows(dialog)).toEqual([]);
  });

  it('fetches again on each open and drops a reply that arrives after the close', async () => {
    const replies: ((result: CommitsBetweenResult) => void)[] = [];
    const api = fakeCommits(() => new Promise((done) => replies.push(done)));
    const pill = renderCard(fx.aheadOnly, api);

    fireEvent.click(within(pill).getByTestId('ahead-commits-button'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    fireEvent.click(within(pill).getByTestId('ahead-commits-button'));
    const dialog = screen.getByRole('dialog');
    expect(api.getCommitsBetween).toHaveBeenCalledTimes(2);

    await act(async () => replies[0]!({ ok: false, code: 'FAILED', message: 'stale' }));
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(within(dialog).getByRole('status')).toBeTruthy();

    await act(async () => replies[1]!({ ok: true, commits: BEHIND }));
    expect(rows(dialog).map((row) => row.hash)).toEqual(['ccc3333']);
  });

  it('shows an error instead of crashing when no CommitsProvider is set', async () => {
    render(
      <CommitCountButton path="/code/app" side="ahead" count={1} upstreamName="origin/main">
        1 ahead
      </CommitCountButton>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'List the 1 commits ahead of origin/main' }));
    await settle();
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe('Could not list the commits.');
  });
});
