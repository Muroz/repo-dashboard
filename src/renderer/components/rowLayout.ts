// Fixed-height rows that loaded regions and their skeletons share, so a
// skeleton reserves exactly the space its content takes (ADR-0019 clauses 1
// and 2). Each region's row count lives here, where both sides import it.

import * as stylex from '@stylexjs/stylex';

/** `RepoDetails`: branch and counts, upstream, last commit. */
export const REPO_DETAILS_ROWS = 3;

/** A card's git details: `RepoDetails`, then remote and the worktrees heading. */
export const GIT_DETAILS_ROWS = REPO_DETAILS_ROWS + 2;

/** An expanded worktree row shows `RepoDetails`, nothing more. */
export const WORKTREE_DETAILS_ROWS = REPO_DETAILS_ROWS;

/** The note bar under each card: the note buttons and the preview. */
export const NOTE_BAR_ROWS = 1;

/**
 * Rows a commit list takes: one per listed commit, or one for "No commits.",
 * and one more for the "and N more" line.
 */
export function commitListRows(listed: number, more: number): number {
  return Math.max(1, listed) + (more > 0 ? 1 : 0);
}

export const rowStyles = stylex.create({
  /**
   * One line of content at `--row-height-sm`. Content never sets its height:
   * long text truncates instead of wrapping.
   */
  row: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
    flexWrap: 'nowrap',
    gap: 'var(--space-item)',
    height: 'var(--row-height-sm)',
    minWidth: 0,
    whiteSpace: 'nowrap',
  },
  /** The card header, one step taller for the name and actions. */
  rowMd: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
    flexWrap: 'nowrap',
    gap: 'var(--space-item)',
    height: 'var(--row-height-md)',
    minWidth: 0,
    whiteSpace: 'nowrap',
  },
  /** A stack of rows with no space between them, so its height is rows times the row height. */
  stack: {
    display: 'flex',
    flexDirection: 'column',
    gap: 0,
    minWidth: 0,
  },
  /** One line, cut with an ellipsis. Put the full text in `title`. */
  truncate: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  /** A flex item that may shrink below its content, so a truncated child inside it can cut. */
  shrink: {
    display: 'flex',
    alignItems: 'center',
    gap: 'var(--space-item)',
    minWidth: 0,
  },
  fixed: {
    flexShrink: 0,
  },
  /**
   * A one-line row whose `Disclosure` regions open below it. The regions take
   * `below`, so they wrap onto lines of their own after every other item,
   * and the row grows only by their height (ADR-0019 clauses 5 and 6). Give
   * shrinking items `fit`, so a long text truncates instead of wrapping.
   */
  disclosureRow: {
    alignContent: 'flex-start',
    alignItems: 'center',
    columnGap: 'var(--space-item)',
    display: 'flex',
    flexShrink: 0,
    flexWrap: 'wrap',
    minHeight: 'var(--row-height-sm)',
    minWidth: 0,
    rowGap: 0,
    whiteSpace: 'nowrap',
  },
  /**
   * An item of `disclosureRow` that grows up to its content and shrinks to
   * nothing. Its basis of 0 means its text can never push the row to wrap.
   */
  fit: {
    flexBasis: 0,
    flexGrow: 1,
    flexShrink: 1,
    maxWidth: 'max-content',
    minWidth: 0,
  },
  /** Like `fit`, but takes all the space left on the line. */
  fill: {
    flexBasis: 0,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  /** Holds a `disclosureRow` line at exactly one row, whatever else it holds. */
  lineHeight: {
    height: 'var(--row-height-sm)',
  },
  /** A `Disclosure` region in a `disclosureRow`: a full-width line after the row's items. */
  below: {
    flexBasis: '100%',
    order: 1,
    whiteSpace: 'normal',
  },
});

const frameStyles = stylex.create({
  frame: (height: string) => ({
    flexShrink: 0,
    height,
    overflow: 'hidden',
  }),
});

/** A box exactly `rows` small rows tall. Skeletons and error results use it. */
export function rowsFrame(rows: number) {
  return frameStyles.frame(`calc(var(--row-height-sm) * ${rows})`);
}
