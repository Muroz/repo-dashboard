// What each repo card's Group select reads and calls. A failed move's message
// lives here, not in the card: the reload after it can put the card in another
// section, which remounts it.

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import type { GroupList, GroupResult } from '../../shared/types';
import type { GroupsState } from '../hooks/useGroups';
import { selectGroupIds, selectShownGroups } from '../selectors/repoList';

const FAILED_MESSAGE = 'Could not change the group.';

const FAILURE_MESSAGES: Partial<Record<Exclude<GroupResult, { ok: true }>['error'], string>> = {
  'unknown-group': 'That group no longer exists.',
  'unknown-repo': 'This repo is no longer in the scan.',
};

interface RepoGroups {
  /** In stored order. */
  groups: GroupList['groups'];
  /** Each grouped repo's group id, by realpath. */
  groupIds: ReadonlyMap<string, string>;
  /** The message of each repo's last move, by realpath, if it failed. */
  errors: ReadonlyMap<string, string>;
  move(realpath: string, groupId: string | null): void;
  clearError(realpath: string): void;
}

const GroupsContext = createContext<RepoGroups>({
  groups: [],
  groupIds: new Map(),
  errors: new Map(),
  move: () => {},
  clearError: () => {},
});

export const useRepoGroups = () => useContext(GroupsContext);

export interface GroupsProviderProps {
  value: Pick<GroupsState, 'groups' | 'members' | 'moveRepoToGroup'>;
  children: ReactNode;
}

/** Gives every repo card below it the groups and the move call. `App` passes `useGroups`. */
export function GroupsProvider({ value, children }: GroupsProviderProps) {
  const { groups, members, moveRepoToGroup } = value;
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(() => new Map());
  const latestMove = useRef(new Map<string, number>());

  const setError = useCallback((realpath: string, message: string | null) => {
    setErrors((current) => {
      if (message === null && !current.has(realpath)) return current;
      const next = new Map(current);
      if (message === null) next.delete(realpath);
      else next.set(realpath, message);
      return next;
    });
  }, []);

  const move = useCallback(
    (realpath: string, groupId: string | null) => {
      const request = (latestMove.current.get(realpath) ?? 0) + 1;
      latestMove.current.set(realpath, request);
      // A slow earlier move must not show its failure over a newer one's result.
      const fail = (message: string) => {
        if (latestMove.current.get(realpath) === request) setError(realpath, message);
      };
      setError(realpath, null);
      moveRepoToGroup(realpath, groupId).then(
        (result) => {
          if (!result.ok) fail(FAILURE_MESSAGES[result.error] ?? FAILED_MESSAGE);
        },
        () => fail(FAILED_MESSAGE),
      );
    },
    [moveRepoToGroup, setError],
  );

  const context = useMemo<RepoGroups>(
    () => ({
      groups: selectShownGroups(groups),
      groupIds: selectGroupIds(groups, members),
      errors,
      move,
      clearError: (realpath) => setError(realpath, null),
    }),
    [groups, members, errors, move, setError],
  );
  return <GroupsContext.Provider value={context}>{children}</GroupsContext.Provider>;
}
