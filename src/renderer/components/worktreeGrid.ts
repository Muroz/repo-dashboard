// The one CSS grid a card's worktree rows share (ADR-0020 clause 6). Each row
// is a subgrid across all five columns, so a column starts at the same `left`
// in every row however long the paths are. `WorktreeRow` and
// `WorktreeRowSkeleton` both place their cells with these styles, so a
// skeleton row is exactly as tall and as wide as the row that replaces it
// (ADR-0019 clause 1).

import * as stylex from '@stylexjs/stylex';

export const worktreeGrid = stylex.create({
  grid: {
    columnGap: 'var(--space-group)',
    display: 'grid',
    fontSize: 'var(--font-size-md)',
    // Path and branch share the room left after the other three, so a long
    // name truncates instead of pushing a column out (ADR-0019 clause 2).
    gridTemplateColumns: '[path] minmax(0, 2fr) [branch] minmax(0, 1fr) [changes] auto [upstream] auto [actions] auto',
    listStyle: 'none',
    margin: 0,
    minWidth: 0,
    padding: 0,
    rowGap: 0,
  },
  /** One worktree: its cells on the first line, its `Disclosure` region on the second. */
  row: {
    alignItems: 'center',
    display: 'grid',
    gridColumnEnd: '-1',
    gridColumnStart: '1',
    gridTemplateColumns: 'subgrid',
    gridTemplateRows: 'var(--row-height-md) auto',
    minWidth: 0,
    rowGap: 0,
    whiteSpace: 'nowrap',
  },
  cell: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-item)',
    gridRowStart: '1',
    minWidth: 0,
  },
  path: {
    gridColumnEnd: 'branch',
    gridColumnStart: 'path',
  },
  branch: {
    gridColumnEnd: 'changes',
    gridColumnStart: 'branch',
  },
  changes: {
    gridColumnEnd: 'upstream',
    gridColumnStart: 'changes',
  },
  upstream: {
    gridColumnEnd: 'actions',
    gridColumnStart: 'upstream',
  },
  /** The Prunable or Missing label, or a failed summary, in place of changes and upstream. */
  changesAndUpstream: {
    gridColumnEnd: 'actions',
    gridColumnStart: 'changes',
  },
  actions: {
    gridColumnEnd: '-1',
    gridColumnStart: 'actions',
  },
  /** The expanded details, full width below the row's cells. */
  details: {
    gridColumnEnd: '-1',
    gridColumnStart: '1',
    gridRowStart: '2',
  },
});
