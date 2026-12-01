// Which worktree rows are open, and the details each one read, kept outside the
// scan state. A Refresh replaces a repo's details, and a filter can unmount
// its card, but an open row stays open while its worktree is still listed.

import type { WorktreeDetails, WorktreeDetailsApi, WorktreeInfo } from '../../shared/types';

export type WorktreeRowDetails =
  | { status: 'loading' }
  | { status: 'loaded'; details: WorktreeDetails }
  | { status: 'error'; message: string };

export interface WorktreeRow {
  open: boolean;
  /** `undefined` until the row is first opened. */
  details: WorktreeRowDetails | undefined;
}

export interface WorktreeRowsStore {
  /** The same object until the row changes, as `useSyncExternalStore` needs. */
  get(repoId: string, worktreePath: string): WorktreeRow;
  /**
   * Opens or closes a row. The first open reads the details. Opening a row
   * closes the repo's other open row and cancels its read if still in flight.
   */
  toggle(repoId: string, worktreePath: string): void;
  /**
   * Takes the repo's worktree list from a new scan. It forgets rows no longer
   * listed, or now prunable or missing. It reads every open row again, keeping
   * the details it shows until the new ones arrive (ADR-0019 clause 5), and
   * drops the details of closed rows, so they read again on open. It does
   * nothing when given the same array it last saw, so a remount reads nothing.
   */
  sync(repoId: string, worktrees: readonly WorktreeInfo[]): void;
  /**
   * Whether the repo's worktree section lists its rows. It starts closed, so
   * a scan never adds rows to a card on its own (ADR-0019 clause 5).
   */
  isSectionOpen(repoId: string): boolean;
  toggleSection(repoId: string): void;
  /** Returns a function that removes the listener. */
  subscribe(listener: () => void): () => void;
}

const CLOSED: WorktreeRow = { open: false, details: undefined };

export const WORKTREE_DETAILS_FAILED = 'Could not read this worktree.';

export function createWorktreeRowsStore(api: WorktreeDetailsApi | null): WorktreeRowsStore {
  const rows = new Map<string, Map<string, WorktreeRow>>();
  const lists = new Map<string, readonly WorktreeInfo[]>();
  // The read in flight for each row. A reply whose token is not here, because
  // a newer read replaced it or the row dropped it, must not show.
  const latest = new Map<string, symbol>();
  const openSections = new Set<string>();
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  const set = (repoId: string, worktreePath: string, row: WorktreeRow): void => {
    let repo = rows.get(repoId);
    if (repo === undefined) rows.set(repoId, (repo = new Map()));
    repo.set(worktreePath, row);
  };
  const key = (repoId: string, worktreePath: string): string => `${repoId}\0${worktreePath}`;

  /**
   * Forgets a row's read in flight, if any, so its reply can't show, and asks
   * main to stop it. It names the worktree by its index in `list`, the list
   * that read was sent with.
   */
  const dropRead = (repoId: string, worktreePath: string, list: readonly WorktreeInfo[] | undefined): void => {
    if (latest.delete(key(repoId, worktreePath)) && api !== null) {
      const index = list?.findIndex((worktree) => worktree.path === worktreePath) ?? -1;
      if (index !== -1) void api.cancelWorktreeDetails({ repoId, index }).catch(() => {});
    }
  };

  const load = (repoId: string, worktreePath: string): void => {
    const token = Symbol(worktreePath);
    latest.set(key(repoId, worktreePath), token);
    // A row already showing a result keeps it in place until the new one arrives.
    const shown = rows.get(repoId)?.get(worktreePath)?.details;
    set(repoId, worktreePath, {
      open: true,
      details: shown === undefined || shown.status === 'loading' ? { status: 'loading' } : shown,
    });
    const settle = (details: WorktreeRowDetails): void => {
      if (latest.get(key(repoId, worktreePath)) !== token) return;
      latest.delete(key(repoId, worktreePath));
      const row = rows.get(repoId)?.get(worktreePath);
      if (row === undefined) return;
      set(repoId, worktreePath, { ...row, details });
      notify();
    };
    // Main names a worktree by its index in the repo's list, not by path.
    const index = lists.get(repoId)?.findIndex((worktree) => worktree.path === worktreePath) ?? -1;
    if (api === null || index === -1) {
      settle({ status: 'error', message: WORKTREE_DETAILS_FAILED });
      return;
    }
    api.getWorktreeDetails({ repoId, index }).then(
      (result) => {
        // Main cancels a read when a newer read of the same row replaces it,
        // or when `dropRead` stops it. Either way the row no longer waits on it.
        if ('cancelled' in result) return;
        settle(result.ok ? { status: 'loaded', details: result.details } : { status: 'error', message: result.message });
      },
      () => settle({ status: 'error', message: WORKTREE_DETAILS_FAILED }),
    );
  };

  return {
    get(repoId, worktreePath) {
      return rows.get(repoId)?.get(worktreePath) ?? CLOSED;
    },
    toggle(repoId, worktreePath) {
      const row = rows.get(repoId)?.get(worktreePath) ?? CLOSED;
      if (!row.open) {
        // At most one open row per card: opening one closes the others and
        // stops a read still in flight there (ADR-0020 clause 4).
        for (const [otherPath, other] of rows.get(repoId) ?? []) {
          if (otherPath === worktreePath || !other.open) continue;
          if (latest.has(key(repoId, otherPath))) {
            dropRead(repoId, otherPath, lists.get(repoId));
            // What it shows is stale or empty, so it reads again on open.
            set(repoId, otherPath, CLOSED);
          } else {
            set(repoId, otherPath, { ...other, open: false });
          }
        }
      }
      if (row.open) set(repoId, worktreePath, { ...row, open: false });
      else if (row.details === undefined) load(repoId, worktreePath);
      else set(repoId, worktreePath, { ...row, open: true });
      notify();
    },
    sync(repoId, worktrees) {
      const previous = lists.get(repoId);
      if (previous === worktrees) return;
      lists.set(repoId, worktrees);
      const repo = rows.get(repoId);
      if (previous === undefined || repo === undefined) return;
      const readable = new Set(worktrees.filter((w) => !w.prunable && !w.missing).map((w) => w.path));
      for (const [worktreePath, row] of repo) {
        if (!readable.has(worktreePath)) {
          dropRead(repoId, worktreePath, previous);
          repo.delete(worktreePath);
        } else if (row.open) {
          // The row's index may have moved, so stop the old read by its old index.
          dropRead(repoId, worktreePath, previous);
          load(repoId, worktreePath);
        } else {
          // A closed row's details are from the last scan; read them again on
          // open, and drop a read still in flight so it can't fill them back in.
          dropRead(repoId, worktreePath, previous);
          repo.set(worktreePath, CLOSED);
        }
      }
      notify();
    },
    isSectionOpen(repoId) {
      return openSections.has(repoId);
    },
    toggleSection(repoId) {
      if (!openSections.delete(repoId)) openSections.add(repoId);
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
