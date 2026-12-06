import { describe, expect, it, vi } from 'vitest';
import type { HostCountsMessage, ProjectType, RepoDetails, ScanEvent } from '../../shared/types';
import { selectAvailableTypes } from '../selectors/repoList';
import {
  createScanStore,
  initialScanState,
  reduceScan,
  reduceUpdatedDetails,
  rootForPath,
  selectListedEntries,
  type ScanState,
  UNMATCHED,
  WORKTREE_SUMMARY_MISSING,
} from './scanStore';

const DETAILS: RepoDetails = {
  head: { kind: 'branch', name: 'main' },
  changes: { staged: 0, modified: 1, untracked: 0 },
  upstream: null,
  lastCommit: null,
  remoteUrl: null,
  webPageUrl: null,
  normalizedRemoteUrl: null,
  worktrees: [],
  projectTypes: [],
};

function found(id: string, extra: Partial<Extract<ScanEvent, { type: 'repoFound' }>> = {}): ScanEvent {
  const name = id.split('/').pop() ?? id;
  return { type: 'repoFound', id, name, path: id, realpath: id, displayPath: id, maybeWorktree: false, ...extra };
}

function apply(events: ScanEvent[], state: ScanState = initialScanState): ScanState {
  return events.reduce(reduceScan, state);
}

/** The scan id `started` sends, which each `repoDetails` fixture carries. */
const SCAN = 1;
const started: ScanEvent = { type: 'scanStarted', roots: ['/code'], scanId: SCAN };
const finished: ScanEvent = { type: 'scanFinished' };

function dirError(path: string, code = 'EACCES', message = 'permission denied'): ScanEvent {
  return { type: 'dirError', path, code, message };
}

/** Folder error paths by root, leaving out the unmatched group. */
function groupsOf(state: ScanState): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  for (const [group, errors] of state.folderErrors) {
    if (typeof group === 'string') groups[group] = errors.map((error) => error.path);
  }
  return groups;
}

describe('lastFinishedScanRepos', () => {
  const typed = (id: string, projectTypes: RepoDetails['projectTypes']): ScanEvent => ({
    type: 'repoDetails',
    scanId: SCAN,
    id,
    details: { ...DETAILS, projectTypes },
  });
  const available = (state: ScanState, saved: ProjectType[] = []) =>
    selectAvailableTypes(state.lastFinishedScanRepos, saved).map(({ type }) => type);

  it('lists only saved types before the first scan ends, however many entries stream in', () => {
    const states = [
      initialScanState,
      apply([started]),
      apply([started, found('/code/a')]),
      apply([started, found('/code/a'), typed('/code/a', ['node'])]),
      apply([started, found('/code/a'), typed('/code/a', ['node']), { type: 'discoveryFinished' }]),
    ];
    for (const state of states) {
      expect(state.lastFinishedScanRepos).toEqual([]);
      expect(available(state)).toEqual([]);
      expect(available(state, ['ruby'])).toEqual(['ruby']);
    }
  });

  it('takes the entries at scan end', () => {
    const state = apply([started, found('/code/a'), found('/code/b'), typed('/code/a', ['rust']), typed('/code/b', ['node']), finished]);
    expect(state.lastFinishedScanRepos.map((entry) => entry.id).sort()).toEqual(['/code/a', '/code/b']);
    expect(available(state)).toEqual(['node', 'rust']);
  });

  it('keeps the list of the last finished scan while a new scan streams entries, and replaces it at scan end', () => {
    const first = apply([started, found('/code/a'), typed('/code/a', ['rust']), finished]);
    const kept = first.lastFinishedScanRepos;

    const streaming: ScanEvent[] = [
      started,
      found('/code/a'),
      found('/code/b'),
      found('/code/c'),
      { type: 'repoError', id: '/code/c', message: 'boom' },
      typed('/code/a', ['go']),
      typed('/code/b', ['python']),
      { type: 'repoGrouped', id: '/code/c', mainId: '/code/a' },
      { type: 'discoveryFinished' },
      dirError('/code/locked'),
    ];
    let state = first;
    for (const event of streaming) {
      state = reduceScan(state, event);
      expect(state.lastFinishedScanRepos).toBe(kept);
      expect(available(state)).toEqual(['rust']);
    }

    const ended = reduceScan(state, finished);
    expect(ended.lastFinishedScanRepos.map((entry) => entry.id).sort()).toEqual(['/code/a', '/code/b']);
    expect(available(ended)).toEqual(['python', 'go']);
    // The next scan starting does not touch it either.
    expect(reduceScan(ended, started).lastFinishedScanRepos).toBe(ended.lastFinishedScanRepos);
  });

  it('drops a repo the new scan no longer finds at scan end', () => {
    const first = apply([started, found('/code/a'), found('/code/b'), typed('/code/a', ['rust']), typed('/code/b', ['node']), finished]);
    const second = apply([started, found('/code/a'), typed('/code/a', ['rust']), finished], first);
    expect(second.lastFinishedScanRepos.map((entry) => entry.id)).toEqual(['/code/a']);
    expect(available(second)).toEqual(['rust']);
  });
});

describe('host counts (ADR-0043 clause 10)', () => {
  const REPO = '/code/app';
  const REMOTE = 'github.com/acme/app';
  const startedAs = (scanId: number): ScanEvent => ({ type: 'scanStarted', roots: ['/code'], scanId });
  const detailsWith = (normalizedRemoteUrl: string | null, scanId = 1): ScanEvent => ({
    type: 'repoDetails',
    scanId,
    id: REPO,
    details: { ...DETAILS, normalizedRemoteUrl },
  });
  const counts = (patch: Partial<HostCountsMessage> = {}): HostCountsMessage => ({
    scanId: 1,
    realpath: REPO,
    remoteUrl: REMOTE,
    result: { kind: 'OK', issues: 4, pulls: 2 },
    ...patch,
  });

  function storeWith(...events: ScanEvent[]) {
    const store = createScanStore();
    for (const event of events) store.dispatch(event);
    const stored = () => [...store.getState().hostCounts];
    return { store, stored };
  }

  const scanned = [startedAs(1), found(REPO), detailsWith(REMOTE)];

  it.each([
    ['during the scan', scanned],
    ['after the scan ends', [...scanned, finished]],
  ])('keeps a matching result %s, keyed by realpath', (_name, events) => {
    const { store, stored } = storeWith(...events);
    store.addHostCounts(counts());
    expect(stored()).toEqual([[REPO, counts()]]);
  });

  it('drops a result whose realpath is not in the current scan', () => {
    const { store, stored } = storeWith(...scanned, finished, startedAs(2));
    // The last scan's entry is still listed, but this scan has not found it.
    expect(store.getState().entries.has(REPO)).toBe(true);
    store.addHostCounts(counts({ scanId: 2 }));
    store.addHostCounts(counts({ scanId: 2, realpath: '/code/never-seen' }));
    expect(stored()).toEqual([]);
  });

  it("drops a result whose remoteUrl differs from the entry's current remote", () => {
    const { store, stored } = storeWith(...scanned);
    store.addHostCounts(counts({ remoteUrl: 'github.com/acme/old' }));
    store.addHostCounts(counts({ remoteUrl: null }));
    expect(stored()).toEqual([]);
  });

  it('drops a result for an entry with no details, even one with no remote', () => {
    const { store, stored } = storeWith(startedAs(1), found(REPO));
    store.addHostCounts(counts({ remoteUrl: null }));
    expect(stored()).toEqual([]);
  });

  it('drops a result whose scanId is not the current scan', () => {
    const { store, stored } = storeWith(startedAs(2), found(REPO), detailsWith(REMOTE, 2));
    store.addHostCounts(counts({ scanId: 1 }));
    expect(stored()).toEqual([]);
  });

  it.each([
    ['with an id', startedAs(2)],
    ['with no id', { type: 'scanStarted', roots: ['/code'] } as ScanEvent],
  ])('clears every stored result when a scan starts %s, so no previous number shows', (_name, next) => {
    const { store, stored } = storeWith(...scanned);
    store.addHostCounts(counts());
    store.dispatch(next);
    expect(stored()).toEqual([]);
    store.dispatch(found(REPO));
    // A late result from the scan before.
    store.addHostCounts(counts());
    expect(stored()).toEqual([]);
  });

  it.each<[string, ScanEvent, boolean]>([
    ['drops a stored result when its entry gets another remote', detailsWith('github.com/acme/new'), false],
    ['drops a stored result when its entry fails', { type: 'repoError', id: REPO, message: 'boom' }, false],
    ['keeps a stored result when its entry is read again with the same remote', detailsWith(REMOTE), true],
  ])('%s', (_name, event, kept) => {
    const { store, stored } = storeWith(...scanned);
    store.addHostCounts(counts());
    store.dispatch(event);
    expect(stored()).toEqual(kept ? [[REPO, counts()]] : []);
  });

  it('tells listeners about a kept result only', () => {
    const { store } = storeWith(...scanned);
    const listener = vi.fn();
    store.subscribe(listener);
    store.addHostCounts(counts({ scanId: 9 }));
    expect(listener).not.toHaveBeenCalled();
    store.addHostCounts(counts());
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('worktree summaries', () => {
  const REPO = '/code/app';
  const A = '/code/app-a';
  const B = '/code/app-b';
  const GONE = '/code/app-gone';
  const withTrees: RepoDetails = {
    ...DETAILS,
    worktrees: [
      { path: A, branch: 'a', prunable: false, missing: false },
      { path: B, branch: null, prunable: false, missing: false },
      { path: GONE, branch: 'g', prunable: true, missing: false },
    ],
  };
  const SUMMARY = { head: { kind: 'branch' as const, name: 'a' }, changes: { staged: 1, modified: 0, untracked: 0 }, upstream: null };
  const details = (d: RepoDetails = withTrees): ScanEvent => ({ type: 'repoDetails', scanId: SCAN, id: REPO, details: d });
  const summaryOf = (index: number): ScanEvent => ({ type: 'worktreeSummary', repoId: REPO, index, summary: SUMMARY });
  const summaries = (state: ScanState) => state.entries.get(REPO)?.worktreeSummaries;

  it('keys a summary or an error by the path at its index', () => {
    const state = apply([started, found(REPO), details(), summaryOf(0), { type: 'worktreeSummary', repoId: REPO, index: 1, error: 'boom' }]);
    expect([...summaries(state)!]).toEqual([
      [A, { summary: SUMMARY }],
      [B, { error: 'boom' }],
    ]);
  });

  it.each([
    { name: 'an unknown repo', event: { type: 'worktreeSummary', repoId: '/nope', index: 0, summary: SUMMARY } as ScanEvent },
    { name: 'an index past the list', event: summaryOf(7) },
  ])('ignores a summary for $name', ({ event }) => {
    const before = apply([started, found(REPO), details()]);
    expect(reduceScan(before, event)).toBe(before);
  });

  it('ignores a summary that comes before its repo details', () => {
    const before = apply([started, found(REPO)]);
    expect(reduceScan(before, summaryOf(0))).toBe(before);
  });

  it('keeps the last summaries of still-readable worktrees when new details arrive, and drops the rest', () => {
    const first = apply([started, found(REPO), details(), summaryOf(0), summaryOf(1), finished]);
    const next = apply([started, found(REPO), details({ ...withTrees, worktrees: [withTrees.worktrees[0]!, { ...withTrees.worktrees[1]!, missing: true }] })], first);
    expect([...summaries(next)!]).toEqual([[A, { summary: SUMMARY }]]);
    const none = apply([started, found(REPO), details({ ...withTrees, worktrees: [] })], first);
    expect(none.entries.get(REPO)!.worktreeSummaries).toBeUndefined();
  });

  it('drops the summaries when the repo fails', () => {
    const first = apply([started, found(REPO), details(), summaryOf(0), finished]);
    const failed = apply([started, found(REPO), { type: 'repoError', id: REPO, message: 'x' }], first);
    expect(failed.entries.get(REPO)!.worktreeSummaries).toBeUndefined();
  });

  it('gives each readable worktree still without a summary an error at scanFinished, and none to a prunable one', () => {
    const state = apply([started, found(REPO), details(), summaryOf(0), finished]);
    expect([...summaries(state)!]).toEqual([
      [A, { summary: SUMMARY }],
      [B, { error: WORKTREE_SUMMARY_MISSING }],
    ]);
  });

  it('leaves an entry with every summary unchanged at scanFinished', () => {
    const before = apply([started, found(REPO), details(), summaryOf(0), summaryOf(1)]);
    expect(reduceScan(before, finished).entries.get(REPO)).toBe(before.entries.get(REPO));
  });

  // Main takes this scan's worktree list at `repoDetails`, before the renderer
  // does, so a worktree index is unsafe from `scanStarted` until then.
  it.each<{ name: string; refresh: boolean; events: ScanEvent[]; stale: true | undefined }>([
    { name: 'a first scan before its details', refresh: false, events: [started, found(REPO)], stale: undefined },
    { name: 'a first scan with its details', refresh: false, events: [started, found(REPO), details()], stale: undefined },
    { name: 'a Refresh at scanStarted', refresh: true, events: [started], stale: true },
    { name: 'a Refresh after repoFound', refresh: true, events: [started, found(REPO)], stale: true },
    { name: 'a Refresh after a summary', refresh: true, events: [started, found(REPO), summaryOf(0)], stale: true },
    { name: 'a Refresh after repoDetails', refresh: true, events: [started, found(REPO), details()], stale: undefined },
    {
      name: 'a Refresh after repoError',
      refresh: true,
      events: [started, found(REPO), { type: 'repoError', id: REPO, message: 'x' }],
      stale: undefined,
    },
    // Main holds no worktree list for a repo its last scan never detailed, so
    // the flag ends with the scan.
    { name: 'a Refresh that ends without a result', refresh: true, events: [started, found(REPO), finished], stale: undefined },
    {
      name: 'a Refresh that ends after scanError',
      refresh: true,
      events: [started, found(REPO), { type: 'scanError', code: 'GIT_NOT_FOUND', message: 'x' }, finished],
      stale: undefined,
    },
  ])('marks the details stale for $name: $stale', ({ refresh, events, stale }) => {
    const first = refresh ? apply([started, found(REPO), details(), finished]) : initialScanState;
    expect(apply(events, first).entries.get(REPO)!.detailsStale).toBe(stale);
  });
});

describe('scanError', () => {
  const gitMissing: ScanEvent = { type: 'scanError', code: 'GIT_NOT_FOUND', message: 'git was not found.' };

  it('records the message and stops the entries still loading without an error of their own', () => {
    const state = apply([
      started,
      gitMissing,
      found('/code/a'),
      found('/code/b'),
      { type: 'repoDetails', scanId: SCAN, id:'/code/b', details: DETAILS },
      finished,
    ]);
    expect(state.scanError).toBe('git was not found.');
    expect(state.entries.get('/code/a')).toMatchObject({ status: 'error' });
    expect(state.entries.get('/code/a')!.error).toBeUndefined();
    expect(state.entries.get('/code/b')).toMatchObject({ status: 'loaded', details: DETAILS });
  });

  it('keeps the last message during the next scan and clears it when that scan finds git', () => {
    const failed = apply([started, gitMissing, finished]);
    const running = apply([started, found('/code/a')], failed);
    expect(running.scanError).toBe('git was not found.');
    expect(running.entries.get('/code/a')).toMatchObject({ status: 'loading' });

    const done = apply([finished], running);
    expect(done.scanError).toBeNull();
    // Without a scan error, scanFinished leaves an entry's status alone.
    expect(done.entries.get('/code/a')).toMatchObject({ status: 'loading' });
  });
});

describe('rootForPath', () => {
  it.each<{ path: string; roots: string[]; root: string | typeof UNMATCHED }>([
    { path: '/a/foo', roots: ['/a/foo'], root: '/a/foo' },
    { path: '/a/foo/x', roots: ['/a/foo'], root: '/a/foo' },
    { path: '/a/foobar/x', roots: ['/a/foo'], root: UNMATCHED },
    { path: '/a/foobar/x', roots: ['/a/foo', '/a/foobar'], root: '/a/foobar' },
    { path: '/a/foo/b/x', roots: ['/a/foo', '/a/foo/b'], root: '/a/foo/b' },
    { path: '/a/foo/b/x', roots: ['/a/foo/b', '/a/foo'], root: '/a/foo/b' },
    { path: '/a/foo/x', roots: ['/a/foo/'], root: '/a/foo/' },
    { path: '/a/x', roots: ['/'], root: '/' },
    { path: '/a/x', roots: [], root: UNMATCHED },
    { path: '/a/foo/x', roots: ['/a/foo//'], root: '/a/foo//' },
    { path: '/a/foo//', roots: ['/a/foo'], root: '/a/foo' },
    { path: '/a/foobar/x', roots: ['/a/foo//'], root: UNMATCHED },
    { path: '/a/foo/b/x', roots: ['/a/foo/b///', '/a/foo'], root: '/a/foo/b///' },
    { path: '/a/x', roots: ['//'], root: '//' },
  ])('matches $path against roots $roots', ({ path, roots, root }) => {
    expect(rootForPath(path, roots)).toBe(root);
  });
});

describe('reduceScan', () => {
  it('keeps the last finished scan roots until the next scan finishes', () => {
    expect(initialScanState.finishedRoots).toBeNull();
    const first = apply([started]);
    expect(first.scanRoots).toEqual(['/code']);
    expect(first.finishedRoots).toBeNull();

    const done = apply([finished], first);
    expect(done.finishedRoots).toEqual(['/code']);

    const second = apply([{ type: 'scanStarted', roots: ['/code', '/work'] }], done);
    expect(second.finishedRoots).toEqual(['/code']);
    expect(apply([finished], second).finishedRoots).toEqual(['/code', '/work']);
  });

  it('lists a repo as loading on repoFound', () => {
    const state = apply([started, found('/code/a')]);
    expect(state.entries.get('/code/a')).toEqual({
      id: '/code/a',
      name: 'a',
      path: '/code/a',
      displayPath: '/code/a',
      status: 'loading',
    });
  });

  it('replaces the placeholder with details on repoDetails', () => {
    const state = apply([started, found('/code/a'), { type: 'repoDetails', scanId: SCAN, id:'/code/a', details: DETAILS }]);
    expect(state.entries.get('/code/a')).toMatchObject({ status: 'loaded', details: DETAILS });
    expect(state.entries.get('/code/a')?.error).toBeUndefined();
  });

  it('replaces the placeholder with an error on repoError', () => {
    const state = apply([started, found('/code/a'), { type: 'repoError', id: '/code/a', message: 'git status failed' }]);
    expect(state.entries.get('/code/a')).toMatchObject({ status: 'error', error: 'git status failed' });
    expect(state.entries.get('/code/a')?.details).toBeUndefined();
  });

  it('changes only the entry the event names', () => {
    const state = apply([started, found('/code/a'), found('/code/b'), { type: 'repoDetails', scanId: SCAN, id:'/code/b', details: DETAILS }]);
    expect(state.entries.get('/code/a')?.status).toBe('loading');
    expect(state.entries.get('/code/b')?.status).toBe('loaded');
  });

  it('keys entries by realpath and shows the path as reached through a symlinked root', () => {
    const state = apply([
      started,
      found('/real/code/a', { path: '/link/code/a', realpath: '/real/code/a', displayPath: '~/link/code/a' }),
    ]);
    expect([...state.entries.keys()]).toEqual(['/real/code/a']);
    expect(state.entries.get('/real/code/a')).toMatchObject({ path: '/link/code/a', displayPath: '~/link/code/a' });
  });

  it('lists a possible worktree as loading on repoFound', () => {
    const state = apply([started, found('/code/wt', { maybeWorktree: true })]);
    expect(state.entries.get('/code/wt')?.status).toBe('loading');
  });

  it.each<{ name: string; events: ScanEvent[]; status: string | undefined }>([
    { name: 'repoDetails', events: [{ type: 'repoDetails', scanId: SCAN, id:'/code/wt', details: DETAILS }], status: 'loaded' },
    { name: 'repoError', events: [{ type: 'repoError', id: '/code/wt', message: 'git failed' }], status: 'error' },
    { name: 'no result before scanFinished', events: [], status: 'loading' },
    { name: 'repoGrouped', events: [{ type: 'repoGrouped', id: '/code/wt', mainId: '/code/main' }], status: undefined },
  ])('after $name and scanFinished, a possible worktree has status $status', ({ events, status }) => {
    const state = apply([
      started,
      found('/code/main'),
      found('/code/wt', { maybeWorktree: true }),
      { type: 'repoDetails', scanId: SCAN, id:'/code/main', details: DETAILS },
      ...events,
      finished,
    ]);
    expect(state.entries.get('/code/wt')?.status).toBe(status);
    expect(state.entries.get('/code/main')?.status).toBe('loaded');
  });

  it('toggles scanning from scanStarted to scanFinished', () => {
    let state = reduceScan(initialScanState, started);
    expect(state.scanning).toBe(true);
    state = reduceScan(state, found('/code/a'));
    expect(state.scanning).toBe(true);
    state = reduceScan(state, finished);
    expect(state.scanning).toBe(false);
  });

  it('on scanFinished removes entries the latest scan did not find and keeps new ones', () => {
    const first = apply([
      started,
      found('/code/a'),
      found('/code/b'),
      { type: 'repoDetails', scanId: SCAN, id:'/code/a', details: DETAILS },
      { type: 'repoDetails', scanId: SCAN, id:'/code/b', details: DETAILS },
      finished,
    ]);
    const during = apply(
      [started, found('/code/b', { name: 'b2', path: '/link/code/b', displayPath: '~/link/code/b' }), found('/code/c')],
      first,
    );
    // The last scan's entries stay listed until this scan finishes.
    expect([...during.entries.keys()].sort()).toEqual(['/code/a', '/code/b', '/code/c']);
    expect(during.entries.get('/code/b')).toMatchObject({
      name: 'b2',
      path: '/link/code/b',
      displayPath: '~/link/code/b',
      status: 'loaded',
      details: DETAILS,
    });

    const second = apply([{ type: 'repoDetails', scanId: SCAN, id:'/code/c', details: DETAILS }, finished], during);
    expect([...second.entries.keys()].sort()).toEqual(['/code/b', '/code/c']);
  });

  it('exposes root errors keyed by root path and replaces them on the next scan', () => {
    const first = apply([
      started,
      { type: 'rootError', path: '/missing', code: 'ENOENT', message: 'no such folder' },
      { type: 'rootError', path: '/locked', code: 'EACCES', message: 'permission denied' },
      found('/code/a'),
      finished,
    ]);
    expect(first.rootErrors).toEqual({
      '/missing': { path: '/missing', code: 'ENOENT', message: 'no such folder' },
      '/locked': { path: '/locked', code: 'EACCES', message: 'permission denied' },
    });
    expect(first.entries.has('/code/a')).toBe(true);

    const second = apply(
      [started, { type: 'rootError', path: '/locked', code: 'ENOTDIR', message: 'not a folder' }, finished],
      first,
    );
    expect(second.rootErrors).toEqual({ '/locked': { path: '/locked', code: 'ENOTDIR', message: 'not a folder' } });

    const third = apply([started, finished], second);
    expect(third.rootErrors).toEqual({});
  });

  it('groups folder errors by the root that contains them, longest match first', () => {
    const state = apply([
      { type: 'scanStarted', roots: ['/a/foo', '/a/foobar', '/a/foo/inner/'] },
      dirError('/a/foo/x'),
      dirError('/a/foobar/y'),
      dirError('/a/foo/inner/z'),
      dirError('/a/foo/b'),
    ]);
    expect(groupsOf(state)).toEqual({
      '/a/foo': ['/a/foo/b', '/a/foo/x'],
      '/a/foobar': ['/a/foobar/y'],
      '/a/foo/inner/': ['/a/foo/inner/z'],
    });
    expect(state.folderErrors.get('/a/foo')?.[0]).toEqual({
      path: '/a/foo/b',
      code: 'EACCES',
      message: 'permission denied',
    });
  });

  it('keeps a folder error under no configured root in the unmatched group', () => {
    const state = apply([started, dirError('/elsewhere/x'), dirError('/code/a'), finished]);
    expect(state.folderErrors.get(UNMATCHED)).toEqual([
      { path: '/elsewhere/x', code: 'EACCES', message: 'permission denied' },
    ]);
    expect(state.folderErrors.get('/code')?.map((e) => e.path)).toEqual(['/code/a']);
    // Unmatched groups sort after every root.
    expect([...state.folderErrors.keys()]).toEqual(['/code', UNMATCHED]);
  });

  it('keeps one folder error per path, with the latest code and message', () => {
    const state = apply([started, dirError('/code/a'), dirError('/code/a', 'ESYMLINK', 'symlink below root')]);
    expect(state.folderErrors.get('/code')).toEqual([
      { path: '/code/a', code: 'ESYMLINK', message: 'symlink below root' },
    ]);
  });

  it('keeps the last scan folder errors until the next scan finishes, then drops the unreported ones', () => {
    const first = apply([started, dirError('/code/old'), dirError('/code/kept'), finished]);
    expect(groupsOf(first)).toEqual({ '/code': ['/code/kept', '/code/old'] });

    const during = apply([started, dirError('/code/kept', 'EPERM', 'not allowed'), dirError('/code/new')], first);
    expect(groupsOf(during)).toEqual({ '/code': ['/code/kept', '/code/new', '/code/old'] });

    const second = apply([finished], during);
    expect(second.folderErrors.get('/code')).toEqual([
      { path: '/code/kept', code: 'EPERM', message: 'not allowed' },
      { path: '/code/new', code: 'EACCES', message: 'permission denied' },
    ]);

    const third = apply([started, finished], second);
    expect(third.folderErrors.size).toBe(0);
  });

  it.each<{
    name: string;
    firstRoots: string[];
    firstErrors: string[];
    nextRoots: string[];
    nextErrors: string[];
    during: [string, string[]][];
    after: [string, string[]][];
  }>([
    {
      name: 'a root is removed and its error is not reported again',
      firstRoots: ['/code', '/work'],
      firstErrors: ['/work/x'],
      nextRoots: ['/code'],
      nextErrors: ['/code/y'],
      during: [['/code', ['/code/y']], ['/work', ['/work/x']]],
      after: [['/code', ['/code/y']]],
    },
    {
      name: 'a root is removed and its error is reported again',
      firstRoots: ['/code', '/work'],
      firstErrors: ['/work/x'],
      nextRoots: ['/code'],
      nextErrors: ['/code/y', '/work/x'],
      during: [['/code', ['/code/y']], ['unmatched', ['/work/x']]],
      after: [['/code', ['/code/y']], ['unmatched', ['/work/x']]],
    },
    {
      name: 'a removed root keeps its error while a new error lands outside every root',
      firstRoots: ['/code', '/work'],
      firstErrors: ['/work/x'],
      nextRoots: ['/code'],
      nextErrors: ['/code/y', '/elsewhere/z'],
      during: [['/code', ['/code/y']], ['/work', ['/work/x']], ['unmatched', ['/elsewhere/z']]],
      after: [['/code', ['/code/y']], ['unmatched', ['/elsewhere/z']]],
    },
    {
      name: 'a removed root and an unmatched error both come from the last scan',
      firstRoots: ['/work', '/code'],
      firstErrors: ['/work/x', '/elsewhere/z'],
      nextRoots: ['/code'],
      nextErrors: ['/code/y'],
      during: [['/code', ['/code/y']], ['/work', ['/work/x']], ['unmatched', ['/elsewhere/z']]],
      after: [['/code', ['/code/y']]],
    },
    {
      name: 'a nested root is added and the error under it is not reported again',
      firstRoots: ['/code'],
      firstErrors: ['/code/sub/x', '/code/z'],
      nextRoots: ['/code', '/code/sub'],
      nextErrors: ['/code/a'],
      during: [['/code', ['/code/a', '/code/sub/x', '/code/z']]],
      after: [['/code', ['/code/a']]],
    },
    {
      name: 'a nested root is added and the error under it is reported again',
      firstRoots: ['/code'],
      firstErrors: ['/code/sub/x', '/code/z'],
      nextRoots: ['/code', '/code/sub'],
      nextErrors: ['/code/a', '/code/sub/x'],
      during: [['/code', ['/code/a', '/code/z']], ['/code/sub', ['/code/sub/x']]],
      after: [['/code', ['/code/a']], ['/code/sub', ['/code/sub/x']]],
    },
  ])('keeps old folder errors under their old root until a Refresh finishes: $name', (c) => {
    const groups = (state: ScanState) =>
      [...state.folderErrors].map(([group, errors]) => [
        group === UNMATCHED ? 'unmatched' : group,
        errors.map((error) => error.path),
      ]);
    const first = apply([{ type: 'scanStarted', roots: c.firstRoots }, ...c.firstErrors.map((p) => dirError(p)), finished]);
    const during = apply([{ type: 'scanStarted', roots: c.nextRoots }, ...c.nextErrors.map((p) => dirError(p))], first);
    expect(groups(during)).toEqual(c.during);
    expect(groups(apply([finished], during))).toEqual(c.after);
  });

  it('ignores results for repos it never saw', () => {
    const state = apply([started]);
    expect(reduceScan(state, { type: 'repoDetails', scanId: SCAN, id:'/nope', details: DETAILS })).toBe(state);
  });
});

describe('listed entries and commit times (R-22)', () => {
  const discovered: ScanEvent = { type: 'discoveryFinished' };
  const details = (id: string, date: string | null = null): ScanEvent => ({
    type: 'repoDetails',
    scanId: SCAN,
    id,
    details: { ...DETAILS, lastCommit: date === null ? null : { subject: 's', author: 'a', date } },
  });
  const grouped = (id: string): ScanEvent => ({ type: 'repoGrouped', id, mainId: '/code/a' });
  const listedIds = (state: ScanState) => selectListedEntries(state).map((entry) => entry.id).sort();
  const firstScan = apply([started, found('/code/a'), found('/code/b'), discovered, details('/code/a'), finished]);

  it.each<{ name: string; before?: ScanState; events: ScanEvent[]; listed: string[] }>([
    { name: 'a first scan before discovery ends', events: [started, found('/code/a'), details('/code/a')], listed: [] },
    {
      name: 'a first scan once discovery ends',
      events: [started, found('/code/b'), found('/code/a'), discovered],
      listed: ['/code/a', '/code/b'],
    },
    {
      name: 'a first scan whose worktree was grouped before discovery ended',
      events: [started, found('/code/a'), found('/code/wt', { maybeWorktree: true }), grouped('/code/wt'), discovered],
      listed: ['/code/a'],
    },
    {
      name: 'a first scan that ends without discoveryFinished',
      events: [started, found('/code/a'), finished],
      listed: ['/code/a'],
    },
    {
      name: 'a Refresh that finds a new repo, before it ends',
      before: firstScan,
      events: [started, found('/code/a'), found('/code/b'), found('/code/c'), discovered],
      listed: ['/code/a', '/code/b'],
    },
    {
      name: 'a Refresh that finds a new repo, once it ends',
      before: firstScan,
      events: [started, found('/code/a'), found('/code/b'), found('/code/c'), discovered, finished],
      listed: ['/code/a', '/code/b', '/code/c'],
    },
    {
      name: 'a Refresh that groups a shown entry, before it ends',
      before: firstScan,
      events: [started, found('/code/a'), found('/code/b', { maybeWorktree: true }), grouped('/code/b'), discovered],
      listed: ['/code/a', '/code/b'],
    },
    {
      name: 'a Refresh that groups a shown entry, once it ends',
      before: firstScan,
      events: [started, found('/code/a'), found('/code/b', { maybeWorktree: true }), grouped('/code/b'), finished],
      listed: ['/code/a'],
    },
    {
      name: 'a scan after one that found nothing, once discovery ends',
      before: apply([started, discovered, finished]),
      events: [started, found('/code/a'), discovered],
      listed: ['/code/a'],
    },
  ])('lists the right entries after $name', ({ before = initialScanState, events, listed }) => {
    expect(listedIds(apply(events, before))).toEqual(listed);
  });

  it('keeps a shown entry that a Refresh groups, with its details, until the scan ends', () => {
    const during = apply([started, found('/code/b', { maybeWorktree: true }), grouped('/code/b')], firstScan);
    expect(during.entries.get('/code/b')).toEqual(firstScan.entries.get('/code/b'));
  });

  it.each<{ name: string; events: ScanEvent[]; discovering: boolean }>([
    { name: 'scanStarted', events: [started], discovering: true },
    { name: 'repoFound', events: [started, found('/code/a')], discovering: true },
    { name: 'discoveryFinished', events: [started, found('/code/a'), discovered], discovering: false },
    { name: 'scanFinished alone', events: [started, found('/code/a'), finished], discovering: false },
  ])('is discovering after $name: $discovering', ({ events, discovering }) => {
    expect(apply(events).discovering).toBe(discovering);
  });

  it('takes commit times only when a scan ends, and only for entries with a usable date', () => {
    const during = apply([
      started,
      found('/code/a'),
      found('/code/b'),
      found('/code/c'),
      found('/code/d'),
      found('/code/e'),
      discovered,
      details('/code/a', '2026-01-01T00:00:00Z'),
      details('/code/b'),
      { type: 'repoError', id: '/code/c', message: 'git failed' },
      details('/code/d', 'not a date'),
    ]);
    expect(during.commitTimes.size).toBe(0);
    const ended = reduceScan(during, finished);
    expect([...ended.commitTimes]).toEqual([['/code/a', Date.parse('2026-01-01T00:00:00Z')]]);

    // A newer result mid-scan, as after an update, leaves the times alone.
    const updated = reduceUpdatedDetails(apply([started], ended), '/code/b', {
      ...DETAILS,
      lastCommit: { subject: 's', author: 'a', date: '2026-06-01T00:00:00Z' },
    });
    expect(updated.commitTimes).toBe(ended.commitTimes);
    expect(reduceScan(apply([found('/code/b')], updated), finished).commitTimes.get('/code/b')).toBe(
      Date.parse('2026-06-01T00:00:00Z'),
    );
  });
});

describe('results tagged with their scan (ADR-0053 clause 9)', () => {
  const REPO = '/code/app';
  const startedAs = (scanId: number): ScanEvent => ({ type: 'scanStarted', roots: ['/code'], scanId });
  const detailsFrom = (scanId: number, details: RepoDetails = DETAILS): ScanEvent => ({
    type: 'repoDetails',
    scanId,
    id: REPO,
    details,
  });
  const OLD: RepoDetails = {
    ...DETAILS,
    upstream: { name: 'origin/main', ahead: 0, behind: 2 },
    definesFilters: false,
    fetchError: 'git fetch failed: offline',
  };
  // Leaves out `definesFilters` and `fetchError`, which OLD has.
  const NEW: RepoDetails = { ...DETAILS, head: { kind: 'branch', name: 'next' } };
  const firstScan = apply([startedAs(1), found(REPO), detailsFrom(1, OLD), finished]);

  it.each([0, 2])("drops repoDetails from scan %s while scan 1 runs, though it found the repo", (scanId) => {
    const before = apply([startedAs(1), found(REPO)]);
    const after = reduceScan(before, detailsFrom(scanId));
    expect(after).toBe(before);
    expect(after).toEqual(apply([startedAs(1), found(REPO)]));
  });

  it.each([
    { scanId: 0, shown: false },
    { scanId: 2, shown: false },
    { scanId: 1, shown: true },
    { scanId: undefined, shown: true },
  ])('while scan 1 runs, shows repoError with scanId $scanId: $shown', ({ scanId, shown }) => {
    const before = apply([startedAs(1), found(REPO)]);
    const event: ScanEvent = { type: 'repoError', id: REPO, message: 'boom', ...(scanId === undefined ? {} : { scanId }) };
    const after = reduceScan(before, event);
    if (shown) expect(after.entries.get(REPO)).toMatchObject({ status: 'error', error: 'boom' });
    else expect(after).toBe(before);
  });

  it.each<[string, ScanEvent]>([
    ['repoDetails', detailsFrom(2, NEW)],
    ['repoError', { type: 'repoError', id: REPO, message: 'boom' }],
    ['repoError with this scan id', { type: 'repoError', scanId: 2, id: REPO, message: 'boom' }],
  ])('drops %s for a listed realpath this scan has not found', (_name, event) => {
    const before = apply([startedAs(2)], firstScan);
    expect(before.entries.has(REPO)).toBe(true);
    const after = reduceScan(before, event);
    expect(after).toBe(before);
    expect(after.entries.get(REPO)).toMatchObject({ status: 'loaded', details: OLD });
  });

  it('keeps the last details when this scan finds the entry again, then shows its own details whole', () => {
    const refound = apply([startedAs(2), found(REPO)], firstScan);
    expect(refound.entries.get(REPO)).toMatchObject({ status: 'loaded', details: OLD });
    expect(refound.entries.get(REPO)!.details).toBe(OLD);

    const settled = reduceScan(refound, detailsFrom(2, NEW)).entries.get(REPO)!;
    expect(settled.status).toBe('loaded');
    expect(settled.details).toEqual(NEW);
    expect(settled.details).not.toHaveProperty('definesFilters');
    expect(settled.details).not.toHaveProperty('fetchError');
  });

  it('keeps the last details when this scan finds the entry again, then shows its error instead', () => {
    const refound = apply([startedAs(2), found(REPO)], firstScan);
    expect(refound.entries.get(REPO)!.details).toBe(OLD);

    const failed = reduceScan(refound, { type: 'repoError', id: REPO, message: 'git status failed' }).entries.get(REPO)!;
    expect(failed).toMatchObject({ status: 'error', error: 'git status failed' });
    expect(failed.details).toBeUndefined();
  });

  it('shows details after an update for a listed entry this scan has not found yet', () => {
    const store = createScanStore(apply([startedAs(2)], firstScan));
    const listener = vi.fn();
    store.subscribe(listener);
    store.applyUpdatedDetails(REPO, NEW);
    expect(store.getState().entries.get(REPO)).toMatchObject({ status: 'loaded', details: NEW });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('createScanStore', () => {
  it('notifies subscribers on change and stops after unsubscribe', () => {
    const store = createScanStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.dispatch(started);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getState().scanning).toBe(true);
    unsubscribe();
    store.dispatch(finished);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each<ScanEvent>([
    { type: 'repoDetails', scanId: SCAN, id:'/nope', details: DETAILS },
    { type: 'repoError', id: '/nope', message: 'git failed' },
  ])('does not notify subscribers when $type changes nothing', (event) => {
    const store = createScanStore();
    store.dispatch(started);
    const listener = vi.fn();
    store.subscribe(listener);
    store.dispatch(event);
    expect(listener).not.toHaveBeenCalled();
  });
});
