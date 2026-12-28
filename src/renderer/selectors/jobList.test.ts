import { describe, expect, it } from 'vitest';
import type { PluginDecision, PluginJobRecord } from '../../shared/types';
import { applyPush, initialJobsState, jobsLoaded } from '../store/jobsStore';
import { initialPluginState, setContributions, type PluginState } from '../store/pluginStore';
import {
  isPluginEnabled,
  REPO_TAB_FINISHED_LIMIT,
  selectJobGroups,
  selectJobList,
  selectRepoJobsTab,
  selectRunningJobKeys,
  selectWaitingCount,
  selectWaitingJobs,
} from './jobList';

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
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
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

describe('selectRepoJobsTab', () => {
  const tabIds = (records: PluginJobRecord[]) =>
    selectRepoJobsTab(jobsLoaded(initialJobsState, records), plugins, REPO).map((item) => item.entry.job.jobId);

  it('keeps the selectJobList order when no more than the limit have finished', () => {
    expect(tabIds(jobsFor(REPO))).toEqual(EXPECTED);
  });

  it('keeps every running, waiting and cancelling job and only the newest 20 finished, newest first', () => {
    const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}T00:00:00.000Z`;
    const states = ['done', 'failed', 'cancelled'] as const;
    const finished = Array.from({ length: REPO_TAB_FINISHED_LIMIT + 3 }, (_, i) => job(`f${i + 1}`, states[i % 3]!, day(i + 1), REPO));
    const live = Array.from({ length: 25 }, (_, i) => job(`r${i}`, i % 2 === 0 ? 'running' : 'waiting', day(1), REPO));
    const listed = tabIds([...finished, ...live, job('elsewhere', 'done', day(28), '/code/other')]);
    expect(listed.slice(0, 25).sort()).toEqual(live.map((record) => record.jobId).sort());
    expect(listed.slice(25)).toEqual(Array.from({ length: 20 }, (_, i) => `f${23 - i}`));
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

describe('selectJobGroups', () => {
  const OTHER_REPO = '/code/other';
  const groups = (records: PluginJobRecord[], pluginState: PluginState = plugins) =>
    selectJobGroups(jobsLoaded(initialJobsState, records), pluginState).map((group) => ({
      id: group.id,
      label: group.label,
      jobs: group.jobs.map((item) => item.entry.job.jobId),
    }));

  it('returns Waiting for you, Running and Finished in that order, with the jobs of every repo and of no repo', () => {
    const records = [
      job('app-done', 'done', '2026-12-01T08:00:00.000Z', REPO),
      job('none-running', 'running', '2026-12-01T09:00:00.000Z', null),
      job('other-waiting', 'waiting', '2026-12-01T10:00:00.000Z', OTHER_REPO),
      job('none-waiting', 'waiting', '2026-12-01T11:00:00.000Z', null),
      job('other-failed', 'failed', '2026-12-01T12:00:00.000Z', OTHER_REPO),
      job('app-running', 'running', '2026-12-01T13:00:00.000Z', REPO),
    ];
    expect(groups(records)).toEqual([
      { id: 'waiting', label: 'Waiting for you', jobs: ['none-waiting', 'other-waiting'] },
      { id: 'running', label: 'Running', jobs: ['app-running', 'none-running'] },
      { id: 'finished', label: 'Finished', jobs: ['other-failed', 'app-done'] },
    ]);
  });

  it('puts waiting in Waiting for you, running and cancelling in Running, and done, failed and cancelled in Finished', () => {
    expect(groups(jobsFor(REPO)).map((group) => [group.id, group.jobs])).toEqual([
      ['waiting', ['new-waiting']],
      ['running', ['cancelling', 'old-running']],
      ['finished', ['new-failed', 'cancelled', 'old-done']],
    ]);
  });

  it('orders each group newest startedAt first, and a startedAt tie by key', () => {
    const time = '2026-12-01T09:00:00.000Z';
    const records = [
      job('b', 'running', time, REPO),
      job('newest', 'running', '2026-12-01T12:00:00.000Z', null),
      job('a', 'running', time, OTHER_REPO),
      job('oldest', 'running', '2026-12-01T08:00:00.000Z', REPO),
    ];
    const expected = ['newest', 'a', 'b', 'oldest'];
    expect(groups(records)[1]?.jobs).toEqual(expected);
    expect(groups([...records].reverse())[1]?.jobs).toEqual(expected);
  });

  it('keeps a job whose plugin is not enabled in its group with needsReview set', () => {
    const OFF = '/plugins/off';
    const records = [
      { ...job('off-waiting', 'waiting', '2026-12-01T09:00:00.000Z', REPO), pluginPath: OFF },
      job('on-waiting', 'waiting', '2026-12-01T08:00:00.000Z', REPO),
    ];
    const [waitingGroup] = selectJobGroups(jobsLoaded(initialJobsState, records), plugins);
    expect(waitingGroup?.jobs.map((item) => [item.entry.job.jobId, item.needsReview])).toEqual([
      ['off-waiting', true],
      ['on-waiting', false],
    ]);
    // A plugin held only for review counts as not enabled too.
    const reviewing = { ...plugins, needsReview: new Set([PLUGIN]) };
    const [held] = selectJobGroups(jobsLoaded(initialJobsState, records), reviewing);
    expect(held?.jobs.map((item) => item.needsReview)).toEqual([true, true]);
  });

  it('returns the three groups with empty lists when the store holds no jobs', () => {
    expect(groups([])).toEqual([
      { id: 'waiting', label: 'Waiting for you', jobs: [] },
      { id: 'running', label: 'Running', jobs: [] },
      { id: 'finished', label: 'Finished', jobs: [] },
    ]);
  });
});

describe('selectWaitingCount', () => {
  const time = '2026-12-01T09:00:00.000Z';
  const count = (records: PluginJobRecord[], pluginState: PluginState = plugins) =>
    selectWaitingCount(jobsLoaded(initialJobsState, records), pluginState);

  it('counts waiting jobs of an enabled plugin over every repo and no repo', () => {
    const records = [
      job('app', 'waiting', time, REPO),
      job('other', 'waiting', time, '/code/other'),
      job('none', 'waiting', time, null),
      job('running', 'running', time, REPO),
      job('cancelling', 'cancelling', time, null),
      job('done', 'done', time, REPO),
    ];
    expect(count(records)).toBe(3);
    expect(count([])).toBe(0);
  });

  it('leaves out a waiting job whose plugin is not enabled', () => {
    const records = [job('on', 'waiting', time, REPO), { ...job('off', 'waiting', time, null), pluginPath: '/plugins/off' }];
    expect(count(records)).toBe(1);
    expect(count(records, initialPluginState)).toBe(0);
    expect(count(records, { ...plugins, needsReview: new Set([PLUGIN]) })).toBe(0);
  });

  it.each(['running', 'done', 'failed', 'cancelled'] as const)(
    'drops a waiting job from the count once a push moves it to %s',
    (next) => {
      const records = [job('a', 'waiting', time, REPO), job('b', 'waiting', time, null)];
      const loaded = jobsLoaded(initialJobsState, records);
      expect(selectWaitingCount(loaded, plugins)).toBe(2);
      const moved = applyPush(loaded, { type: 'state', key: records[0]!, state: next });
      expect(selectWaitingCount(moved, plugins)).toBe(1);
    },
  );
});

describe('isPluginEnabled', () => {
  it('is false for a plugin kept only for review', () => {
    expect(isPluginEnabled(plugins, PLUGIN)).toBe(true);
    expect(isPluginEnabled({ ...plugins, needsReview: new Set([PLUGIN]) }, PLUGIN)).toBe(false);
    expect(isPluginEnabled(plugins, '/plugins/gone')).toBe(false);
  });
});
