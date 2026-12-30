// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  GroupChangeResult,
  GroupDirection,
  GroupList,
  GroupResult,
  GroupsApi,
  MoveGroupResult,
  UndoGroupChangeResult,
} from '../../shared/types';
import { useGroups } from './useGroups';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const WORK: GroupList = { groups: [{ id: 'g1', name: 'Work' }], members: [{ realpath: '/code/app', groupId: 'g1' }] };
const UNKNOWN: GroupChangeResult = { ok: false, error: 'unknown-group' };
const CHANGED: GroupChangeResult = { ok: true, changeToken: 'change', undoMs: 10_000 };

/** A mocked bridge whose `listGroups` returns `served` at the time of the call. */
function fakeApi(served: GroupList = WORK) {
  const state = { served };
  const api = {
    listGroups: vi.fn(async () => state.served),
    createGroup: vi.fn(async (_name: string): Promise<GroupChangeResult> => CHANGED),
    renameGroup: vi.fn(async (_id: string, _name: string): Promise<GroupResult> => ({ ok: true })),
    deleteGroup: vi.fn(async (_id: string): Promise<GroupChangeResult> => CHANGED),
    moveRepoToGroup: vi.fn(async (_realpath: string, _groupId: string | null): Promise<GroupChangeResult> => CHANGED),
    moveGroup: vi.fn(async (_id: string, _direction: GroupDirection): Promise<MoveGroupResult> => ({ ok: true })),
    moveRepos: vi.fn(async (_realpaths: string[], _groupId: string | null): Promise<GroupChangeResult> => CHANGED),
    createGroupWithMembers: vi.fn(async (_name: string, _realpaths: string[]): Promise<GroupChangeResult> => CHANGED),
    undoGroupChange: vi.fn(async (_token: string): Promise<UndoGroupChangeResult> => ({ ok: true })),
  } satisfies GroupsApi;
  return { api, state };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = () => act(async () => {});

async function mounted(api: GroupsApi) {
  const hook = renderHook(({ scans }) => useGroups(api, scans), { initialProps: { scans: 0 } });
  await settle();
  return hook;
}

describe('useGroups', () => {
  it('loads the groups once on mount', async () => {
    const { api } = fakeApi();
    const { result } = await mounted(api);
    expect(api.listGroups).toHaveBeenCalledTimes(1);
    expect(result.current.groups).toEqual(WORK.groups);
    expect(result.current.members).toEqual(WORK.members);
  });

  it('starts with no groups before the first load resolves', () => {
    const { api } = fakeApi();
    api.listGroups.mockReturnValueOnce(new Promise(() => {}));
    const { result } = renderHook(() => useGroups(api));
    expect(result.current.groups).toEqual([]);
    expect(result.current.members).toEqual([]);
  });

  it('loads them again each time a scan ends', async () => {
    const { api, state } = fakeApi();
    const { result, rerender } = await mounted(api);
    state.served = { groups: WORK.groups, members: [{ realpath: '/code/moved', groupId: 'g1' }] };

    rerender({ scans: 1 });
    await settle();
    expect(api.listGroups).toHaveBeenCalledTimes(2);
    expect(result.current.members).toEqual([{ realpath: '/code/moved', groupId: 'g1' }]);

    rerender({ scans: 2 });
    await settle();
    expect(api.listGroups).toHaveBeenCalledTimes(3);
  });

  it('does not load again on a render with the same scan count', async () => {
    const { api } = fakeApi();
    const { rerender } = await mounted(api);
    rerender({ scans: 0 });
    await settle();
    expect(api.listGroups).toHaveBeenCalledTimes(1);
  });

  it.each([
    { change: 'createGroup', call: (g: ReturnType<typeof useGroups>) => g.createGroup('Side') },
    { change: 'renameGroup', call: (g: ReturnType<typeof useGroups>) => g.renameGroup('g1', 'Job') },
    { change: 'deleteGroup', call: (g: ReturnType<typeof useGroups>) => g.deleteGroup('g1') },
    { change: 'moveRepoToGroup', call: (g: ReturnType<typeof useGroups>) => g.moveRepoToGroup('/code/app', null) },
    { change: 'moveRepos', call: (g: ReturnType<typeof useGroups>) => g.moveRepos(['/code/app'], 'g1') },
    { change: 'createGroupWithMembers', call: (g: ReturnType<typeof useGroups>) => g.createGroupWithMembers('Side', ['/code/app']) },
    { change: 'undoGroupChange', call: (g: ReturnType<typeof useGroups>) => g.undoGroupChange('change') },
    { change: 'moveGroup', call: (g: ReturnType<typeof useGroups>) => g.moveGroup('g1', 'down') },
  ] as const)('loads them again once after a successful $change, and passes the call through', async ({ change, call }) => {
    const { api, state } = fakeApi();
    const { result } = await mounted(api);
    state.served = { groups: [], members: [] };

    let returned: GroupResult | UndoGroupChangeResult | MoveGroupResult | undefined;
    await act(async () => {
      returned = await call(result.current);
    });
    expect(returned).toEqual(
      change === 'renameGroup' || change === 'undoGroupChange' || change === 'moveGroup' ? { ok: true } : CHANGED,
    );
    expect(api[change]).toHaveBeenCalledTimes(1);
    expect(api.listGroups).toHaveBeenCalledTimes(2);
    expect(result.current.groups).toEqual([]);
  });

  it('passes the arguments of each change to the bridge', async () => {
    const { api } = fakeApi();
    const { result } = await mounted(api);
    await act(async () => {
      await result.current.createGroup('Side');
      await result.current.renameGroup('g1', 'Job');
      await result.current.deleteGroup('g1');
      await result.current.moveRepoToGroup('/code/app', 'g2');
      await result.current.moveRepos(['/code/app', '/code/api'], null);
      await result.current.createGroupWithMembers('New', ['/code/api']);
      await result.current.undoGroupChange('token-1');
      await result.current.moveGroup('g2', 'up');
    });
    expect(api.moveGroup).toHaveBeenCalledWith('g2', 'up');
    expect(api.createGroup).toHaveBeenCalledWith('Side');
    expect(api.renameGroup).toHaveBeenCalledWith('g1', 'Job');
    expect(api.deleteGroup).toHaveBeenCalledWith('g1');
    expect(api.moveRepoToGroup).toHaveBeenCalledWith('/code/app', 'g2');
    expect(api.moveRepos).toHaveBeenCalledWith(['/code/app', '/code/api'], null);
    expect(api.createGroupWithMembers).toHaveBeenCalledWith('New', ['/code/api']);
    expect(api.undoGroupChange).toHaveBeenCalledWith('token-1');
  });

  it('does not load again after an undo main refuses as STALE', async () => {
    const { api } = fakeApi();
    api.undoGroupChange.mockResolvedValueOnce({ ok: false, error: 'STALE' });
    const { result } = await mounted(api);
    await act(async () => {
      expect(await result.current.undoGroupChange('old')).toEqual({ ok: false, error: 'STALE' });
    });
    expect(api.listGroups).toHaveBeenCalledTimes(1);
  });

  it('resolves a change only once the reload after it has settled', async () => {
    const { api } = fakeApi();
    const { result } = await mounted(api);
    const next = deferred<GroupList>();
    api.listGroups.mockReturnValueOnce(next.promise);
    const done = vi.fn();
    await act(async () => void result.current.deleteGroup('g1').then(done));
    expect(api.listGroups).toHaveBeenCalledTimes(2);
    expect(done).not.toHaveBeenCalled();
    await act(async () => next.resolve({ groups: [], members: [] }));
    expect(done).toHaveBeenCalledWith(CHANGED);
  });

  it('loads them again when asked', async () => {
    const { api, state } = fakeApi();
    const { result } = await mounted(api);
    state.served = { groups: [], members: [] };
    await act(() => result.current.reload());
    expect(api.listGroups).toHaveBeenCalledTimes(2);
    expect(result.current.groups).toEqual([]);
  });

  it('does not load again after a change main refuses, and returns the refusal', async () => {
    const { api } = fakeApi();
    api.deleteGroup.mockResolvedValueOnce(UNKNOWN);
    const { result } = await mounted(api);
    let returned: GroupResult | undefined;
    await act(async () => {
      returned = await result.current.deleteGroup('gone');
    });
    expect(returned).toEqual(UNKNOWN);
    expect(api.listGroups).toHaveBeenCalledTimes(1);
    expect(result.current.groups).toEqual(WORK.groups);
  });

  it.each([
    { error: 'unknown-group', loads: 2 },
    { error: 'unknown-repo', loads: 1 },
  ] as const)('has loaded $loads time(s) after a move main refuses with $error', async ({ error, loads }) => {
    const { api } = fakeApi();
    api.moveRepoToGroup.mockResolvedValueOnce({ ok: false, error });
    const { result } = await mounted(api);
    await act(async () => {
      expect(await result.current.moveRepoToGroup('/code/app', 'gone')).toEqual({ ok: false, error });
    });
    expect(api.listGroups).toHaveBeenCalledTimes(loads);
  });

  it.each([
    { error: 'unknown-group', loads: 2 },
    { error: 'unknown-repo', loads: 1 },
  ] as const)('has loaded $loads time(s) after a bulk move main refuses with $error', async ({ error, loads }) => {
    const { api } = fakeApi();
    api.moveRepos.mockResolvedValueOnce({ ok: false, error });
    const { result } = await mounted(api);
    await act(async () => {
      expect(await result.current.moveRepos(['/code/app'], 'gone')).toEqual({ ok: false, error });
    });
    expect(api.listGroups).toHaveBeenCalledTimes(loads);
  });

  it('does not load again when a change throws, and rethrows', async () => {
    const { api } = fakeApi();
    api.createGroup.mockRejectedValueOnce(new Error('ipc down'));
    const { result } = await mounted(api);
    await act(async () => {
      await expect(result.current.createGroup('Side')).rejects.toThrow('ipc down');
    });
    expect(api.listGroups).toHaveBeenCalledTimes(1);
  });

  it('keeps the groups shown and logs when a reload fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { api } = fakeApi();
    const { result, rerender } = await mounted(api);
    api.listGroups.mockRejectedValueOnce(new Error('ipc down'));
    rerender({ scans: 1 });
    await settle();
    expect(result.current.groups).toEqual(WORK.groups);
    expect(error).toHaveBeenCalledWith('Could not load the repo groups', expect.any(Error));
  });

  it.each([
    { outcome: 'succeeds', settleWith: (d: ReturnType<typeof deferred<GroupList>>) => d.resolve(WORK) },
    { outcome: 'fails', settleWith: (d: ReturnType<typeof deferred<GroupList>>) => d.reject(new Error('ipc down')) },
  ])('reports loaded only once the first load settles, when it $outcome', async ({ settleWith }) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { api } = fakeApi();
    const first = deferred<GroupList>();
    api.listGroups.mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useGroups(api));
    await settle();
    expect(result.current.loaded).toBe(false);
    await act(async () => settleWith(first));
    expect(result.current.loaded).toBe(true);
  });

  // Each row names which of two overlapping loads resolves first and how each ends.
  it.each([
    { order: 'newer first', older: 'ok', newer: 'ok', first: 'newer', shows: 'newer' },
    { order: 'older first', older: 'ok', newer: 'ok', first: 'older', shows: 'newer' },
    { order: 'newer fails first', older: 'ok', newer: 'fail', first: 'newer', shows: 'older' },
    { order: 'newer fails last', older: 'ok', newer: 'fail', first: 'older', shows: 'older' },
    { order: 'older fails first', older: 'fail', newer: 'ok', first: 'older', shows: 'newer' },
  ] as const)('applies the newest load that succeeds ($order)', async ({ older, newer, first, shows }) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const OLDER: GroupList = WORK;
    const NEWER: GroupList = { groups: [{ id: 'g2', name: 'Side' }], members: [] };
    const { api } = fakeApi();
    const loads = { older: deferred<GroupList>(), newer: deferred<GroupList>() };
    const outcome = { older, newer };
    const lists = { older: OLDER, newer: NEWER };
    api.listGroups.mockReturnValueOnce(loads.older.promise).mockReturnValueOnce(loads.newer.promise);
    const { result, rerender } = renderHook(({ scans }) => useGroups(api, scans), { initialProps: { scans: 0 } });
    rerender({ scans: 1 });

    const finish = async (which: 'older' | 'newer') =>
      act(async () => {
        if (outcome[which] === 'ok') loads[which].resolve(lists[which]);
        else loads[which].reject(new Error('ipc down'));
      });
    await finish(first);
    await finish(first === 'older' ? 'newer' : 'older');
    expect(result.current.groups).toEqual(lists[shows].groups);
  });

  it('ignores an older load that resolves after a newer one', async () => {
    const { api } = fakeApi();
    const older = deferred<GroupList>();
    const newer = deferred<GroupList>();
    api.listGroups.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const { result, rerender } = renderHook(({ scans }) => useGroups(api, scans), { initialProps: { scans: 0 } });
    rerender({ scans: 1 });

    await act(async () => newer.resolve({ groups: [], members: [] }));
    await act(async () => older.resolve(WORK));
    expect(result.current.groups).toEqual([]);
  });
});
