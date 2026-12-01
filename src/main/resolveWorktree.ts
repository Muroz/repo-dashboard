// Turns a `WorktreeRef` from the renderer into a path main may use. The path
// always comes from main's own scan state, never from the renderer, and is
// checked with `fs.realpath` and an absolute-path test just before use
// (ADR-0020 clause 8).

import { worktreeState, type WorktreeInfo, type WorktreeRef, type WorktreeState } from '../shared/types';
import { checkWorktreePath as defaultCheck } from './git/worktrees';
import type { ScannedRepos } from './scannedRepos';

export interface ResolveWorktreeDeps {
  scannedRepos: Pick<ScannedRepos, 'get'>;
  /** Tests pass a fake. */
  checkWorktreePath?: (worktreePath: string) => Promise<string | null>;
}

export type WorktreeLookup =
  | { error: 'UNKNOWN_WORKTREE' }
  | { state: Exclude<WorktreeState, 'ok'> }
  | { path: string };

/** Reads a `WorktreeRef` from an IPC argument, or returns `null` for any other shape. */
export function parseWorktreeRef(request: unknown): WorktreeRef | null {
  if (typeof request !== 'object' || request === null) return null;
  const { repoId, index } = request as Record<string, unknown>;
  if (typeof repoId !== 'string' || typeof index !== 'number' || !Number.isInteger(index) || index < 0) return null;
  return { repoId, index };
}

/** Finds the listed worktree a request names, or `null`. Checks no path. */
export function findWorktree(scannedRepos: Pick<ScannedRepos, 'get'>, request: unknown): WorktreeInfo | null {
  const ref = parseWorktreeRef(request);
  if (ref === null) return null;
  return scannedRepos.get(ref.repoId)?.worktrees?.[ref.index] ?? null;
}

/**
 * Resolves a request to the checked realpath of a worktree that git may run
 * in. A prunable or missing worktree, or one whose path fails the check now,
 * gives its state instead.
 */
export async function resolveWorktree(deps: ResolveWorktreeDeps, request: unknown): Promise<WorktreeLookup> {
  const worktree = findWorktree(deps.scannedRepos, request);
  if (worktree === null) return { error: 'UNKNOWN_WORKTREE' };
  const state = worktreeState(worktree);
  if (state !== 'ok') return { state };
  // The scan's check can be minutes old, and the repo writes the paths git
  // prints (ADR-0006 clause 1), so check again.
  const checked = await (deps.checkWorktreePath ?? defaultCheck)(worktree.path);
  return checked === null ? { state: 'missing' } : { path: checked };
}
