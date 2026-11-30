// A count in a card's upstream pill, as a button that opens the list of the
// commits behind it. The dialog asks main for the commits only when it opens:
// that ranged `git log` never runs during a scan (ADR-0010 clause 3).

import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { MAX_LISTED_COMMITS, type CommitSide, type CommitSummary, type CommitsApi } from '../../shared/types';
import { formatRelative } from './repoCard/format';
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
  list: {
    display: 'flex',
    flexDirection: 'column',
    fontSize: 13,
    gap: 6,
    listStyle: 'none',
    margin: 0,
    overflowY: 'auto',
    padding: 0,
  },
  commit: {
    alignItems: 'baseline',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 8,
  },
  note: {
    fontSize: 13,
    margin: 0,
  },
  error: {
    color: '#b00020',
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
          {list.status === 'loading' && (
            <p role="status" {...stylex.props(styles.note)}>
              Loading commits…
            </p>
          )}
          {list.status === 'error' && (
            <p role="alert" {...stylex.props(styles.error)}>
              {list.message}
            </p>
          )}
          {list.status === 'loaded' && (
            <>
              {list.commits.length === 0 ? (
                <p {...stylex.props(styles.note)}>No commits.</p>
              ) : (
                <ol aria-label={title} {...stylex.props(styles.list)}>
                  {list.commits.map((commit, index) => (
                    <li key={`${index}:${commit.shortHash}`}data-testid="listed-commit" {...stylex.props(styles.commit)}>
                      <span data-testid="listed-commit-hash" {...stylex.props(mono)}>
                        {commit.shortHash}
                      </span>
                      <span data-testid="listed-commit-subject">{commit.subject}</span>
                      <span data-testid="listed-commit-author" {...stylex.props(muted)}>
                        {commit.author}
                      </span>
                      <time
                        data-testid="listed-commit-date"
                        dateTime={commit.date}
                        title={commit.date}
                        {...stylex.props(muted)}
                      >
                        {formatRelative(commit.date, clock)}
                      </time>
                    </li>
                  ))}
                </ol>
              )}
              {more > 0 && (
                <p data-testid="more-commits" {...stylex.props(styles.note)}>
                  and {more} more
                </p>
              )}
            </>
          )}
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
