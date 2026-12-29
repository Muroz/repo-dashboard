// The option values of the card's Group select. Radix rejects an empty option
// value, so each group's value is its id behind `GROUP_OPTION_PREFIX`. That
// keeps the value non-empty for a group whose id is empty, which a hand-edited
// settings file can hold. The two fixed values below don't start with the
// prefix, so no group's value can equal them, whatever its id. Only the
// dropdown sees them: a move to Ungrouped sends `null` (ADR-0045 clause 8).

import type { RepoGroup } from '../../../shared/types';

export const UNGROUPED_OPTION = ':ungrouped';

/** The "New group…" item, which opens the Move to group dialog and moves nothing itself. */
export const NEW_GROUP_OPTION = ':new-group';

const GROUP_OPTION_PREFIX = 'group:';

export const groupOption = (groupId: string) => `${GROUP_OPTION_PREFIX}${groupId}`;

/** Ungrouped, every group in the order given, then "New group…". */
export function groupOptions(groups: readonly RepoGroup[]): { value: string; label: string }[] {
  return [
    { value: UNGROUPED_OPTION, label: 'Ungrouped' },
    ...groups.map((group) => ({ value: groupOption(group.id), label: group.name })),
    { value: NEW_GROUP_OPTION, label: 'New group…' },
  ];
}

/** The group id a group option names, or `null` for Ungrouped. Call it only with a group or Ungrouped value. */
export const groupIdOf = (value: string) => (value === UNGROUPED_OPTION ? null : value.slice(GROUP_OPTION_PREFIX.length));
