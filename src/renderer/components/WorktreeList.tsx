// The "Current worktrees" section of a repo card. Its heading is one fixed row
// and a toggle; the rows show only after the user opens it, so a scan never
// grows a card on its own (ADR-0019 clause 5). Each row that git can still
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
import { rowStyles, WORKTREE_DETAILS_ROWS } from './rowLayout';
import { ErrorRows } from './skeletons/ErrorRows';
import { WorktreeRowSkeleton } from './skeletons/WorktreeRowSkeleton';
import { TermLabel } from './TermLabel';
import { termLookStyle } from './termLook';

const mono = termLookStyle('mono');

const styles = stylex.create({
  heading: {
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    margin: 0,
  },
  sectionToggle: {
    background: 'none',
    borderStyle: 'none',
    color: 'inherit',
    cursor: 'pointer',
    font: 'inherit',
    padding: 0,
    '::before': {
      content: '"▸ "',
    },
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 0,
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  row: {
    fontSize: 'var(--font-size-md)',
  },
  info: {
    flexGrow: 1,
  },
  toggle: {
    background: 'none',
    borderStyle: 'none',
    color: 'inherit',
    cursor: 'pointer',
    display: 'flex',
    font: 'inherit',
    minWidth: 0,
    padding: 0,
    '::before': {
      content: '"▸ "',
      flexShrink: 0,
      whiteSpace: 'pre',
    },
  },
  toggleOpen: {
    '::before': {
      content: '"▾ "',
    },
  },
  details: {
    paddingBlock: 'var(--space-2)',
    paddingInlineStart: 'var(--space-6)',
  },
  pill: {
    borderRadius: 'var(--radius-sm)',
    fontSize: 'var(--font-size-xs)',
    // 1px: no space token is that small, and T-035 owns any change in size.
    paddingBlock: 'calc(var(--space-1) / 2)',
    paddingInline: 'var(--space-3)',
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
  const listId = useId();
  const open = useSyncExternalStore(store.subscribe, () => store.isSectionOpen(repoId));

  useEffect(() => {
    store.sync(repoId, worktrees);
  }, [store, repoId, worktrees]);

  return (
    <section aria-labelledby={headingId} data-testid="worktrees">
      <h3 id={headingId} {...stylex.props(rowStyles.row, styles.heading)}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          data-testid="worktrees-toggle"
          onClick={() => store.toggleSection(repoId)}
          {...stylex.props(styles.sectionToggle, open && styles.toggleOpen)}
        >
          Current worktrees ({worktrees.length})
        </button>
      </h3>
      {open && (
        <ul id={listId} {...stylex.props(styles.list)}>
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
      )}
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
  const path = (
    <span data-testid="worktree-path" title={worktree.path} {...stylex.props(rowStyles.truncate)}>
      {shownPath}
    </span>
  );

  return (
    <li data-testid="worktree">
      <div {...stylex.props(rowStyles.row, styles.row)}>
        <span data-testid="worktree-info" {...stylex.props(rowStyles.shrink, styles.info)}>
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
              {path}
            </button>
          ) : (
            <span {...stylex.props(mono, rowStyles.shrink)}>{path}</span>
          )}
          {worktree.branch === null ? (
            <TermLabel term="detached">Detached</TermLabel>
          ) : (
            <TermLabel term="branch" testId="worktree-branch" truncateTitle={worktree.branch}>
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
            <WorktreeRowDetails details={row.details.details} now={now} />
          ) : row.details?.status === 'error' ? (
            <ErrorRows rows={WORKTREE_DETAILS_ROWS} message={row.details.message} alert />
          ) : (
            <WorktreeRowSkeleton />
          )}
        </div>
      )}
    </li>
  );
}

/** An expanded worktree row's details: `WORKTREE_DETAILS_ROWS` rows, as its skeleton reserves. */
export function WorktreeRowDetails({ details, now }: { details: WorktreeDetails; now: Date }) {
  const state = upstreamState(details);
  return (
    <div data-testid="worktree-row-details" {...stylex.props(rowStyles.stack)}>
      <HeadAndChanges head={details.head} changes={details.changes} />
      <div {...stylex.props(rowStyles.row)}>
        <span
          data-testid="upstream-pill"
          data-upstream-state={state}
          {...stylex.props(styles.pill, upstreamPillStyle(state))}
        >
          {upstreamLabel(state, details)}
        </span>
      </div>
      <LastCommitLine lastCommit={details.lastCommit} now={now} />
    </div>
  );
}
