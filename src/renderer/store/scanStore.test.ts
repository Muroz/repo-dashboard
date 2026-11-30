import { describe, expect, it, vi } from 'vitest';
import type { RepoDetails, ScanEvent } from '../../shared/types';
import { createScanStore, initialScanState, reduceScan, type ScanState } from './scanStore';

const DETAILS: RepoDetails = {
  head: { kind: 'branch', name: 'main' },
  changes: { staged: 0, modified: 1, untracked: 0 },
  upstream: null,
  lastCommit: null,
  remoteUrl: null,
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

const started: ScanEvent = { type: 'scanStarted', roots: ['/code'] };
const finished: ScanEvent = { type: 'scanFinished' };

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
    const state = apply([started, found('/code/a'), { type: 'repoDetails', id: '/code/a', details: DETAILS }]);
    expect(state.entries.get('/code/a')).toMatchObject({ status: 'loaded', details: DETAILS });
    expect(state.entries.get('/code/a')?.error).toBeUndefined();
  });

  it('replaces the placeholder with an error on repoError', () => {
    const state = apply([started, found('/code/a'), { type: 'repoError', id: '/code/a', message: 'git status failed' }]);
    expect(state.entries.get('/code/a')).toMatchObject({ status: 'error', error: 'git status failed' });
    expect(state.entries.get('/code/a')?.details).toBeUndefined();
  });

  it('changes only the entry the event names', () => {
    const state = apply([started, found('/code/a'), found('/code/b'), { type: 'repoDetails', id: '/code/b', details: DETAILS }]);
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
    { name: 'repoDetails', events: [{ type: 'repoDetails', id: '/code/wt', details: DETAILS }], status: 'loaded' },
    { name: 'repoError', events: [{ type: 'repoError', id: '/code/wt', message: 'git failed' }], status: 'error' },
    { name: 'no result before scanFinished', events: [], status: 'loading' },
    { name: 'repoGrouped', events: [{ type: 'repoGrouped', id: '/code/wt', mainId: '/code/main' }], status: undefined },
  ])('after $name and scanFinished, a possible worktree has status $status', ({ events, status }) => {
    const state = apply([
      started,
      found('/code/main'),
      found('/code/wt', { maybeWorktree: true }),
      { type: 'repoDetails', id: '/code/main', details: DETAILS },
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
      { type: 'repoDetails', id: '/code/a', details: DETAILS },
      { type: 'repoDetails', id: '/code/b', details: DETAILS },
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

    const second = apply([{ type: 'repoDetails', id: '/code/c', details: DETAILS }, finished], during);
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

  it('ignores results for repos it never saw', () => {
    const state = apply([started]);
    expect(reduceScan(state, { type: 'repoDetails', id: '/nope', details: DETAILS })).toBe(state);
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
    { type: 'repoDetails', id: '/nope', details: DETAILS },
    { type: 'repoError', id: '/nope', message: 'git failed' },
    { type: 'dirError', path: '/code/link', code: 'ESYMLINK', message: 'symlink below root' },
  ])('does not notify subscribers when $type changes nothing', (event) => {
    const store = createScanStore();
    store.dispatch(started);
    const listener = vi.fn();
    store.subscribe(listener);
    store.dispatch(event);
    expect(listener).not.toHaveBeenCalled();
  });
});
