// The "Current worktrees" section of a repo card. Each row that git can still
// read expands to the card's branch, file counts, upstream pill and last
// commit, read for that worktree only when the row first opens.

import * as stylex from '@stylexjs/stylex';
import { createContext, useContext, useEffect, useId, useState, useSyncExternalStore } from 'react';
import type { WorktreeDetails, WorktreeInfo } from '../../shared/types';
import { upstreamPillStyle } from '../repo/upstreamColors';
import { upstreamLabel, upstreamState } from '../repo/upstreamState';
import { createWorktreeRowsStore, type WorktreeRowsStore } from '../store/worktreeRowsStore';
import { OpenActions } from './OpenActions';
import { abbreviateHome } from './repoCard/format';
import { HeadAndChanges, LastCommitLine } from './repoCard/StatusParts';
import { TermLabel } from './TermLabel';
import { termLookStyle } from './termLook';

const mono = termLookStyle('mono');

const styles = stylex.create({
  heading: {
    fontSize: 13,
    fontWeight: 600,
    marginBlock: 4,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  row: {
    alignItems: 'baseline',
    display: 'flex',
    flexWrap: 'wrap',
    fontSize: 13,
    gap: 8,
  },
  toggle: {
    backgroundColor: 'transparent',
    borderStyle: 'none',
    color: 'inherit',
    cursor: 'pointer',
    font: 'inherit',
    padding: 0,
    '::before': {
      content: '"▸ "',
    },
  },
  toggleOpen: {
    '::before': {
      content: '"▾ "',
    },
  },
  details: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    paddingBlock: 4,
    paddingInlineStart: 16,
  },
  pill: {
    alignSelf: 'flex-start',
    borderRadius: 4,
    fontSize: 11,
    paddingBlock: 1,
    paddingInline: 6,
  },
  error: {
    color: '#b00020',
    fontSize: 13,
  },
});

const WorktreeRowsContext = createContext<WorktreeRowsStore | null>(null);

/**
 * Gives every worktree row below it the store that keeps open rows and their
 * details across a Refresh. `App` builds it from the preload API.
 */
export const WorktreeRowsProvider = WorktreeRowsContext.Provider;

export interface WorktreeListProps {
  /** The repo entry's `id`, its realpath. Main looks the worktree up under it. */
  repoId: string;
  worktrees: readonly WorktreeInfo[];
  /** Shows paths under it as `~`; `null` shows them in full. */
  homeDir: string | null;
  now: Date;
}

export function WorktreeList({ repoId, worktrees, homeDir, now }: WorktreeListProps) {
  const given = useContext(WorktreeRowsContext);
  // Without a provider the rows still open, and show an error when read.
  const [fallback] = useState(() => (given === null ? createWorktreeRowsStore(null) : null));
  const store = given ?? fallback!;
  const headingId = useId();

  useEffect(() => {
    store.sync(repoId, worktrees);
  }, [store, repoId, worktrees]);

  return (
    <section aria-labelledby={headingId} data-testid="worktrees">
      <h3 id={headingId} {...stylex.props(styles.heading)}>
        Current worktrees ({worktrees.length})
      </h3>
      <ul {...stylex.props(styles.list)}>
        {worktrees.map((worktree) => (
          <WorktreeRow
            key={worktree.path}
            repoId={repoId}
            worktree={worktree}
            shownPath={homeDir === null ? worktree.path : abbreviateHome(worktree.path, homeDir)}
            store={store}
            now={now}
          />
        ))}
      </ul>
    </section>
  );
}

interface WorktreeRowProps {
  repoId: string;
  worktree: WorktreeInfo;
  shownPath: string;
  store: WorktreeRowsStore;
  now: Date;
}

function WorktreeRow({ repoId, worktree, shownPath, store, now }: WorktreeRowProps) {
  const row = useSyncExternalStore(store.subscribe, () => store.get(repoId, worktree.path));
  const detailsId = useId();
  // git can't read a prunable or missing worktree, so it has nothing to expand.
  const expandable = !worktree.prunable && !worktree.missing;
  const open = expandable && row.open;

  return (
    <li data-testid="worktree">
      <div {...stylex.props(styles.row)}>
        <span data-testid="worktree-info" {...stylex.props(styles.row)}>
          {expandable ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={open ? detailsId : undefined}
              aria-label={`Details for worktree ${shownPath}`}
              data-testid="worktree-toggle"
              onClick={() => store.toggle(repoId, worktree.path)}
              {...stylex.props(styles.toggle, mono, open && styles.toggleOpen)}
            >
              <span data-testid="worktree-path">{shownPath}</span>
            </button>
          ) : (
            <span data-testid="worktree-path" {...stylex.props(mono)}>
              {shownPath}
            </span>
          )}
          {worktree.branch === null ? (
            <TermLabel term="detached">Detached</TermLabel>
          ) : (
            <TermLabel term="branch" testId="worktree-branch">
              {worktree.branch}
            </TermLabel>
          )}
          {worktree.prunable && <TermLabel term="prunable">prunable</TermLabel>}
          {worktree.missing && <TermLabel term="missing">missing</TermLabel>}
        </span>
        <OpenActions path={worktree.path} label={`worktree ${shownPath}`} />
      </div>
      {open && (
        <div id={detailsId} data-testid="worktree-details" {...stylex.props(styles.details)}>
          {row.details?.status === 'loaded' ? (
            <LoadedDetails details={row.details.details} now={now} />
          ) : row.details?.status === 'error' ? (
            <span role="alert" {...stylex.props(styles.error)}>
              {row.details.message}
            </span>
          ) : (
            <span role="status">Loading worktree details…</span>
          )}
        </div>
      )}
    </li>
  );
}

function LoadedDetails({ details, now }: { details: WorktreeDetails; now: Date }) {
  const state = upstreamState(details);
  return (
    <>
      <HeadAndChanges head={details.head} changes={details.changes} />
      <span
        data-testid="upstream-pill"
        data-upstream-state={state}
        {...stylex.props(styles.pill, upstreamPillStyle(state))}
      >
        {upstreamLabel(state, details)}
      </span>
      <LastCommitLine lastCommit={details.lastCommit} now={now} />
    </>
  );
}
