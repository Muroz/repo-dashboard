import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GroupList, GroupResult, GroupsApi } from '../../shared/types';

export interface GroupsState {
  /** False until the first load settles, whether it succeeds or fails. */
  loaded: boolean;
  groups: GroupList['groups'];
  members: GroupList['members'];
  /** Loads the groups again. Resolves once the load settles, and never rejects. */
  reload(): Promise<void>;
  // A change that main accepts resolves only once the reload after it settles.
  createGroup(name: string): Promise<GroupResult>;
  renameGroup(id: string, name: string): Promise<GroupResult>;
  deleteGroup(id: string): Promise<GroupResult>;
  moveRepoToGroup(realpath: string, groupId: string | null): Promise<GroupResult>;
}

const EMPTY: GroupList = { groups: [], members: [] };

/**
 * Loads the repo groups and their members on mount, after each change that
 * main accepts, after a move into a group main no longer has, and each time
 * `scansFinished` changes. Main reconciles
 * membership before it sends `scanFinished` (ADR-0040 clause 6), so a reload
 * then picks up repos that moved.
 */
export function useGroups(api: GroupsApi, scansFinished = 0): GroupsState {
  const [list, setList] = useState<GroupList>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  // Loads are numbered as they start. A reply applies only if no later load
  // has applied yet, so a slow older reply cannot bring back a group that a
  // newer one no longer lists, while a failed newer load blocks nothing.
  const started = useRef(0);
  const applied = useRef(0);

  const reload = useCallback(() => {
    const mine = ++started.current;
    return api
      .listGroups()
      .then(
        (next) => {
          if (mine <= applied.current) return;
          applied.current = mine;
          setList(next);
        },
        // A failed load keeps the groups already shown.
        (error: unknown) => console.error('Could not load the repo groups', error),
      )
      .finally(() => setLoaded(true));
  }, [api]);

  useEffect(() => {
    void reload();
  }, [reload, scansFinished]);

  const reloadIfOk = useCallback(
    async (change: Promise<GroupResult>) => {
      const result = await change;
      if (result.ok) await reload();
      return result;
    },
    [reload],
  );

  return useMemo<GroupsState>(
    () => ({
      loaded,
      groups: list.groups,
      members: list.members,
      reload,
      createGroup: (name) => reloadIfOk(api.createGroup(name)),
      renameGroup: (id, name) => reloadIfOk(api.renameGroup(id, name)),
      deleteGroup: (id) => reloadIfOk(api.deleteGroup(id)),
      moveRepoToGroup: async (realpath, groupId) => {
        const result = await reloadIfOk(api.moveRepoToGroup(realpath, groupId));
        // The user picked the group from `list`, so `list` is out of date.
        if (!result.ok && result.error === 'unknown-group') reload();
        return result;
      },
    }),
    [api, list, loaded, reload, reloadIfOk],
  );
}
