// One row of the Jobs view: the repo, the action label, the open question or
// the result, the start time and one button. The button reads Answer for a
// waiting job and Open for any other, and opens the job's page.
//
// Action labels, decision titles, outcomes and summaries come from plugins
// (ADR-0058 clause 16). The row renders every text cell as a React text child
// and also puts its full text, or the repo's full realpath, in a `title`
// attribute, which React sets as plain text. Each text cell keeps to one line
// and cuts long text with an ellipsis (ADR-0019 clause 2).

import * as stylex from '@stylexjs/stylex';
import { useId, type ReactNode } from 'react';
import type { PluginAction } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { actionLabel, JOB_STATE_LABELS, outcomeLabel, shownStartTime } from '../plugins/JobThreadPage';
import { isFinishedState, type JobEntry } from '../store/jobsStore';

export const NO_REPO_LABEL = 'No repo';

const styles = stylex.create({
  row: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-4)',
    minWidth: 0,
  },
  cell: {
    flex: '1 1 0',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  detail: {
    flexGrow: 2,
  },
  started: {
    flex: '0 0 auto',
  },
  label: {
    fontWeight: 'var(--font-weight-medium)',
  },
  muted: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
  },
});

/**
 * The text for a job's repo: the scan's name for it, else the last segment of
 * the stored realpath, so a repo that moved or went away still reads as itself
 * (ADR-0056 clause 7). A job with no repo reads "No repo".
 */
export function jobRepoText(repo: string | null, scannedName: string | undefined): string {
  if (repo === null) return NO_REPO_LABEL;
  if (scannedName !== undefined) return scannedName;
  return repo.split('/').findLast((segment) => segment !== '') ?? repo;
}

/**
 * The middle text: the open decision's title for a waiting job, and the
 * outcome and summary for a finished one. A finished job with no saved
 * outcome shows its state. A running job, or a waiting job whose decision the
 * store does not hold yet, shows nothing.
 */
export function jobDetailText(entry: JobEntry): string {
  const { state, outcome, summary } = entry.job;
  if (state === 'waiting') return entry.openDecision?.title ?? '';
  if (!isFinishedState(state)) return '';
  const result = outcome === undefined ? JOB_STATE_LABELS[state] : outcomeLabel(outcome);
  return summary === undefined ? result : `${result}: ${summary}`;
}

export interface JobRowProps {
  entry: JobEntry;
  /** The repo's name in the latest scan, or `undefined` when the scan doesn't hold it or the job has no repo. */
  repoName: string | undefined;
  /** The actions the plugin's latest describe declares, or `undefined` when the plugin store holds none. */
  actions: readonly PluginAction[] | undefined;
  /** Drawn after the text, such as the Needs review badge. */
  badge: ReactNode;
  onOpen(): void;
}

export function JobRow({ entry, repoName, actions, badge, onOpen }: JobRowProps) {
  const labelId = useId();
  const { repo, actionId, startedAt, state } = entry.job;
  const repoText = jobRepoText(repo, repoName);
  const label = actionLabel(actions, actionId);
  const detail = jobDetailText(entry);
  const startTime = shownStartTime(startedAt);
  return (
    <li data-testid="job-row" {...stylex.props(styles.row)}>
      <span data-cell="repo" title={repo ?? NO_REPO_LABEL} {...stylex.props(styles.cell)}>
        {repoText}
      </span>
      <span id={labelId} data-cell="action" title={label} {...stylex.props(styles.cell, styles.label)}>
        {label}
      </span>
      <span data-cell="detail" title={detail} {...stylex.props(styles.cell, styles.muted, styles.detail)}>
        {detail}
      </span>
      <time
        data-cell="started"
        dateTime={startedAt}
        title={startTime}
        {...stylex.props(styles.cell, styles.muted, styles.started)}
      >
        {startTime}
      </time>
      {badge}
      <button
        type="button"
        aria-describedby={labelId}
        onClick={onOpen}
        {...stylex.props(controlStyles.button, controlStyles.focusRing)}
      >
        {state === 'waiting' ? 'Answer' : 'Open'}
      </button>
    </li>
  );
}
