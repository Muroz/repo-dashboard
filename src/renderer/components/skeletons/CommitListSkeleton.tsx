import { MAX_LISTED_COMMITS } from '../../../shared/types';
import { commitListRows } from '../rowLayout';
import { SkeletonRows } from './SkeletonRows';

/**
 * The rows a commit list will take, from the count the scan showed. The count
 * can be stale, so the loaded list may differ when the repo changed since.
 */
export function expectedCommitListRows(count: number): number {
  return commitListRows(Math.min(count, MAX_LISTED_COMMITS), Math.max(0, count - MAX_LISTED_COMMITS));
}

/** Stands in for an ahead or behind commit list until git returns it. */
export function CommitListSkeleton({ count }: { count: number }) {
  return <SkeletonRows rows={expectedCommitListRows(count)} label="Loading commits" testId="commit-list-skeleton" />;
}
