import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  GroupChangeResult,
  GroupDirection,
  GroupList,
  GroupResult,
  GroupsApi,
  MoveGroupResult,
  UndoGroupChangeResult,
} from '../../shared/types';

export interface GroupsState {
  /** False until the first load settles, whether it succeeds or fails. */
  loaded: boolean;
  groups: GroupList['groups'];
  members: GroupList['members'];
  /** Loads the groups again. Resolves once the load settles, and never rejects. */
  reload(): Promise<void>;
  // A change that main accepts resolves only once the reload after it settles.
  createGroup(name: string): Promise<GroupChangeResult>;
  renameGroup(id: string, name: string): Promise<GroupResult>;
  deleteGroup(id: string): Promise<GroupChangeResult>;
  moveRepoToGroup(realpath: string, groupId: string | null): Promise<GroupChangeResult>;
  moveGroup(id: string, direction: GroupDirection): Promise<MoveGroupResult>;
  moveRepos(realpaths: string[], groupId: string | null): Promise<GroupChangeResult>;
  createGroupWithMembers(name: string, realpaths: string[]): Promise<GroupChangeResult>;
  undoGroupChange(changeToken: string): Promise<UndoGroupChangeResult>;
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
    async <R extends { ok: boolean }>(change: Promise<R>): Promise<R> => {
      const result = await change;
      if (result.ok) await reload();
      return result;
    },
    [reload],
  );

  /**
   * When main answers `unknown-group`, another window or change deleted that
   * group, so the shown list is out of date. Reload it.
   */
  const reloadIfGroupGone = useCallback(
    async (change: Promise<GroupChangeResult>) => {
      const result = await reloadIfOk(change);
      if (!result.ok && result.error === 'unknown-group') void reload();
      return result;
    },
    [reload, reloadIfOk],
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
      moveRepoToGroup: (realpath, groupId) => reloadIfGroupGone(api.moveRepoToGroup(realpath, groupId)),
      moveGroup: (id, direction) => reloadIfOk(api.moveGroup(id, direction)),
      moveRepos: (realpaths, groupId) => reloadIfGroupGone(api.moveRepos(realpaths, groupId)),
      createGroupWithMembers: (name, realpaths) => reloadIfOk(api.createGroupWithMembers(name, realpaths)),
      undoGroupChange: (changeToken) => reloadIfOk(api.undoGroupChange(changeToken)),
    }),
    [api, list, loaded, reload, reloadIfOk, reloadIfGroupGone],
  );
}
