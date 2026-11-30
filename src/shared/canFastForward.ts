// Decides whether a repo may be fast-forwarded (ADR-0009 clauses 3 and 5).
// The card uses it to show the Update button, and main checks it again on
// fresh status just before it runs `git merge`.

import type { RepoDetails } from './types';

export type FastForwardFacts = Pick<RepoDetails, 'head' | 'changes' | 'upstream'>;

/**
 * True only for a branch, not a detached HEAD, that has an upstream, is 0
 * ahead and at least 1 behind, has no staged or modified files, and whose repo
 * defines no filter driver of its own. Untracked files are allowed: git
 * refuses the merge itself when one would be overwritten.
 */
export function canFastForward(details: FastForwardFacts, repoDefinesFilters: boolean): boolean {
  const { head, changes, upstream } = details;
  return (
    head.kind === 'branch' &&
    upstream !== null &&
    upstream.ahead === 0 &&
    upstream.behind >= 1 &&
    changes.staged === 0 &&
    changes.modified === 0 &&
    !repoDefinesFilters
  );
}
