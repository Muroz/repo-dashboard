// The jobs of one repo, which the repo page shows as its Jobs tab, or the jobs
// that run on no repo. Rows come in the order `jobList.ts` gives: for a repo,
// running and waiting jobs, then the last 20 finished (ADR-0064 clause 3). It
// has no Back control; the repo page's breadcrumb replaces it (ADR-0064
// clause 6). Each row opens the job's thread page and shows the
// action label, the state and the start time. A row whose plugin is not
// enabled shows Needs review and still opens (ADR-0056 clause 6). Above the
// rows sit the enabled plugins' actions for this scope, as run buttons.
//
// The page reports each running or cancelling row of an enabled plugin as on
// screen, so main polls those jobs every second (ADR-0057 clause 9). It adds
// no empty-state text of its own (ADR-0058 clause 14): with no rows it shows
// only the `empty` content its caller passes. The repo page builds that from
// `EmptyState`, which no file here may import (ADR-0071 clause 9). Labels,
// states, times and ids came from plugins and render only as React text
// children; the start time also goes in a `dateTime` attribute, which React
// sets as plain text.

import * as stylex from '@stylexjs/stylex';
import { useSyncExternalStore, type ReactNode } from 'react';
import type { PluginAction, PluginJobsApi } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { SectionHeading } from '../components/patterns/SectionHeading';
import { isPluginEnabled, selectJobList, selectRepoJobsTab } from '../selectors/jobList';
import { initialJobsState, useJobsStore, type JobsState } from '../store/jobsStore';
import type { PluginState } from '../store/pluginStore';
import { Badge } from './Badge';
import { actionLabel, JOB_STATE_LABELS, NEEDS_REVIEW_LABEL, ReportVisibleJob, shownStartTime } from './JobThreadPage';
import { PluginActionButton } from './PluginActionButton';

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-6)',
    minWidth: 0,
  },
  header: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-5)',
    minWidth: 0,
  },
  heading: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-1)',
    minWidth: 0,
  },
  repo: {
    color: 'var(--color-text-muted)',
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-sm)',
    margin: 0,
    overflowWrap: 'anywhere',
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--space-4)',
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  row: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-4)',
    minWidth: 0,
  },
  open: {
    alignItems: 'baseline',
    display: 'flex',
    flexGrow: 1,
    gap: 'var(--space-5)',
    minWidth: 0,
    textAlign: 'start',
  },
  label: {
    fontWeight: 'var(--font-weight-medium)',
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  muted: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
  },
});

/** Which jobs the page lists: one repo's, by realpath, or the no-repo jobs. */
export type JobListScope = { repo: string } | { repo: null };

export interface JobListPageProps {
  scope: JobListScope;
  /** The repo's name as the scan found it. Leave it out for the no-repo page. */
  repoName?: string;
  plugins: PluginState;
  runAction: PluginJobsApi['runAction'];
  onOpenJob(pluginPath: string, jobId: string): void;
  /** Shown in place of the list when the page has no rows. The action buttons still show. */
  empty?: ReactNode;
}

/** The enabled plugins' actions with the scope the page lists, in plugin order. */
export function scopeActions(plugins: PluginState, repo: string | null): { pluginPath: string; action: PluginAction }[] {
  const scope = repo === null ? 'none' : 'repo';
  return [...plugins.actions].flatMap(([pluginPath, actions]) =>
    isPluginEnabled(plugins, pluginPath)
      ? actions.filter((action) => action.scope === scope).map((action) => ({ pluginPath, action }))
      : [],
  );
}

const noSubscribe = (): (() => void) => () => {};
const noJobs = (): JobsState => initialJobsState;

export function JobListPage({ scope, repoName, plugins, runAction, onOpenJob, empty }: JobListPageProps) {
  const store = useJobsStore();
  const jobs = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getState ?? noJobs);
  const items = scope.repo === null ? selectJobList(jobs, plugins, null) : selectRepoJobsTab(jobs, plugins, scope.repo);
  const actions = scopeActions(plugins, scope.repo);

  return (
    <section aria-label="Jobs" {...stylex.props(styles.root)}>
      <header {...stylex.props(styles.header)}>
        <div {...stylex.props(styles.heading)}>
          <SectionHeading>Jobs</SectionHeading>
          {scope.repo !== null && (
            <p title={scope.repo} {...stylex.props(styles.repo)}>
              {repoName ?? scope.repo}
            </p>
          )}
        </div>
      </header>
      {actions.length > 0 && (
        <div role="group" aria-label="Actions" {...stylex.props(styles.actions)}>
          {actions.map(({ pluginPath, action }) => (
            <PluginActionButton
              // NUL can't appear in a path or an action id, so keys don't collide.
              key={`${pluginPath}\0${action.id}`}
              pluginPath={pluginPath}
              action={action}
              repo={scope.repo}
              runAction={runAction}
              onOpenJob={(jobId) => onOpenJob(pluginPath, jobId)}
              buttonStyle={controlStyles.button}
            />
          ))}
        </div>
      )}
      {items.length === 0 ? empty : (
        <ul aria-label="Jobs" {...stylex.props(styles.list)}>
          {items.map(({ key, entry, needsReview }) => {
            const { pluginPath, jobId, actionId, state, startedAt } = entry.job;
            const running = state === 'running' || state === 'cancelling';
            return (
              <li key={key} data-testid="job-row" {...stylex.props(styles.row)}>
                {running && !needsReview && <ReportVisibleJob pluginPath={pluginPath} jobId={jobId} />}
                <button
                  type="button"
                  onClick={() => onOpenJob(pluginPath, jobId)}
                  {...stylex.props(controlStyles.button, controlStyles.focusRing, styles.open)}
                >
                  <span {...stylex.props(styles.label)}>{actionLabel(plugins.actions.get(pluginPath), actionId)}</span>
                  <span {...stylex.props(styles.muted)}>{JOB_STATE_LABELS[state]}</span>
                  <time dateTime={startedAt} {...stylex.props(styles.muted)}>
                    {shownStartTime(startedAt)}
                  </time>
                </button>
                {needsReview && <Badge primitive={{ type: 'badge', label: NEEDS_REVIEW_LABEL, tone: 'warning' }} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
