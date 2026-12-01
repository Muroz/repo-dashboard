// Stands in for a collapsed worktree row until its `worktreeSummary` arrives.
// It takes the row's grid styles, so it has the row's height and columns
// (ADR-0019 clause 1).

import * as stylex from '@stylexjs/stylex';
import { worktreeGrid } from '../worktreeGrid';

const pulse = stylex.keyframes({
  '0%': { opacity: 0.4 },
  '50%': { opacity: 1 },
  '100%': { opacity: 0.4 },
});

const styles = stylex.create({
  bar: {
    animationDuration: 'calc(var(--motion-duration-slow) * 4)',
    animationIterationCount: 'infinite',
    animationName: pulse,
    backgroundColor: 'var(--color-border)',
    borderRadius: 'var(--radius-sm)',
    height: 'var(--space-5)',
    width: '100%',
  },
});

const CELLS = [
  worktreeGrid.path,
  worktreeGrid.branch,
  worktreeGrid.changes,
  worktreeGrid.upstream,
  worktreeGrid.actions,
] as const;

/** A `<li>` for the worktree grid. */
export function WorktreeRowSkeleton() {
  return (
    <li
      role="status"
      aria-label="Loading worktree"
      data-testid="worktree-row-skeleton"
      {...stylex.props(worktreeGrid.row)}
    >
      {CELLS.map((cell, index) => (
        <span key={index} {...stylex.props(worktreeGrid.cell, cell)}>
          <span {...stylex.props(styles.bar)} />
        </span>
      ))}
    </li>
  );
}
