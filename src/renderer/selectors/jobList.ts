// The one place that orders job lists, for a repo's page and for the no-repo
// nav page alike (ADR-0058 clause 13).

import { isFinishedState, type JobEntry, type JobsState } from '../store/jobsStore';
import type { PluginState } from '../store/pluginStore';
import type { PluginDecision, PluginJobKey, PluginJobRecord } from '../../shared/types';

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
 * Newest `time` first, and a fixed order by key for equal times. Every job
 * list here sorts with it, so newest-first ordering lives in one place.
 */
function byNewest(a: { key: string; time: number }, b: { key: string; time: number }): number {
  if (a.time !== b.time) return a.time < b.time ? 1 : -1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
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
    return byNewest(a, b);
  });
  return items.map(({ key, entry, needsReview }) => ({ key, entry, needsReview }));
}

/** How many finished jobs a repo's Jobs tab lists (ADR-0064 clause 3). */
export const REPO_TAB_FINISHED_LIMIT = 20;

/**
 * A repo page's Jobs tab: the `selectJobList` order for `repo`, keeping every
 * running, waiting and cancelling job and only the newest
 * `REPO_TAB_FINISHED_LIMIT` finished ones.
 */
export function selectRepoJobsTab(jobs: JobsState, plugins: PluginState, repo: string): JobListItem[] {
  let finished = 0;
  return selectJobList(jobs, plugins, repo).filter(
    ({ entry }) => !isFinishedState(entry.job.state) || ++finished <= REPO_TAB_FINISHED_LIMIT,
  );
}

export type JobGroupId ='waiting' | 'running' | 'finished';

/** One group of the Jobs view. */
export interface JobGroup {
  id: JobGroupId;
  label: string;
  jobs: JobListItem[];
}

const GROUPS: readonly { id: JobGroupId; label: string }[] = [
  { id: 'waiting', label: 'Waiting for you' },
  { id: 'running', label: 'Running' },
  { id: 'finished', label: 'Finished' },
];

// The jobs store drops records with an unknown state when it loads them, so
// every state reaching here is one of the six the protocol defines.
function groupOf(state: JobEntry['job']['state']): JobGroupId {
  if (state === 'waiting') return 'waiting';
  if (state === 'running' || state === 'cancelling') return 'running';
  return 'finished';
}

/**
 * The Jobs view's groups, always all three in the order Waiting for you,
 * Running, Finished, even when a group is empty (ADR-0064 clause 3). They hold
 * the jobs of every repo and the no-repo jobs, each group newest `startedAt`
 * first, ties by key. A job whose plugin is not enabled stays in its state's
 * group with `needsReview` set (ADR-0057 clause 12).
 */
export function selectJobGroups(jobs: JobsState, plugins: PluginState): JobGroup[] {
  const items: Record<JobGroupId, (JobListItem & { time: number })[]> = { waiting: [], running: [], finished: [] };
  for (const [key, entry] of jobs.jobs) {
    items[groupOf(entry.job.state)].push({
      key,
      entry,
      needsReview: !isPluginEnabled(plugins, entry.job.pluginPath),
      time: startTime(entry),
    });
  }
  return GROUPS.map(({ id, label }) => ({
    id,
    label,
    jobs: items[id].sort(byNewest).map(({ key, entry, needsReview }) => ({ key, entry, needsReview })),
  }));
}

/**
 * The number of `waiting` jobs whose plugin is enabled, over every repo and the
 * no-repo jobs. The Jobs nav count and the Repos view's waiting line both read
 * this one number (ADR-0064 clause 4). A disabled plugin's waiting job shows
 * only as needing review, so it is not counted (ADR-0057 clause 12).
 */
export function selectWaitingCount(jobs: JobsState, plugins: PluginState): number {
  let count = 0;
  for (const { job } of jobs.jobs.values()) {
    if (job.state === 'waiting' && isPluginEnabled(plugins, job.pluginPath)) count += 1;
  }
  return count;
}

/** A job waiting at a decision, with the decision it waits on. */
export interface WaitingJob {
  /** The job's `jobKey`. */
  key: string;
  job: PluginJobRecord;
  decision: PluginDecision;
}

/**
 * The jobs on `repo` that wait at an open decision and whose plugin is
 * enabled, newest `startedAt` first, ties by key. The first one takes the
 * card's `repo.card` slot and the rest count in its +N (ADR-0058 clause 12).
 * A disabled plugin's job shows only as needing review (ADR-0057 clause 12).
 */
export function selectWaitingJobs(jobs: JobsState, plugins: PluginState, repo: string): WaitingJob[] {
  const items: (WaitingJob & { time: number })[] = [];
  for (const [key, entry] of jobs.jobs) {
    const { job, openDecision } = entry;
    if (job.repo !== repo || job.state !== 'waiting' || openDecision === null) continue;
    if (!isPluginEnabled(plugins, job.pluginPath)) continue;
    items.push({ key, job, decision: openDecision, time: startTime(entry) });
  }
  items.sort(byNewest);
  return items.map(({ key, job, decision }) => ({ key, job, decision }));
}

/**
 * The keys of the `running` and `cancelling` jobs on `repo` whose plugin is
 * enabled: the jobs main polls (ADR-0057 clause 7), so a card showing the repo
 * reports them as visible.
 */
export function selectRunningJobKeys(jobs: JobsState, plugins: PluginState, repo: string): PluginJobKey[] {
  const keys: PluginJobKey[] = [];
  for (const { job } of jobs.jobs.values()) {
    if (job.repo !== repo || (job.state !== 'running' && job.state !== 'cancelling')) continue;
    if (isPluginEnabled(plugins, job.pluginPath)) keys.push({ pluginPath: job.pluginPath, jobId: job.jobId });
  }
  return keys;
}
