import { GIT_DETAILS_ROWS } from '../rowLayout';
import { SkeletonRows } from './SkeletonRows';

/** Stands in for a card's git details until the scan sends them. */
export function GitDetailsSkeleton() {
  return <SkeletonRows rows={GIT_DETAILS_ROWS} label="Loading details" testId="git-details-skeleton" />;
}
