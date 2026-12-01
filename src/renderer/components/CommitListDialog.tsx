// A count in a card's upstream pill, as a button that opens the list of the
// commits behind it. The dialog asks main for the commits only when it opens:
// that ranged `git log` never runs during a scan (ADR-0010 clause 3).

import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { MAX_LISTED_COMMITS, type CommitSide, type CommitSummary, type CommitsApi } from '../../shared/types';
import { formatRelative } from './repoCard/format';
import { rowStyles } from './rowLayout';
import { CommitListSkeleton, expectedCommitListRows } from './skeletons/CommitListSkeleton';
import { ErrorRows } from './skeletons/ErrorRows';
import { termLookStyle } from './termLook';

const mono = termLookStyle('mono');
const muted = termLookStyle('muted');

const styles = stylex.create({
  // Looks like the pill text around it, so the pill keeps its colours.
  count: {
    backgroundColor: 'transparent',
    borderStyle: 'none',
    color: 'inherit',
    cursor: 'pointer',
    font: 'inherit',
    padding: 0,
    textDecorationLine: 'underline',
    textDecorationStyle: 'dotted',
  },
  overlay: {
    backgroundColor: 'rgba(0, 0, 0, 0.3)',
    inset: 0,
    position: 'fixed',
  },
  dialog: {
    backgroundColor: 'white',
    borderRadius: 8,
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.2)',
    display: 'flex',
    flexDirection: 'column',
    fontFamily: 'system-ui, sans-serif',
    gap: 12,
    left: '50%',
    maxHeight: '80vh',
    maxWidth: 720,
    padding: 20,
    position: 'fixed',
    top: '50%',
    transform: 'translate(-50%, -50%)',
    width: '90vw',
  },
  title: {
    fontSize: 16,
    margin: 0,
  },
  // The list scrolls inside the dialog; its own height is its rows (ADR-0019 clause 1).
  scroller: {
    minHeight: 0,
    overflowY: 'auto',
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    fontSize: 13,
    gap: 0,
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  note: {
    fontSize: 13,
    margin: 0,
  },
  actions: {
    display: 'flex',
    justifyContent: 'flex-end',
  },
  close: {
    font: 'inherit',
    paddingBlock: 6,
    paddingInline: 12,
  },
});

const CommitsContext = createContext<CommitsApi | null>(null);

/** Gives every `CommitCountButton` below it the bridge call to use. `App` passes the preload API. */
export const CommitsProvider = CommitsContext.Provider;

type ListState =
  | { status: 'loading' }
  | { status: 'loaded'; commits: CommitSummary[] }
  | { status: 'error'; message: string };

const UNKNOWN_PATH_MESSAGE = 'This folder is not in the current scan. Refresh and try again.';
const FAILED_MESSAGE = 'Could not list the commits.';

export interface CommitCountButtonProps {
  /** The repo path exactly as the scan sent it. Main accepts no other. */
  path: string;
  side: CommitSide;
  /** The count the pill shows, from the scan. */
  count: number;
  /** The upstream branch, for example `origin/main`. */
  upstreamName: string;
  /** The button text. */
  children: ReactNode;
  /** The clock for relative dates. Tests pass a fixed one. */
  now?: Date;
}

export function CommitCountButton({ path, side, count, upstreamName, children, now }: CommitCountButtonProps) {
  const api = useContext(CommitsContext);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<ListState>({ status: 'loading' });

  useEffect(() => {
    if (!open) return;
    // A late reply after a close, or after a newer open, must not show.
    let current = true;
    setList({ status: 'loading' });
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
  const clock = now ?? new Date();

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button
          type="button"
          data-testid={`${side}-commits-button`}
          aria-label={`List the ${count} commits ${side === 'ahead' ? 'ahead of' : 'behind'} ${upstreamName}`}
          {...stylex.props(styles.count)}
        >
          {children}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay {...stylex.props(styles.overlay)} />
        <Dialog.Content aria-modal="true" aria-describedby={undefined} {...stylex.props(styles.dialog)}>
          <Dialog.Title {...stylex.props(styles.title)}>{title}</Dialog.Title>
          <div {...stylex.props(styles.scroller)}>
            {list.status === 'loading' && <CommitListSkeleton count={count} />}
            {list.status === 'error' && (
              <ErrorRows rows={expectedCommitListRows(count)} message={list.message} alert />
            )}
            {list.status === 'loaded' && <CommitList label={title} commits={list.commits} more={more} now={clock} />}
          </div>
          <div {...stylex.props(styles.actions)}>
            <Dialog.Close asChild>
              <button type="button" {...stylex.props(styles.close)}>
                Close
              </button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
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
