// Decides whether the repo list shows its entries or one of its two empty
// states (requirement R-8 in `docs/flow/prd.md`).

import type { RepoEntry } from '../../shared/types';
import type { RootError } from '../store/scanStore';

/**
 * - `add-root`: there are no roots, or no configured root is a folder, so the user
 *   needs to add one.
 * - `no-repos`: every root was read and none holds a repo.
 * - `list`: anything else, including a scan that has not finished yet. A root
 *   that failed shows its inline error above the list (requirement R-7).
 */
export type ListView = 'list' | 'add-root' | 'no-repos';

export interface ListViewInput {
  entries: readonly RepoEntry[];
  rootErrors: readonly RootError[];
  /** Roots of the last finished scan; `null` until one finishes. */
  finishedRoots: readonly string[] | null;
}

/**
 * Root error codes that mean no folder is there: the path is gone, runs
 * through a file, is a file, or is a symlink loop. Any other code, such as
 * `EACCES` or `EIO`, may still be a folder, so the list view shows the inline
 * error instead.
 */
export const MISSING_ROOT_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'ELOOP']);

export function selectListView({ entries, rootErrors, finishedRoots }: ListViewInput): ListView {
  if (finishedRoots === null || entries.length > 0) return 'list';
  if (finishedRoots.length === 0) return 'add-root';
  const missing = new Set(rootErrors.filter((error) => MISSING_ROOT_CODES.has(error.code)).map((error) => error.path));
  if (finishedRoots.every((root) => missing.has(root))) return 'add-root';
  if (rootErrors.length === 0) return 'no-repos';
  return 'list';
}
