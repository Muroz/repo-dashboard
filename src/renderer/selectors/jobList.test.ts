import { describe, expect, it } from 'vitest';
import type { PluginDecision, PluginJobRecord } from '../../shared/types';
import { applyPush, initialJobsState, jobsLoaded } from '../store/jobsStore';
import { initialPluginState, setContributions, type PluginState } from '../store/pluginStore';
import { isPluginEnabled, selectJobList, selectRunningJobKeys, selectWaitingJobs } from './jobList';

const PLUGIN = '/plugins/alpha';
const REPO = '/code/app';
const plugins = setContributions(initialPluginState, [{ path: PLUGIN, contributions: [] }]);

const job = (jobId: string, state: PluginJobRecord['state'], startedAt: string, repo: string | null): PluginJobRecord => ({
  pluginPath: PLUGIN,
  jobId,
  actionId: 'build',
  input: {},
  repo,
  startedAt,
  state,
});

// The same jobs for any repo value, listed in no particular order.
const jobsFor = (repo: string | null): PluginJobRecord[] => [
  job('old-done', 'done', '2026-12-01T08:00:00.000Z', repo),
  job('new-failed', 'failed', '2026-12-01T12:00:00.000Z', repo),
  job('old-running', 'running', '2026-12-01T09:00:00.000Z', repo),
  job('cancelled', 'cancelled', '2026-12-01T10:00:00.000Z', repo),
  job('new-waiting', 'waiting', '2026-12-01T11:00:00.000Z', repo),
  job('cancelling', 'cancelling', '2026-12-01T10:30:00.000Z', repo),
];

const EXPECTED = ['new-waiting', 'cancelling', 'old-running', 'new-failed', 'cancelled', 'old-done'];

const ids = (repo: string | null, records: PluginJobRecord[]) =>
  selectJobList(jobsLoaded(initialJobsState, records), plugins, repo).map((item) => item.entry.job.jobId);

describe('selectJobList', () => {
  it('puts running, waiting and cancelling jobs first, then finished jobs, newest first in each group', () => {
    expect(ids(REPO, jobsFor(REPO))).toEqual(EXPECTED);
  });

  it('orders no-repo jobs the same way', () => {
    expect(ids(null, jobsFor(null))).toEqual(EXPECTED);
  });

  it('lists only the jobs on the given repo, or only no-repo jobs for null', () => {
    const records = [job('here', 'running', '2026-12-01T09:00:00.000Z', REPO), job('nowhere', 'running', '2026-12-01T09:00:00.000Z', null)];
    expect(ids(REPO, records)).toEqual(['here']);
    expect(ids(null, records)).toEqual(['nowhere']);
    expect(ids('/code/other', records)).toEqual([]);
  });

  it('breaks a start-time tie by key, and puts an unreadable start time last in its group', () => {
    const time = '2026-12-01T09:00:00.000Z';
    const records = [job('b', 'running', time, REPO), job('bad', 'running', 'not a time', REPO), job('a', 'running', time, REPO)];
    expect(ids(REPO, records)).toEqual(['a', 'b', 'bad']);
    expect(ids(REPO, [...records].reverse())).toEqual(['a', 'b', 'bad']);
  });

  it('marks jobs whose plugin is not enabled as needing review', () => {
    const items = selectJobList(jobsLoaded(initialJobsState, jobsFor(REPO)), initialPluginState, REPO);
    expect(items.every((item) => item.needsReview)).toBe(true);
    expect(selectJobList(jobsLoaded(initialJobsState, jobsFor(REPO)), plugins, REPO).some((item) => item.needsReview)).toBe(false);
  });
});

describe('selectWaitingJobs', () => {
  const open = (title: string): PluginDecision => ({ type: 'decision', id: 'pick', title, summary: '', options: [] });
  // By default every record gets an open decision, so only the record decides whether it waits.
  // Pass `withDecision: false` to leave them out.
  const stateWith = (records: PluginJobRecord[], withDecision = true) => {
    let state = jobsLoaded(initialJobsState, records);
    if (!withDecision) return state;
    for (const record of records) state = applyPush(state, { type: 'decision', key: record, decision: open(record.jobId) });
    return state;
  };
  const waiting = (records: PluginJobRecord[], options: { withDecision?: boolean; plugins?: PluginState } = {}) =>
    selectWaitingJobs(stateWith(records, options.withDecision), options.plugins ?? plugins, REPO).map(
      (item) => `${item.job.jobId}:${item.decision.title}`,
    );

  it('lists waiting jobs on the repo with their open decision, newest startedAt first, ties by key', () => {
    const records = [
      job('old', 'waiting', '2026-12-01T08:00:00.000Z', REPO),
      job('new', 'waiting', '2026-12-01T12:00:00.000Z', REPO),
      job('tie-b', 'waiting', '2026-12-01T10:00:00.000Z', REPO),
      job('tie-a', 'waiting', '2026-12-01T10:00:00.000Z', REPO),
    ];
    expect(waiting(records)).toEqual(['new:new', 'tie-a:tie-a', 'tie-b:tie-b', 'old:old']);
  });

  it('leaves out jobs on another repo, in another state, without an open decision or of a plugin not enabled', () => {
    const time = '2026-12-01T09:00:00.000Z';
    expect(waiting([job('elsewhere', 'waiting', time, '/code/other'), job('no-repo', 'waiting', time, null)])).toEqual([]);
    // A decision push can reach a job the store still holds as running.
    expect(waiting([job('running', 'running', time, REPO)])).toEqual([]);
    expect(waiting([job('waiting', 'waiting', time, REPO)], { withDecision: false })).toEqual([]);
    expect(waiting([job('waiting', 'waiting', time, REPO)], { plugins: initialPluginState })).toEqual([]);
    expect(waiting([job('waiting', 'waiting', time, REPO)], { plugins: { ...plugins, needsReview: new Set([PLUGIN]) } })).toEqual([]);
    expect(waiting([job('waiting', 'waiting', time, REPO)])).toEqual(['waiting:waiting']);
  });
});

describe('selectRunningJobKeys', () => {
  it('returns the keys of running and cancelling jobs on the repo whose plugin is enabled', () => {
    const state = jobsLoaded(initialJobsState, jobsFor(REPO));
    expect(selectRunningJobKeys(state, plugins, REPO)).toEqual([
      { pluginPath: PLUGIN, jobId: 'old-running' },
      { pluginPath: PLUGIN, jobId: 'cancelling' },
    ]);
    expect(selectRunningJobKeys(state, plugins, '/code/other')).toEqual([]);
    expect(selectRunningJobKeys(state, initialPluginState, REPO)).toEqual([]);
  });
});

describe('isPluginEnabled', () => {
  it('is false for a plugin kept only for review', () => {
    expect(isPluginEnabled(plugins, PLUGIN)).toBe(true);
    expect(isPluginEnabled({ ...plugins, needsReview: new Set([PLUGIN]) }, PLUGIN)).toBe(false);
    expect(isPluginEnabled(plugins, '/plugins/gone')).toBe(false);
  });
});
