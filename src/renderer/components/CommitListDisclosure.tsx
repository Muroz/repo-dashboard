// The commits ahead of or behind a card's upstream, listed inline in the card
// through `Disclosure` (ADR-0019 clause 6). The list asks main for the commits
// only when it opens: that ranged `git log` never runs during a scan
// (ADR-0010 clause 3).

import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useEffect, useState } from 'react';
import { MAX_LISTED_COMMITS, type CommitSide, type CommitSummary, type CommitsApi } from '../../shared/types';
import { Disclosure } from './Disclosure';
import { formatRelative } from './repoCard/format';
import { rowStyles } from './rowLayout';
import { CommitListSkeleton, expectedCommitListRows } from './skeletons/CommitListSkeleton';
import { ErrorRows } from './skeletons/ErrorRows';
import { termLookStyle } from './termLook';

const mono = termLookStyle('mono');
const muted = termLookStyle('muted');

const styles = stylex.create({
  // Reads as a link in the row text around it.
  trigger: {
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'none',
    color: {
      default: 'var(--color-link)',
      ':hover': 'var(--color-link-hover)',
    },
    fontFamily: 'inherit',
    fontSize: 'inherit',
    padding: 0,
    textDecorationLine: 'underline',
    textDecorationStyle: 'dotted',
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    fontSize: 'var(--font-size-md)',
    gap: 0,
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  note: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
});

const CommitsContext = createContext<CommitsApi | null>(null);

/** Gives every `CommitListDisclosure` below it the bridge call to use. `App` passes the preload API. */
export const CommitsProvider = CommitsContext.Provider;

type ListState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'loaded'; commits: CommitSummary[] }
  | { status: 'error'; message: string };

const UNKNOWN_PATH_MESSAGE = 'This folder is not in the current scan. Refresh and try again.';
const FAILED_MESSAGE = 'Could not list the commits.';

export interface CommitListDisclosureProps {
  /** The repo path exactly as the scan sent it. Main accepts no other. */
  path: string;
  side: CommitSide;
  /** The count from the scan. */
  count: number;
  /** The upstream branch, for example `origin/main`. */
  upstreamName: string;
  /** The clock for relative dates. Tests pass a fixed one. */
  now?: Date | undefined;
  /** Places the region in its row, such as `rowStyles.below`. */
  regionStyle?: stylex.StyleXStyles | undefined;
}

export function CommitListDisclosure({ path, side, count, upstreamName, now, regionStyle }: CommitListDisclosureProps) {
  const api = useContext(CommitsContext);
  const [open, setOpen] = useState(false);
  // Idle until the first open, so a closed card holds no loading status.
  const [list, setList] = useState<ListState>({ status: 'idle' });

  const onToggle = (next: boolean) => {
    setOpen(next);
    // Set here, not in the effect, so the region opens on the skeleton
    // rather than on an empty first frame.
    if (next) setList({ status: 'loading' });
  };

  useEffect(() => {
    if (!open) return;
    // A late reply after a close, or after a newer open, must not show.
    let current = true;
    if (api === null) {
      setList({ status: 'error', message: FAILED_MESSAGE });
      return;
    }
    api.getCommitsBetween({ path, side }).then(
      (result) => {
        if (!current) return;
        if (result.ok) setList({ status: 'loaded', commits: result.commits });
        else if (result.code === 'UNKNOWN_PATH') setList({ status: 'error', message: UNKNOWN_PATH_MESSAGE });
        else setList({ status: 'error', message: result.message ?? FAILED_MESSAGE });
      },
      () => {
        if (current) setList({ status: 'error', message: FAILED_MESSAGE });
      },
    );
    return () => {
      current = false;
    };
  }, [open, api, path, side]);

  const title = side === 'ahead' ? `Commits ahead of ${upstreamName}` : `Commits behind ${upstreamName}`;
  // `count` is from the last scan and may be stale, so trust it only when git
  // filled the whole list and the scan saw more.
  const listed = list.status === 'loaded' ? list.commits.length : 0;
  const more = listed === MAX_LISTED_COMMITS && count > listed ? count - listed : 0;

  return (
    <Disclosure
      open={open}
      onToggle={onToggle}
      label={side === 'ahead' ? 'Commits ahead' : 'Commits behind'}
      ariaLabel={title}
      title={`List the ${count} commits ${side === 'ahead' ? 'ahead of' : 'behind'} ${upstreamName}`}
      triggerTestId={`${side}-commits-button`}
      regionTestId={`${side}-commits`}
      triggerStyle={styles.trigger}
      regionStyle={regionStyle}
    >
      {list.status === 'loading' && <CommitListSkeleton count={count} />}
      {list.status === 'error' && <ErrorRows rows={expectedCommitListRows(count)} message={list.message} alert />}
      {list.status === 'loaded' && (
        <CommitList label={title} commits={list.commits} more={more} now={now ?? new Date()} />
      )}
    </Disclosure>
  );
}

export interface CommitListProps {
  /** The list's accessible name. */
  label: string;
  commits: readonly CommitSummary[];
  /** Commits past the listed ones, for the "and N more" row; 0 for none. */
  more: number;
  now: Date;
}

/**
 * A loaded commit list in `commitListRows` fixed rows, the count
 * `CommitListSkeleton` reserves for it.
 */
export function CommitList({ label, commits, more, now }: CommitListProps) {
  return (
    <div data-testid="commit-list" {...stylex.props(rowStyles.stack)}>
      {commits.length === 0 ? (
        <p {...stylex.props(rowStyles.row, styles.note)}>No commits.</p>
      ) : (
        <ol aria-label={label} {...stylex.props(styles.list)}>
          {commits.map((commit, index) => (
            <li key={`${index}:${commit.shortHash}`} data-testid="listed-commit" {...stylex.props(rowStyles.row)}>
              <span data-testid="listed-commit-hash" {...stylex.props(mono, rowStyles.fixed)}>
                {commit.shortHash}
              </span>
              <span data-testid="listed-commit-subject" title={commit.subject} {...stylex.props(rowStyles.truncate)}>
                {commit.subject}
              </span>
              <span data-testid="listed-commit-author" title={commit.author} {...stylex.props(muted, rowStyles.truncate)}>
                {commit.author}
              </span>
              <time
                data-testid="listed-commit-date"
                dateTime={commit.date}
                title={commit.date}
                {...stylex.props(muted, rowStyles.fixed)}
              >
                {formatRelative(commit.date, now)}
              </time>
            </li>
          ))}
        </ol>
      )}
      {more > 0 && (
        <p data-testid="more-commits" {...stylex.props(rowStyles.row, styles.note)}>
          and {more} more
        </p>
      )}
    </div>
  );
}
