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
function lastCommitTime(entry: RepoEntry): number | null {
  const date = entry.details?.lastCommit?.date;
  if (date === undefined) return null;
  const time = Date.parse(date);
  return Number.isNaN(time) ? null : time;
}

export function compareByName(a: RepoEntry, b: RepoEntry): number {
  // Two repos can share a folder name, so the path keeps the order stable.
  return a.name.localeCompare(b.name) || a.path.localeCompare(b.path);
}

/**
 * Newest first. Returns 0 when either entry has no commit date;
 * `selectVisibleEntries` moves undated entries last before calling this.
 */
export function compareByLastCommit(a: RepoEntry, b: RepoEntry): number {
  const timeA = lastCommitTime(a);
  const timeB = lastCommitTime(b);
  if (timeA === null || timeB === null) return 0;
  return timeB - timeA;
}

export function selectVisibleEntries(
  entries: readonly RepoEntry[],
  view: ListView,
): { visible: RepoEntry[]; total: number } {
  const compare = view.sort === 'lastCommit' ? compareByLastCommit : compareByName;
  const visible = entries
    .filter(
      (entry) =>
        matchesSearch(entry, view.query) &&
        (!view.dirtyOnly || isDirty(entry)) &&
        matchesTypes(entry, view.typeFilter),
    )
    .sort((a, b) => {
      // In both orders, repos with no commits, failed git calls and details
      // still loading go last.
      const undatedA = lastCommitTime(a) === null;
      const undatedB = lastCommitTime(b) === null;
      if (undatedA !== undatedB) return undatedA ? 1 : -1;
      return compare(a, b) || compareByName(a, b);
    });
  return { visible, total: entries.length };
}
