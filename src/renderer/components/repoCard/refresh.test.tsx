// @vitest-environment jsdom

// ADR-0019 clause 5 through the real wiring (App, scan store, list, card and
// worktree store): a Refresh keeps every shown value in place until its new
// result arrives, and never shows a skeleton for an entry that has details.

import '../../notes/testDom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RepoDashboardApi, RepoDetails, ScanEvent, WorktreeDetailsResult } from '../../../shared/types';
import { App } from '../../App';

afterEach(cleanup);

const REPO = '/code/app';
const OTHER = '/code/other';
const TREE = '/code/app-feature';

function details(branch: string, subject: string): RepoDetails {
  return {
    head: { kind: 'branch', name: branch },
    changes: { staged: 0, modified: 0, untracked: 0 },
    upstream: null,
    lastCommit: { subject, author: 'Ada', date: '2026-11-01T00:00:00Z' },
    remoteUrl: null,
    webPageUrl: null,
    normalizedRemoteUrl: null,
    worktrees: [{ path: TREE, branch: 'feature', prunable: false, missing: false }],
    projectTypes: [],
  };
}

const found = (id: string): ScanEvent => ({
  type: 'repoFound',
  id,
  name: id.split('/').pop()!,
  path: id,
  realpath: id,
  displayPath: id,
  maybeWorktree: false,
});

/** A bridge whose calls stay pending, except the scan events and worktree reads the test drives. */
function fakeApi() {
  let send: (event: ScanEvent) => void = () => {};
  const replies: ((result: WorktreeDetailsResult) => void)[] = [];
  const getWorktreeDetails = vi.fn(
    () => new Promise<WorktreeDetailsResult>((resolve) => replies.push(resolve)),
  );
  const cancelWorktreeDetails = vi.fn(async () => {});
  const api = new Proxy({} as RepoDashboardApi, {
    get: (_target, name) => {
      if (name === 'onScanEvent') {
        return (listener: (event: ScanEvent) => void) => {
          send = listener;
          return () => {};
        };
      }
      if (name === 'startScan') return () => {};
      if (name === 'getWorktreeDetails') return getWorktreeDetails;
      if (name === 'cancelWorktreeDetails') return cancelWorktreeDetails;
      if (name === 'onHostCounts' || name === 'onNavigateBack') return () => () => {};
      // The list waits for the first group load, the folded sections and the counts setting before it shows entries.
      if (name === 'listGroups') return async () => ({ groups: [], members: [] });
      if (name === 'getFoldedSections') return async () => [];
      if (name === 'getShowHostCounts') return async () => false;
      // No plugin is enabled, so the list never waits for plugin contributions.
      if (name === 'plugins') {
        return new Proxy({} as RepoDashboardApi['plugins'], {
          get: (_plugins, call) => {
            if (call === 'list') return async () => [];
            if (call === 'onCardResult') return () => () => {};
            return () => new Promise(() => {});
          },
        });
      }
      // App's jobs store listens for pushes and lists the records, which stay pending.
      if (name === 'jobs') {
        return new Proxy({} as RepoDashboardApi['jobs'], {
          get: (_jobs, call) => (call === 'onJobUpdate' ? () => () => {} : () => new Promise(() => {})),
        });
      }
      return () => new Promise(() => {});
    },
  });
  const emit = (...events: ScanEvent[]) =>
    act(() => {
      for (const event of events) send(event);
    });
  return { api, emit, replies, getWorktreeDetails, cancelWorktreeDetails };
}

/** Renders App and lets the first group load settle. */
async function renderApp(api: RepoDashboardApi) {
  render(<App api={api} />);
  await act(async () => {});
}

const card = (name: string) =>
  screen.getAllByTestId('repo-card').find((c) => within(c).getByTestId('repo-name').textContent === name)!;
const skeletons = (name: string) => within(card(name)).queryAllByRole('status', { name: 'Loading details' });

describe('a Refresh of a card that is already shown', () => {
  it('keeps its values in the same slots, with no skeleton, until the new result replaces them', async () => {
    const { api, emit } = fakeApi();
    await renderApp(api);
    emit(
      { type: 'scanStarted', roots: ['/code'], scanId: 1 },
      found(REPO),
      { type: 'repoDetails', scanId: 1, id: REPO, details: details('main', 'Old subject') },
      { type: 'scanFinished' },
    );
    const slots = within(card('app')).getByTestId('git-details');
    const branch = within(card('app')).getByTestId('branch');

    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 }, found(REPO), found(OTHER));
    expect(skeletons('app')).toEqual([]);
    expect(within(card('app')).getByTestId('branch').textContent).toBe('main');
    expect(within(card('app')).getByTestId('commit-subject').textContent).toBe('Old subject');
    // A repo the Refresh finds joins the list only when the scan ends (R-22).
    expect(screen.getAllByTestId('repo-card')).toHaveLength(1);

    emit({ type: 'repoDetails', scanId: 1, id: REPO, details: details('next', 'New subject') });
    expect(skeletons('app')).toEqual([]);
    expect(within(card('app')).getByTestId('git-details')).toBe(slots);
    expect(within(card('app')).getByTestId('branch')).toBe(branch);
    expect(branch.textContent).toBe('next');
    expect(within(card('app')).getByTestId('commit-subject').textContent).toBe('New subject');

    emit({ type: 'scanFinished' });
    expect(skeletons('app')).toEqual([]);
    // It has no details yet, so it does show its skeleton.
    expect(skeletons('other')).toHaveLength(1);
  });

  it('replaces its values with the error when the Refresh fails for it', async () => {
    const { api, emit } = fakeApi();
    await renderApp(api);
    emit(
      { type: 'scanStarted', roots: ['/code'], scanId: 1 },
      found(REPO),
      { type: 'repoDetails', scanId: 1, id: REPO, details: details('main', 'Old subject') },
      { type: 'scanFinished' },
    );

    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 }, found(REPO));
    emit({ type: 'repoError', id: REPO, message: 'git status failed: exit 128' });
    expect(within(card('app')).getByTestId('git-details-error').textContent).toBe('git status failed: exit 128');
    expect(within(card('app')).queryByTestId('git-details')).toBeNull();
    expect(skeletons('app')).toEqual([]);

    emit({ type: 'scanFinished' });
    expect(within(card('app')).getByTestId('git-details-error').textContent).toBe('git status failed: exit 128');
  });

  it('keeps an open worktree row showing its details until the new read arrives', async () => {
    const { api, emit, replies, getWorktreeDetails } = fakeApi();
    await renderApp(api);
    const summary = (modified: number): ScanEvent => ({
      type: 'worktreeSummary',
      repoId: REPO,
      index: 0,
      summary: { head: { kind: 'branch', name: 'feature' }, changes: { staged: 0, modified, untracked: 0 }, upstream: null },
    });
    const scan = (branch: string) =>
      emit(
        { type: 'scanStarted', roots: ['/code'], scanId: 1 },
        found(REPO),
        { type: 'repoDetails', scanId: 1, id: REPO, details: details(branch, 'Subject') },
        summary(1),
        { type: 'scanFinished' },
      );
    scan('main');

    // The section starts closed, so the scan added no rows.
    expect(within(card('app')).queryByTestId('worktree')).toBeNull();
    fireEvent.click(within(card('app')).getByTestId('worktrees-toggle'));
    expect(within(card('app')).getByTestId('worktree-changes').textContent).toBe('0 staged1 modified0 untracked');
    fireEvent.click(within(card('app')).getByTestId('worktree-toggle'));
    const row = () => within(card('app')).getByTestId('worktree-details');
    expect(within(row()).getByRole('status', { name: 'Loading worktree details' })).toBeTruthy();
    const loaded = (name: string): WorktreeDetailsResult => ({
      ok: true,
      details: {
        head: { kind: 'branch', name },
        changes: { staged: 0, modified: 0, untracked: 0 },
        upstream: null,
        lastCommit: null,
      },
    });
    await act(async () => replies[0]!(loaded('feature')));
    expect(within(row()).getByTestId('branch').textContent).toBe('feature');

    scan('main');
    expect(getWorktreeDetails).toHaveBeenCalledTimes(2);
    expect(within(row()).queryByRole('status')).toBeNull();
    expect(within(row()).getByTestId('branch').textContent).toBe('feature');

    await act(async () => replies[1]!(loaded('feature-2')));
    expect(within(row()).queryByRole('status')).toBeNull();
    expect(within(row()).getByTestId('branch').textContent).toBe('feature-2');
  });

  it("keeps a worktree row's summary, with no skeleton, until the Refresh sends a new one", async () => {
    const { api, emit } = fakeApi();
    await renderApp(api);
    const summary = (untracked: number): ScanEvent => ({
      type: 'worktreeSummary',
      repoId: REPO,
      index: 0,
      summary: { head: { kind: 'branch', name: 'feature' }, changes: { staged: 0, modified: 0, untracked }, upstream: null },
    });
    emit(
      { type: 'scanStarted', roots: ['/code'], scanId: 1 },
      found(REPO),
      { type: 'repoDetails', scanId: 1, id: REPO, details: details('main', 'Subject') },
      { type: 'discoveryFinished' },
    );
    fireEvent.click(within(card('app')).getByTestId('worktrees-toggle'));
    // The row waits for its summary in a skeleton of the row's own size.
    expect(within(card('app')).getByRole('status', { name: 'Loading worktree' })).toBeTruthy();
    emit(summary(2), { type: 'scanFinished' });
    const changes = () => within(card('app')).getByTestId('worktree-changes').textContent;
    expect(changes()).toBe('0 staged0 modified2 untracked');

    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 }, found(REPO), {
      type: 'repoDetails',
      scanId: 1,
      id: REPO,
      details: details('main', 'Subject'),
    });
    expect(within(card('app')).queryByRole('status', { name: 'Loading worktree' })).toBeNull();
    expect(changes()).toBe('0 staged0 modified2 untracked');
    emit(summary(0));
    expect(within(card('app')).getByTestId('worktree-changes').textContent).toBe('Clean');
  });
});

describe('the header Refresh control (ADR-0019 clause 4)', () => {
  it('keeps its Refresh label and swaps its icon for a spinner while a scan runs', async () => {
    const { api, emit } = fakeApi();
    await renderApp(api);
    const refresh = () => screen.getByTestId('refresh-icon').closest('button')!;

    emit({ type: 'scanStarted', roots: ['/code'], scanId: 1 });
    expect(refresh().textContent).toBe('Refresh');
    expect(refresh().getAttribute('aria-busy')).toBe('true');
    expect(refresh().disabled).toBe(true);
    expect(screen.getByTestId('refresh-icon').getAttribute('role')).toBe('progressbar');

    emit({ type: 'scanFinished' });
    expect(refresh().textContent).toBe('Refresh');
    expect(refresh().getAttribute('aria-busy')).toBe('false');
    expect(refresh().disabled).toBe(false);
    expect(screen.getByTestId('refresh-icon').getAttribute('aria-hidden')).toBe('true');
  });
});

describe('a Refresh that finds no linked worktrees (ADR-0028)', () => {
  const withTrees = (trees: boolean): RepoDetails => ({
    ...details('main', 'Subject'),
    worktrees: trees ? details('main', 'Subject').worktrees : [],
  });
  const summary: ScanEvent = {
    type: 'worktreeSummary',
    repoId: REPO,
    index: 0,
    summary: { head: { kind: 'branch', name: 'feature' }, changes: { staged: 0, modified: 0, untracked: 0 }, upstream: null },
  };

  it('cancels the open row read when the scan ends, and shows the section closed when worktrees return', async () => {
    const { api, emit, cancelWorktreeDetails } = fakeApi();
    await renderApp(api);
    const scan = (trees: boolean, ...more: ScanEvent[]) =>
      emit(
        { type: 'scanStarted', roots: ['/code'], scanId: 1 },
        found(REPO),
        { type: 'repoDetails', scanId: 1, id: REPO, details: withTrees(trees) },
        ...more,
      );
    scan(true, summary, { type: 'scanFinished' });
    fireEvent.click(within(card('app')).getByTestId('worktrees-toggle'));
    fireEvent.click(within(card('app')).getByTestId('worktree-toggle'));

    // Mid-scan, the store waits for the whole result.
    scan(false);
    expect(cancelWorktreeDetails).not.toHaveBeenCalled();
    emit({ type: 'scanFinished' });
    expect(cancelWorktreeDetails.mock.calls).toEqual([[{ repoId: REPO, index: 0 }]]);

    scan(true, summary, { type: 'scanFinished' });
    const toggle = within(card('app')).getByTestId('worktrees-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(card('app')).queryByTestId('worktree')).toBeNull();
  });
});
