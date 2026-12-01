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
import { CommitListDisclosure, CommitsProvider } from './CommitListDisclosure';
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
  return screen.getByTestId('repo-card');
}

/** Lets the bridge promise resolve and React apply it. */
const settle = () => act(async () => {});

const trigger = (card: HTMLElement, side: 'ahead' | 'behind') => within(card).getByTestId(`${side}-commits-button`);
const region = (card: HTMLElement, side: 'ahead' | 'behind') => within(card).getByTestId(`${side}-commits`);

async function open(card: HTMLElement, side: 'ahead' | 'behind') {
  fireEvent.click(trigger(card, side));
  await settle();
  return region(card, side);
}

const rows = (list: HTMLElement) =>
  within(list)
    .queryAllByTestId('listed-commit')
    .map((row) => ({
      hash: within(row).getByTestId('listed-commit-hash').textContent,
      subject: within(row).getByTestId('listed-commit-subject').textContent,
      author: within(row).getByTestId('listed-commit-author').textContent,
      relative: within(row).getByTestId('listed-commit-date').textContent,
      absolute: within(row).getByTestId('listed-commit-date').getAttribute('title'),
    }));

describe('the ahead and behind commit lists', () => {
  it('have a closed trigger each in the upstream row, leave the pill as text, and ask for no commits until opened', () => {
    const api = fakeCommits();
    const card = renderCard(fx.diverged, api);
    const pill = within(card).getByTestId('upstream-pill');
    expect(pill.textContent).toBe('2 ahead, 3 behind');
    expect(within(pill).queryAllByRole('button')).toEqual([]);

    const row = within(card).getByTestId('upstream-row');
    for (const side of ['ahead', 'behind'] as const) {
      expect(row.contains(trigger(card, side))).toBe(true);
      expect(trigger(card, side).getAttribute('aria-expanded')).toBe('false');
      expect(region(card, side).hasAttribute('inert')).toBe(true);
    }
    expect(trigger(card, 'ahead').getAttribute('aria-label')).toBe('Commits ahead of origin/main');
    expect(trigger(card, 'behind').getAttribute('aria-label')).toBe('Commits behind origin/main');
    expect(trigger(card, 'ahead').title).toBe('List the 2 commits ahead of origin/main');
    expect(api.getCommitsBetween).not.toHaveBeenCalled();
    // Nothing loads in a closed list, so a card holds no loading status.
    expect(within(card).queryByRole('status')).toBeNull();
  });

  it.each([
    ['upToDate', fx.upToDate],
    ['noUpstream', fx.noUpstream],
    ['detached', fx.detached],
  ] as const)('are not shown on a %s card', (_name, entry) => {
    const card = renderCard(entry, fakeCommits());
    expect(within(card).queryByTestId('ahead-commits-button')).toBeNull();
    expect(within(card).queryByTestId('behind-commits-button')).toBeNull();
  });

  it('offers only the side with commits', () => {
    const card = renderCard(fx.aheadOnly, fakeCommits());
    expect(within(card).queryByTestId('ahead-commits-button')).not.toBeNull();
    expect(within(card).queryByTestId('behind-commits-button')).toBeNull();
  });

  it('opens inline in the card, with no dialog, and lists hash, subject, author and relative date', async () => {
    const api = fakeCommits();
    const card = renderCard(fx.aheadOnly, api);

    const list = await open(card, 'ahead');

    expect(card.contains(list)).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger(card, 'ahead').getAttribute('aria-expanded')).toBe('true');
    expect(list.hasAttribute('inert')).toBe(false);
    expect(api.getCommitsBetween.mock.calls).toEqual([[{ path: fx.aheadOnly.path, side: 'ahead' }]]);
    expect(within(list).getByRole('list', { name: 'Commits ahead of origin/main' })).toBeTruthy();
    expect(rows(list)).toEqual([
      { hash: 'aaa1111', subject: 'Add the list', author: 'Alan Turing', relative: 'yesterday', absolute: '2026-11-28T12:00:00Z' },
      { hash: 'bbb2222', subject: 'Start the list', author: 'Ada Lovelace', relative: '3 days ago', absolute: '2026-11-26T12:00:00Z' },
    ]);
    expect(within(list).queryByTestId('more-commits')).toBeNull();
  });

  it('lists the behind commits inline', async () => {
    const api = fakeCommits();
    const card = renderCard(fx.behindOnly, api);

    const list = await open(card, 'behind');

    expect(card.contains(list)).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.getCommitsBetween.mock.calls).toEqual([[{ path: fx.behindOnly.path, side: 'behind' }]]);
    expect(rows(list)).toEqual([
      { hash: 'ccc3333', subject: 'Fix upstream', author: 'Grace Hopper', relative: '3 hours ago', absolute: '2026-11-29T09:00:00Z' },
    ]);
  });

  it('opens and closes each side of a diverged card on its own', async () => {
    const api = fakeCommits();
    const card = renderCard(fx.diverged, api);

    const behind = await open(card, 'behind');
    expect(rows(behind).map((row) => row.hash)).toEqual(['ccc3333']);
    expect(trigger(card, 'ahead').getAttribute('aria-expanded')).toBe('false');

    const ahead = await open(card, 'ahead');
    expect(rows(ahead).map((row) => row.hash)).toEqual(['aaa1111', 'bbb2222']);
    expect(trigger(card, 'behind').getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(trigger(card, 'behind'));
    expect(trigger(card, 'behind').getAttribute('aria-expanded')).toBe('false');
    expect(behind.hasAttribute('inert')).toBe(true);
    expect(trigger(card, 'ahead').getAttribute('aria-expanded')).toBe('true');
    expect(api.getCommitsBetween.mock.calls.map(([request]) => request.side)).toEqual(['behind', 'ahead']);
  });

  it('keeps the list in the region while it collapses', async () => {
    const card = renderCard(fx.aheadOnly, fakeCommits());
    const list = await open(card, 'ahead');
    fireEvent.click(trigger(card, 'ahead'));
    expect(rows(list)).toHaveLength(2);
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

    const list = await open(renderCard(entry, api), side);

    expect(rows(list)).toHaveLength(loaded);
    expect(within(list).queryByTestId('more-commits')?.textContent ?? null).toBe(more);
  });

  it('shows a skeleton with one row per counted commit until the commits arrive', async () => {
    let resolve!: (result: CommitsBetweenResult) => void;
    const api = fakeCommits(() => new Promise((done) => (resolve = done)));
    const card = renderCard(fx.aheadOnly, api);
    fireEvent.click(trigger(card, 'ahead'));
    const list = region(card, 'ahead');
    const skeleton = within(list).getByRole('status', { name: 'Loading commits' });
    expect(skeleton.children).toHaveLength(fx.aheadOnly.details!.upstream!.ahead);

    await act(async () => resolve({ ok: true, commits: AHEAD }));
    expect(within(list).queryByRole('status')).toBeNull();
    expect(rows(list)).toHaveLength(2);
  });

  it('shows No commits for an empty list', async () => {
    const api = fakeCommits(async () => ({ ok: true, commits: [] }));
    const list = await open(renderCard(fx.aheadOnly, api), 'ahead');
    expect(within(list).getByText('No commits.')).toBeTruthy();
  });

  it.each([
    ['UNKNOWN_PATH', async () => ({ ok: false, code: 'UNKNOWN_PATH' }) as const, 'This folder is not in the current scan. Refresh and try again.'],
    ['FAILED with git’s message', async () => ({ ok: false, code: 'FAILED', message: 'fatal: no upstream' }) as const, 'fatal: no upstream'],
    ['FAILED with no message', async () => ({ ok: false, code: 'FAILED' }) as const, 'Could not list the commits.'],
    ['a rejected promise', async () => Promise.reject(new Error('gone')), 'Could not list the commits.'],
  ] as const)('shows an error for %s', async (_name, reply, message) => {
    const api = fakeCommits(reply as () => Promise<CommitsBetweenResult>);
    const list = await open(renderCard(fx.aheadOnly, api), 'ahead');
    expect(within(list).getByRole('alert').textContent).toBe(message);
    expect(rows(list)).toEqual([]);
  });

  it('fetches again on each open and drops a reply that arrives after the close', async () => {
    const replies: ((result: CommitsBetweenResult) => void)[] = [];
    const api = fakeCommits(() => new Promise((done) => replies.push(done)));
    const card = renderCard(fx.aheadOnly, api);

    fireEvent.click(trigger(card, 'ahead'));
    fireEvent.click(trigger(card, 'ahead'));
    fireEvent.click(trigger(card, 'ahead'));
    const list = region(card, 'ahead');
    expect(api.getCommitsBetween).toHaveBeenCalledTimes(2);

    await act(async () => replies[0]!({ ok: false, code: 'FAILED', message: 'stale' }));
    expect(within(list).queryByRole('alert')).toBeNull();
    expect(within(list).getByRole('status')).toBeTruthy();

    await act(async () => replies[1]!({ ok: true, commits: BEHIND }));
    expect(rows(list).map((row) => row.hash)).toEqual(['ccc3333']);
  });

  it('drops a reply that arrives while the list is closed', async () => {
    let resolve!: (result: CommitsBetweenResult) => void;
    const api = fakeCommits(() => new Promise((done) => (resolve = done)));
    const card = renderCard(fx.aheadOnly, api);
    fireEvent.click(trigger(card, 'ahead'));
    fireEvent.click(trigger(card, 'ahead'));

    await act(async () => resolve({ ok: true, commits: AHEAD }));
    expect(rows(region(card, 'ahead'))).toEqual([]);
  });

  it('shows an error instead of crashing when no CommitsProvider is set', async () => {
    render(<CommitListDisclosure path="/code/app" side="ahead" count={1} upstreamName="origin/main" />);
    fireEvent.click(screen.getByRole('button', { name: 'Commits ahead of origin/main' }));
    await settle();
    expect(within(screen.getByTestId('ahead-commits')).getByRole('alert').textContent).toBe('Could not list the commits.');
  });
});
