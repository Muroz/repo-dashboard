import { WORKTREE_DETAILS_ROWS } from '../rowLayout';
import { SkeletonRows } from './SkeletonRows';

/** Stands in for an expanded worktree row's `RepoDetails` until git returns them. */
export function WorktreeDetailsSkeleton() {
  return (
    <SkeletonRows rows={WORKTREE_DETAILS_ROWS} label="Loading worktree details" testId="worktree-details-skeleton" />
  );
}
