// One worktree in a card's "Current worktrees" grid: path, branch, change
// summary, upstream state and the open actions. The path cell is the trigger
// of a `Disclosure` that opens the worktree's `RepoDetails` below the row.
//
// Every field here comes from the scanned repo and is hostile (ADR-0020 clause
// 8). React renders each one as a text node or an attribute value, never as
// markup, and the open actions send `{ repoId, index }`, never the path.

import * as stylex from '@stylexjs/stylex';
import { useSyncExternalStore } from 'react';
import { worktreeState, type WorktreeInfo, type WorktreeSummary, type WorktreeSummaryResult } from '../../shared/types';
import { upstreamPillStyle, upstreamTone } from '../repo/upstreamColors';
import { upstreamLabel, upstreamState } from '../repo/upstreamState';
import type { WorktreeRowsStore } from '../store/worktreeRowsStore';
import { badgeStyles } from './badgeStyles';
import { controlStyles } from './controlStyles';
import { Disclosure } from './Disclosure';
import { OpenActions } from './OpenActions';
import { ChangeCounts, RepoDetails } from './RepoDetails';
import { rowStyles, WORKTREE_DETAILS_ROWS } from './rowLayout';
import { ErrorRows } from './skeletons/ErrorRows';
import { WorktreeDetailsSkeleton } from './skeletons/WorktreeDetailsSkeleton';
import { WorktreeRowSkeleton } from './skeletons/WorktreeRowSkeleton';
import { TermLabel } from './TermLabel';
import { termLookStyle } from './termLook';
import { worktreeGrid } from './worktreeGrid';

const mono = termLookStyle('mono');

const styles = stylex.create({
  toggle: {
    alignItems: 'center',
    display: 'flex',
    maxWidth: '100%',
    minWidth: 0,
    textAlign: 'start',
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
  toggleDisabled: {
    cursor: 'default',
    '::before': {
      visibility: 'hidden',
    },
  },
  details: {
    paddingBlock: 'var(--space-item)',
    paddingInlineStart: 'var(--space-panel)',
  },
  error: {
    color: 'var(--color-status-error-fg)',
  },
});

/** What a summary that failed shows; the full message is in its `title`. */
export const SUMMARY_FAILED_LABEL = 'Could not read';

export interface WorktreeRowProps {
  repoId: string;
  /** The worktree's place in the repo's `worktrees`, which main looks it up by. */
  index: number;
  worktree: WorktreeInfo;
  /** `worktreeDisplayPath(...)` of the worktree's path. */
  shownPath: string;
  /** `undefined` until the scan sends it. */
  summary: WorktreeSummaryResult | undefined;
  /**
   * The entry's `detailsStale`. Main may resolve `index` against a newer list
   * while this is true, so the open actions are disabled until this scan's
   * list arrives. A details read needs no such guard: the new list re-reads
   * every open row and drops the old reply.
   */
  stale: boolean;
  store: WorktreeRowsStore;
  now: Date;
}

export function WorktreeRow({ repoId, index, worktree, shownPath, summary, stale, store, now }: WorktreeRowProps) {
  const row = useSyncExternalStore(store.subscribe, () => store.get(repoId, worktree.path));
  const state = worktreeState(worktree);
  // git can't read a prunable or missing worktree, so it has nothing to expand.
  const expandable = state === 'ok';
  const open = expandable && row.open;

  if (expandable && summary === undefined) return <WorktreeRowSkeleton />;

  return (
    <li data-testid="worktree" data-worktree-state={state} {...stylex.props(worktreeGrid.row)}>
      <Disclosure
        label={
          <span data-testid="worktree-path" title={worktree.path} {...stylex.props(mono, rowStyles.truncate)}>
            {shownPath}
          </span>
        }
        open={open}
        onToggle={() => store.toggle(repoId, worktree.path)}
        disabled={!expandable}
        ariaLabel={`Details for worktree ${shownPath}`}
        triggerTestId="worktree-toggle"
        regionTestId="worktree-details"
        triggerStyle={[
          worktreeGrid.cell,
          worktreeGrid.path,
          controlStyles.quiet,
          styles.toggle,
          open && styles.toggleOpen,
          !expandable && styles.toggleDisabled,
        ]}
        regionStyle={worktreeGrid.details}
      >
        <div {...stylex.props(styles.details)}>
          {row.details?.status === 'loaded' ? (
            <RepoDetails details={row.details.details} now={now} showUpdate={false} />
          ) : row.details?.status === 'error' ? (
            <ErrorRows rows={WORKTREE_DETAILS_ROWS} message={row.details.message} alert />
          ) : row.details?.status === 'loading' ? (
            <WorktreeDetailsSkeleton />
          ) : null}
        </div>
      </Disclosure>

      <span data-testid="worktree-branch-cell" {...stylex.props(worktreeGrid.cell, worktreeGrid.branch)}>
        {worktree.branch === null ? (
          <TermLabel term="detached" testId="worktree-detached">
            Detached
          </TermLabel>
        ) : (
          <TermLabel term="branch" testId="worktree-branch" truncateTitle={worktree.branch}>
            {worktree.branch}
          </TermLabel>
        )}
      </span>

      {state !== 'ok' ? (
        <span data-testid="worktree-state" {...stylex.props(worktreeGrid.cell, worktreeGrid.changesAndUpstream)}>
          {state === 'prunable' ? (
            <TermLabel term="prunable">Prunable</TermLabel>
          ) : (
            <TermLabel term="missing">Missing</TermLabel>
          )}
        </span>
      ) : summary !== undefined && 'error' in summary ? (
        <span
          data-testid="worktree-summary-error"
          title={summary.error}
          {...stylex.props(worktreeGrid.cell, worktreeGrid.changesAndUpstream, styles.error)}
        >
          {SUMMARY_FAILED_LABEL}
        </span>
      ) : (
        summary !== undefined && <SummaryCells summary={summary.summary} />
      )}

      <span {...stylex.props(worktreeGrid.cell, worktreeGrid.actions)}>
        <OpenActions target={{ repoId, index }} label={`worktree ${shownPath}`} size="sm" disabled={stale} />
      </span>
    </li>
  );
}

function SummaryCells({ summary }: { summary: WorktreeSummary }) {
  const state = upstreamState(summary);
  return (
    <>
      <span data-testid="worktree-changes" {...stylex.props(worktreeGrid.cell, worktreeGrid.changes)}>
        <ChangeCounts changes={summary.changes} />
      </span>
      <span {...stylex.props(worktreeGrid.cell, worktreeGrid.upstream)}>
        {/* The same label and status token as the card's upstream pill (ADR-0017 clause 5). */}
        <span
          data-testid="worktree-upstream"
          data-upstream-state={state}
          data-tone={upstreamTone(state)}
          {...stylex.props(badgeStyles.badge, upstreamPillStyle(state))}
        >
          {upstreamLabel(state, summary)}
        </span>
      </span>
    </>
  );
}
