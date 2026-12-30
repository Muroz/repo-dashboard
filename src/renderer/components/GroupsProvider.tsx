// This provider gives each repo card's Group select, the Move to group dialog,
// the group section menus and the Settings groups editor their group data and calls. It also holds the Undo message for the
// newest group change. A failed move's message and the Move to group dialog
// live here, not in the card: the reload after a change can put the card in
// another section, which remounts it.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { GroupChangeResult, GroupDirection, GroupList, GroupResult, MoveGroupResult } from '../../shared/types';
import type { GroupsState } from '../hooks/useGroups';
import { selectGroupIds, selectShownGroups } from '../selectors/repoList';
import { MoveToGroupDialog, type RepoRef } from './MoveToGroupDialog';

const FAILED_MESSAGE = 'Could not change the group.';

const FAILURE_MESSAGES: Partial<Record<Exclude<GroupResult, { ok: true }>['error'], string>> = {
  'unknown-group': 'That group no longer exists.',
  'unknown-repo': 'This repo is no longer in the scan.',
};

export const UNDO_STALE_MESSAGE = 'This change can no longer be undone';
export const UNDO_FAILED_MESSAGE = 'Could not undo the change. Try again.';

const missingProvider = () => Promise.reject(new Error('No GroupsProvider above this component'));

interface RepoGroups {
  /** In stored order. */
  groups: GroupList['groups'];
  /** Each grouped repo's group id, by realpath. */
  groupIds: ReadonlyMap<string, string>;
  /** The message of each repo's last move, by realpath, if it failed. */
  errors: ReadonlyMap<string, string>;
  /** `repoName` goes in the Undo message's text. */
  move(realpath: string, groupId: string | null, repoName: string): void;
  clearError(realpath: string): void;
  /** Loads the groups again. Resolves once the load settles, and never rejects. */
  reload(): Promise<void>;
  // Each of these shows the Undo message when main returns a change token.
  moveRepos(realpaths: string[], groupId: string | null): Promise<GroupChangeResult>;
  createGroup(name: string): Promise<GroupChangeResult>;
  createGroupWithMembers(name: string, realpaths: string[]): Promise<GroupChangeResult>;
  deleteGroup(id: string): Promise<GroupChangeResult>;
  // Main can't undo a rename or a reorder (ADR-0065 clause 5), so these show no Undo message.
  renameGroup(id: string, name: string): Promise<GroupResult>;
  moveGroup(id: string, direction: GroupDirection): Promise<MoveGroupResult>;
  /**
   * Opens the one Move to group dialog for these repos. `onMoved` runs only
   * when main accepts the change, never when the user closes the dialog.
   */
  openMoveDialog(repos: readonly RepoRef[], onMoved?: () => void): void;
}

const GroupsContext = createContext<RepoGroups>({
  groups: [],
  groupIds: new Map(),
  errors: new Map(),
  move: () => {},
  clearError: () => {},
  reload: async () => {},
  moveRepos: missingProvider,
  createGroup: missingProvider,
  createGroupWithMembers: missingProvider,
  deleteGroup: missingProvider,
  renameGroup: missingProvider,
  moveGroup: missingProvider,
  openMoveDialog: () => {},
});

export const useRepoGroups = () => useContext(GroupsContext);

/**
 * The newest undoable group change (ADR-0065 clause 5). There is never more
 * than one: a newer change replaces it. `pending` means the app is waiting for
 * main to answer an Undo call, and `stale` means main refused it, so the
 * message offers no Undo.
 */
export interface UndoState {
  token: string;
  text: string;
  status: 'idle' | 'pending' | 'stale';
}

interface UndoMessageContext {
  undo: UndoState | null;
  /** Calls `undoGroupChange` with the shown token. Does nothing while it waits for a reply, or after a `STALE` reply. */
  undoLast(): void;
}

// Its own context, so a new message re-renders the message alone, not every card.
const UndoContext = createContext<UndoMessageContext>({ undo: null, undoLast: () => {} });

export const useUndoMessage = () => useContext(UndoContext);

export interface GroupsProviderProps {
  value: Pick<
    GroupsState,
    | 'groups'
    | 'members'
    | 'reload'
    | 'moveRepoToGroup'
    | 'moveRepos'
    | 'createGroup'
    | 'createGroupWithMembers'
    | 'deleteGroup'
    | 'renameGroup'
    | 'moveGroup'
    | 'undoGroupChange'
  >;
  children: ReactNode;
}

const repoCount = (count: number) => (count === 1 ? '1 repo' : `${count} repos`);

/**
 * Gives every component below it the groups, the group changes and the Undo
 * message. `App` passes `useGroups`.
 */
export function GroupsProvider({ value, children }: GroupsProviderProps) {
  const {
    groups,
    members,
    reload,
    moveRepoToGroup,
    moveRepos: moveReposCall,
    createGroup: createGroupCall,
    createGroupWithMembers: createWithMembersCall,
    deleteGroup: deleteGroupCall,
    renameGroup,
    moveGroup,
    undoGroupChange,
  } = value;
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(() => new Map());
  const latestMove = useRef(new Map<string, number>());

  // The ref lets `undoLast` and the timer read the shown message without
  // waiting for a render, so a second click finds the first call pending.
  const [undo, setUndo] = useState<UndoState | null>(null);
  const shownUndo = useRef<UndoState | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const putUndo = useCallback((next: UndoState | null) => {
    shownUndo.current = next;
    setUndo(next);
  }, []);
  useEffect(() => () => clearTimeout(undoTimer.current), []);

  // Changes are numbered as they start. `useGroups` settles a change only after
  // its reload, so an older change can settle after a newer one. Its token is
  // then no longer main's newest, and its message must not replace the newer one.
  const startedChanges = useRef(0);
  const shownChange = useRef(0);
  const startChange = useCallback(() => ++startedChanges.current, []);

  /** Replaces the message with this change's, for as long as main accepts its undo. */
  const showUndo = useCallback(
    (result: GroupChangeResult, text: string, change: number) => {
      // A change that changed nothing has no token and leaves the older change undoable.
      if (!result.ok || result.changeToken === null) return;
      if (change < shownChange.current) return;
      shownChange.current = change;
      const token = result.changeToken;
      clearTimeout(undoTimer.current);
      putUndo({ token, text, status: 'idle' });
      undoTimer.current = setTimeout(() => {
        if (shownUndo.current?.token === token) putUndo(null);
      }, result.undoMs);
    },
    [putUndo],
  );

  // Read before the call, so a deleted group's name is still known.
  const groupName = useCallback(
    (groupId: string | null) =>
      groupId === null ? 'Ungrouped' : (groups.find((group) => group.id === groupId)?.name ?? 'a group'),
    [groups],
  );

  const undoLast = useCallback(() => {
    const shown = shownUndo.current;
    if (shown === null || shown.status !== 'idle') return;
    putUndo({ ...shown, status: 'pending' });
    // A reply for a message that a newer change or the timer has replaced changes nothing.
    const stillShown = () => shownUndo.current?.token === shown.token;
    undoGroupChange(shown.token).then(
      (result) => {
        if (!stillShown()) return;
        if (result.ok) {
          clearTimeout(undoTimer.current);
          putUndo(null);
        } else {
          putUndo({ ...shown, text: UNDO_STALE_MESSAGE, status: 'stale' });
        }
      },
      (error: unknown) => {
        console.error('Could not undo the group change', error);
        if (stillShown()) putUndo({ ...shown, text: UNDO_FAILED_MESSAGE, status: 'idle' });
      },
    );
  }, [putUndo, undoGroupChange]);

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
    (realpath: string, groupId: string | null, repoName: string) => {
      const request = (latestMove.current.get(realpath) ?? 0) + 1;
      latestMove.current.set(realpath, request);
      // A slow earlier move must not show its failure over a newer one's result.
      const fail = (message: string) => {
        if (latestMove.current.get(realpath) === request) setError(realpath, message);
      };
      const text = `Moved "${repoName}" to ${groupName(groupId)}`;
      const change = startChange();
      setError(realpath, null);
      moveRepoToGroup(realpath, groupId).then(
        (result) => {
          if (!result.ok) fail(FAILURE_MESSAGES[result.error] ?? FAILED_MESSAGE);
          showUndo(result, text, change);
        },
        () => fail(FAILED_MESSAGE),
      );
    },
    [moveRepoToGroup, setError, groupName, startChange, showUndo],
  );

  const moveRepos = useCallback(
    async (realpaths: string[], groupId: string | null) => {
      const text = `Moved ${repoCount(realpaths.length)} to ${groupName(groupId)}`;
      const change = startChange();
      const result = await moveReposCall(realpaths, groupId);
      showUndo(result, text, change);
      return result;
    },
    [moveReposCall, groupName, startChange, showUndo],
  );

  // Main saves the trimmed name.
  const createGroup = useCallback(
    async (name: string) => {
      const change = startChange();
      const result = await createGroupCall(name);
      showUndo(result, `Created group ${name.trim()}`, change);
      return result;
    },
    [createGroupCall, startChange, showUndo],
  );

  const createGroupWithMembers = useCallback(
    async (name: string, realpaths: string[]) => {
      const change = startChange();
      const result = await createWithMembersCall(name, realpaths);
      showUndo(result, `Created group ${name.trim()}`, change);
      return result;
    },
    [createWithMembersCall, startChange, showUndo],
  );

  const deleteGroup = useCallback(
    async (id: string) => {
      const text = `Deleted group ${groupName(id)}`;
      const change = startChange();
      const result = await deleteGroupCall(id);
      showUndo(result, text, change);
      return result;
    },
    [deleteGroupCall, groupName, startChange, showUndo],
  );

  const [moveDialog, setMoveDialog] = useState<{
    repos: readonly RepoRef[];
    open: boolean;
    onMoved: (() => void) | undefined;
  }>({
    repos: [],
    open: false,
    onMoved: undefined,
  });
  const openMoveDialog = useCallback(
    (repos: readonly RepoRef[], onMoved?: () => void) => setMoveDialog({ repos, open: true, onMoved }),
    [],
  );
  const onMoveDialogOpenChange = useCallback(
    (open: boolean) => setMoveDialog((current) => ({ ...current, open })),
    [],
  );

  const context = useMemo<RepoGroups>(
    () => ({
      groups: selectShownGroups(groups),
      groupIds: selectGroupIds(groups, members),
      errors,
      move,
      clearError: (realpath) => setError(realpath, null),
      reload,
      moveRepos,
      createGroup,
      createGroupWithMembers,
      deleteGroup,
      renameGroup,
      moveGroup,
      openMoveDialog,
    }),
    [
      groups,
      members,
      errors,
      move,
      setError,
      reload,
      moveRepos,
      createGroup,
      createGroupWithMembers,
      deleteGroup,
      renameGroup,
      moveGroup,
      openMoveDialog,
    ],
  );
  const undoContext = useMemo(() => ({ undo, undoLast }), [undo, undoLast]);
  return (
    <GroupsContext.Provider value={context}>
      <UndoContext.Provider value={undoContext}>
        {children}
        <MoveToGroupDialog
          repos={moveDialog.repos}
          open={moveDialog.open}
          onOpenChange={onMoveDialogOpenChange}
          onMoved={moveDialog.onMoved}
        />
      </UndoContext.Provider>
    </GroupsContext.Provider>
  );
}
