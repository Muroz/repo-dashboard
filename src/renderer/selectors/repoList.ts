// Pure functions that turn the scanned entries into the list the user sees:
// search, the "Has changes" filter, the type filter and the sort order.

import type { ProjectType, RepoEntry, SortOrder } from '../../shared/types';

export interface ListView {
  query: string;
  dirtyOnly: boolean;
  /** `[]` shows every type. */
  typeFilter: readonly ProjectType[];
  sort: SortOrder;
}

/**
 * True when the type filter is off, or the repo has at least one selected
 * type. With the filter on, a repo with no details yet has no known type, so
 * it does not match.
 */
export function matchesTypes(entry: RepoEntry, typeFilter: readonly ProjectType[]): boolean {
  if (typeFilter.length === 0) return true;
  const types = entry.details?.projectTypes ?? [];
  return types.some((type) => typeFilter.includes(type));
}

/** Case-insensitive substring match on the name or either form of the path. */
export function matchesSearch(entry: RepoEntry, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === '') return true;
  return [entry.name, entry.path, entry.displayPath].some((field) => field.toLowerCase().includes(needle));
}

/** True when the repo has staged, modified or untracked files. An entry without details is not dirty. */
export function isDirty(entry: RepoEntry): boolean {
  const changes = entry.details?.changes;
  if (changes === undefined) return false;
  return changes.staged + changes.modified + changes.untracked > 0;
}

/** Milliseconds since the epoch, or `null` when there is no usable commit date. */
export function lastCommitTime(entry: RepoEntry): number | null {
  const date = entry.details?.lastCommit?.date;
  if (date === undefined) return null;
  const time = Date.parse(date);
  return Number.isNaN(time) ? null : time;
}

/**
 * Name order reads nothing git returns, so details arriving never move an
 * entry (R-22).
 */
export function compareByName(a: RepoEntry, b: RepoEntry): number {
  // Two repos can share a folder name, so the path keeps the order stable.
  return a.name.localeCompare(b.name) || a.path.localeCompare(b.path);
}

/**
 * Newest first by the times in `commitTimes`, which the scan store takes when
 * a scan ends. An entry missing from it, such as a repo with no commits or
 * failed git calls, goes last. Ties go by name.
 */
export function compareByLastCommit(
  a: RepoEntry,
  b: RepoEntry,
  commitTimes: ReadonlyMap<string, number>,
): number {
  const timeA = commitTimes.get(a.id);
  const timeB = commitTimes.get(b.id);
  if (timeA !== timeB) {
    if (timeA === undefined) return 1;
    if (timeB === undefined) return -1;
    return timeB - timeA;
  }
  return compareByName(a, b);
}

export function selectVisibleEntries(
  entries: readonly RepoEntry[],
  view: ListView,
  commitTimes: ReadonlyMap<string, number>,
): { visible: RepoEntry[]; total: number } {
  const visible = entries
    .filter(
      (entry) =>
        matchesSearch(entry, view.query) &&
        (!view.dirtyOnly || isDirty(entry)) &&
        matchesTypes(entry, view.typeFilter),
    )
    .sort((a, b) => (view.sort === 'lastCommit' ? compareByLastCommit(a, b, commitTimes) : compareByName(a, b)));
  return { visible, total: entries.length };
}
