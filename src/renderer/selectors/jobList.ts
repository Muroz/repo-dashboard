// The one place that orders job lists, for a repo's page and for the no-repo
// nav page alike (ADR-0058 clause 13).

import { isFinishedState, type JobEntry, type JobsState } from '../store/jobsStore';
import type { PluginState } from '../store/pluginStore';

export interface JobListItem {
  /** The job's `jobKey`. */
  key: string;
  entry: JobEntry;
  /**
   * True when the job's plugin is not enabled: disabled, gone, or awaiting
   * review because its command file or manifest changed since the user
   * approved it (ADR-0047 clause 7). Derived here on each call and never sent
   * to main (ADR-0056 clause 6).
   */
  needsReview: boolean;
}

/** Whether the plugin store holds `pluginPath` as an enabled plugin, not one kept only for review. */
export function isPluginEnabled(plugins: PluginState, pluginPath: string): boolean {
  return plugins.contributions.has(pluginPath) && !plugins.needsReview.has(pluginPath);
}

function startTime(entry: JobEntry): number {
  const time = Date.parse(entry.job.startedAt);
  return Number.isNaN(time) ? -Infinity : time;
}

/**
 * The jobs on `repo`, or the no-repo jobs when `repo` is `null`. Running,
 * waiting and cancelling jobs come first and finished jobs after, each group
 * newest `startedAt` first. Jobs that started at the same time keep a fixed
 * order by key.
 */
export function selectJobList(jobs: JobsState, plugins: PluginState, repo: string | null): JobListItem[] {
  const items: (JobListItem & { finished: boolean; time: number })[] = [];
  for (const [key, entry] of jobs.jobs) {
    if (entry.job.repo !== repo) continue;
    items.push({
      key,
      entry,
      needsReview: !isPluginEnabled(plugins, entry.job.pluginPath),
      finished: isFinishedState(entry.job.state),
      time: startTime(entry),
    });
  }
  items.sort((a, b) => {
    if (a.finished !== b.finished) return a.finished ? 1 : -1;
    if (a.time !== b.time) return a.time < b.time ? 1 : -1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  return items.map(({ key, entry, needsReview }) => ({ key, entry, needsReview }));
}
