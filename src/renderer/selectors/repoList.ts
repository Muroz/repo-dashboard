// Pure functions that turn the scanned entries into the list the user sees:
// search, the "Has changes" filter, the type filter, the sort order and the
// group sections.
//
// This is the only renderer file that reads `ALL_PROJECT_TYPES` (ADR-0041
// clause 5, enforced by `pnpm run lint:renderer`). Other renderer code takes
// every list of project types from the functions below.

import {
  ALL_PROJECT_TYPES,
  type GroupList,
  type ProjectType,
  type RepoEntry,
  type RepoGroup,
  type SortOrder,
  UNGROUPED_FOLD_KEY,
} from '../../shared/types';

/** One toggle the type filter shows. `present` is false for a saved type that no scanned repo has. */
export interface AvailableType {
  type: ProjectType;
  present: boolean;
}

/**
 * The types the type filter shows, in `ALL_PROJECT_TYPES` order: every type a
 * repo of the last finished scan has, plus every saved type. A saved type no
 * repo has stays, with `present: false`, until the user clears it (ADR-0041
 * clauses 6 and 7).
 */
export function selectAvailableTypes(
  lastFinishedScanRepos: readonly RepoEntry[],
  savedTypes: readonly ProjectType[],
): AvailableType[] {
  const found = new Set<ProjectType>();
  for (const entry of lastFinishedScanRepos) {
    for (const type of entry.details?.projectTypes ?? []) found.add(type);
  }
  return ALL_PROJECT_TYPES.filter((type) => found.has(type) || savedTypes.includes(type)).map((type) => ({
    type,
    present: found.has(type),
  }));
}

/** Every project type, in order. Only for sizing the filter row; never render toggles from it. */
export function selectSizingTypes(): readonly ProjectType[] {
  return ALL_PROJECT_TYPES;
}

/** Every project type, in order, for the Legend's swatches. */
export function selectLegendTypes(): readonly ProjectType[] {
  return ALL_PROJECT_TYPES;
}

/** `types` in `ALL_PROJECT_TYPES` order, so a saved selection does not depend on click order. */
export function inTypeOrder(types: readonly ProjectType[]): ProjectType[] {
  return ALL_PROJECT_TYPES.filter((type) => types.includes(type));
}

export function isProjectType(value: unknown): value is ProjectType {
  return typeof value === 'string' && (ALL_PROJECT_TYPES as readonly string[]).includes(value);
}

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

/** The section id, and folded-section key, of the repos in no group. */
export const UNGROUPED_ID = UNGROUPED_FOLD_KEY;

/**
 * The groups the list and the cards show, in the stored order, which is the
 * section order (ADR-0065 clause 1). A hand-edited
 * settings file could give a group the id `ungrouped`; it is left out, so its
 * repos stay Ungrouped and the two never share an id.
 */
export function selectShownGroups(groups: readonly RepoGroup[]): RepoGroup[] {
  return groups.filter((group) => group.id !== UNGROUPED_ID);
}

/**
 * Each grouped repo's group id, by realpath. A repo whose group is not shown
 * has no entry, so it is Ungrouped (ADR-0040 clause 7). Realpaths are only
 * compared (ADR-0040 clause 10).
 */
export function selectGroupIds(
  groups: readonly RepoGroup[],
  members: GroupList['members'],
): ReadonlyMap<string, string> {
  const shown = new Set(selectShownGroups(groups).map((group) => group.id));
  const groupIds = new Map<string, string>();
  for (const { realpath, groupId } of members) {
    if (shown.has(groupId) && !groupIds.has(realpath)) groupIds.set(realpath, groupId);
  }
  return groupIds;
}

/**
 * One block of the list. `header` is false only for the single section shown
 * when there are no groups. `name` of a group section is text the user wrote:
 * render it only as text (ADR-0040 clause 10).
 */
export interface RepoSection {
  id: string;
  name: string;
  header: boolean;
  entries: RepoEntry[];
  /** True for a stored group. Ungrouped is not one, so its header has no menu (ADR-0065 clause 2). */
  hasMenu: boolean;
  /** False for the first group and for Ungrouped. */
  canMoveUp: boolean;
  /** False for the last group and for Ungrouped. */
  canMoveDown: boolean;
  /** True when `foldedSections` holds the section's id. Always false for the header-less section. */
  folded: boolean;
}

/**
 * Applies search, filters and sort first, then splits the result into one
 * section per group, in `groups` order, and an Ungrouped section last. Each
 * section keeps the sorted order (ADR-0040 clause 8). Only groups make
 * sections, never tags (ADR-0040 clause 9). A member whose group is not in
 * `groups` leaves its repo Ungrouped (ADR-0040 clause 7).
 *
 * `foldedSections` holds group ids and `UNGROUPED_FOLD_KEY`. A key that names
 * no shown group folds nothing (ADR-0065 clause 9).
 */
export function selectSections(
  repos: readonly RepoEntry[],
  view: ListView,
  groups: readonly RepoGroup[],
  members: GroupList['members'],
  commitTimes: ReadonlyMap<string, number> = new Map(),
  foldedSections: readonly string[] = [],
): RepoSection[] {
  const { visible } = selectVisibleEntries(repos, view, commitTimes);
  const shownGroups = selectShownGroups(groups);
  const noMenu = { hasMenu: false, canMoveUp: false, canMoveDown: false };
  if (shownGroups.length === 0) {
    return [{ id: UNGROUPED_ID, name: 'Ungrouped', header: false, entries: visible, ...noMenu, folded: false }];
  }

  const folded = new Set(foldedSections);
  const sections = new Map<string, RepoSection>(
    shownGroups.map((group, index) => [
      group.id,
      {
        id: group.id,
        name: group.name,
        header: true,
        entries: [],
        hasMenu: true,
        canMoveUp: index > 0,
        canMoveDown: index < shownGroups.length - 1,
        folded: folded.has(group.id),
      },
    ]),
  );
  const groupIds = selectGroupIds(groups, members);
  const ungrouped: RepoSection = {
    id: UNGROUPED_ID,
    name: 'Ungrouped',
    header: true,
    entries: [],
    ...noMenu,
    folded: folded.has(UNGROUPED_FOLD_KEY),
  };
  for (const entry of visible) {
    const groupId = groupIds.get(entry.id);
    (groupId === undefined ? ungrouped : sections.get(groupId)!).entries.push(entry);
  }
  return [...sections.values(), ungrouped];
}
