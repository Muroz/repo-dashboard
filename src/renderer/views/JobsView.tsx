// The Jobs view, which App opens from the header's Jobs entry. It lists every
// job the jobs store holds, for every repo and for no repo, in the three
// groups `selectJobGroups` returns, in that function's order (ADR-0064 clause
// 3). Each group heading shows even when the group is empty. Below the groups
// sit the enabled plugins' no-repo actions, as run buttons.
//
// The view reads the jobs store, the plugin store and the scan's repo names.
// It calls no IPC method on render. It never calls `setVisibleJobs`, which
// would shorten the jobs poll interval, so polling stays as it is (ADR-0064
// clause 2). Only a press on a row's button or an action button leads to a
// call.
//
// Every colour, space and type value is a semantic token (ADR-0017 clauses 2
// and 3).

import * as stylex from '@stylexjs/stylex';
import { useId, useSyncExternalStore, type ReactNode } from 'react';
import type { PluginJobsApi } from '../../shared/types';
import { controlStyles } from '../components/controlStyles';
import { Badge } from '../plugins/Badge';
import { scopeActions } from '../plugins/JobListPage';
import { NEEDS_REVIEW_LABEL } from '../plugins/JobThreadPage';
import { PluginActionButton } from '../plugins/PluginActionButton';
import { selectJobGroups } from '../selectors/jobList';
import { initialJobsState, useJobsStore, type JobsState } from '../store/jobsStore';
import type { PluginState } from '../store/pluginStore';
import { JobRow } from './JobRow';

export interface JobsViewProps {
  plugins: PluginState;
  /** The repo's name in the latest scan, or `undefined` when the scan holds no repo at that realpath. */
  repoName(realpath: string): string | undefined;
  runAction: PluginJobsApi['runAction'];
  onOpenJob(pluginPath: string, jobId: string): void;
}

const styles = stylex.create({
  view: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-6)',
    minWidth: 0,
  },
  title: {
    fontSize: 'var(--font-size-lg)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
  },
  group: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-3)',
    minWidth: 0,
  },
  groupTitle: {
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--space-4)',
  },
});

const noSubscribe =(): (() => void) => () => {};
const noJobs = (): JobsState => initialJobsState;

export function JobsView({ plugins, repoName, runAction, onOpenJob }: JobsViewProps) {
  const titleId = useId();
  const store = useJobsStore();
  const jobs = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getState ?? noJobs);
  const groups = selectJobGroups(jobs, plugins);
  const actions = scopeActions(plugins, null);

  return (
    <section aria-labelledby={titleId} {...stylex.props(styles.view)}>
      <h2 id={titleId} {...stylex.props(styles.title)}>
        Jobs
      </h2>
      {groups.map((group) => (
        <JobGroupSection key={group.id} label={group.label}>
          {group.jobs.map(({ key, entry, needsReview }) => (
            <JobRow
              key={key}
              entry={entry}
              repoName={entry.job.repo === null ? undefined : repoName(entry.job.repo)}
              actions={plugins.actions.get(entry.job.pluginPath)}
              badge={needsReview ? <Badge primitive={{ type: 'badge', label: NEEDS_REVIEW_LABEL, tone: 'warning' }} /> : null}
              onOpen={() => onOpenJob(entry.job.pluginPath, entry.job.jobId)}
            />
          ))}
        </JobGroupSection>
      ))}
      {actions.length > 0 && (
        <div role="group" aria-label="Actions" {...stylex.props(styles.actions)}>
          {actions.map(({ pluginPath, action }) => (
            <PluginActionButton
              // NUL can't appear in a path or an action id, so keys don't collide.
              key={`${pluginPath}\0${action.id}`}
              pluginPath={pluginPath}
              action={action}
              repo={null}
              runAction={runAction}
              onOpenJob={(jobId) => onOpenJob(pluginPath, jobId)}
              buttonStyle={controlStyles.button}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function JobGroupSection({ label, children }: { label: string; children: ReactNode[] }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} {...stylex.props(styles.group)}>
      <h3 id={headingId} {...stylex.props(styles.groupTitle)}>
        {label}
      </h3>
      {children.length > 0 && (
        <ul aria-labelledby={headingId} {...stylex.props(styles.list)}>
          {children}
        </ul>
      )}
    </section>
  );
}
