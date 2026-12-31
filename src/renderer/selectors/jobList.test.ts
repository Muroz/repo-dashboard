import { describe, expect, it } from 'vitest';
import type { JobHistoryEntry, PluginDecision, PluginJobRecord } from '../../shared/types';
import { applyPush, initialJobsState, jobsLoaded } from '../store/jobsStore';
import { initialPluginState, setContributions, type PluginState } from '../store/pluginStore';
import {
  failedSinceOpened,
  isPluginEnabled,
  JOB_EMPTY_MESSAGES,
  repoJobCount,
  REPO_TAB_FINISHED_LIMIT,
  selectCardSlot,
  type CardSlot,
  type CardSlotMoreItem,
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

  it.each<[string, PluginJobRecord['state'][]]>([
    ['waiting', ['running', 'done']],
    ['running', ['waiting', 'failed']],
    ['finished', ['waiting', 'cancelling']],
  ])('keeps the %s group, with no jobs, when only the other groups hold jobs', (empty, states) => {
    const records = states.map((state, index) => job(`job-${index}`, state, '2026-12-01T08:00:00.000Z', REPO));
    const result = groups(records);
    expect(result.map((group) => group.id)).toEqual(['waiting', 'running', 'finished']);
    for (const group of result) expect(group.jobs.length === 0).toBe(group.id === empty);
  });
});

describe('JOB_EMPTY_MESSAGES', () => {
  it('holds one line per Jobs view group and one for a repo Jobs tab', () => {
    expect(JOB_EMPTY_MESSAGES).toEqual({
      waiting: 'No jobs are waiting for you.',
      running: 'No jobs are running.',
      finished: 'No jobs have finished.',
      repo: 'No jobs for this repo yet.',
    });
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

describe('selectCardSlot', () => {
  const BETA = '/plugins/beta';
  const twoPlugins = setContributions(initialPluginState, [
    { path: PLUGIN, contributions: [] },
    { path: BETA, contributions: [] },
  ]);
  const appEnd = (at: number): JobHistoryEntry => ({ actor: 'app', at, kind: 'end', data: { outcome: 'failed' } });
  // A failed job whose app end entry is at `at`, last opened at `openedAt`.
  const failedJob = (jobId: string, startedAt: string, at: number, openedAt: number | null, repo: string | null = REPO) => ({
    ...job(jobId, 'failed', startedAt, repo),
    history: { entries: [appEnd(at)], dropped: 0 },
    lastOpenedAt: openedAt,
  });
  const stateWith = (records: PluginJobRecord[]) => {
    let state = jobsLoaded(initialJobsState, records);
    for (const record of records) {
      if (record.state !== 'waiting') continue;
      const decision: PluginDecision = { type: 'decision', id: 'pick', title: `${record.jobId}?`, summary: '', options: [] };
      state = applyPush(state, { type: 'decision', key: record, decision });
    }
    return state;
  };
  const slot = (records: PluginJobRecord[], applicable: string[] = [], pluginState: PluginState = twoPlugins) =>
    selectCardSlot(stateWith(records), pluginState, REPO, applicable);
  const describeItem = (item: CardSlotMoreItem<string>): string =>
    item.kind === 'plugin' ? `plugin:${item.plugin}` : `${item.kind}:${item.job.jobId}`;
  const summary = (result: CardSlot<string>) => ({
    shown:
      result.kind === 'badge' ? `badge:${result.plugin}` : result.kind === 'empty' ? 'empty' : `${result.kind}:${result.job.jobId}`,
    more: result.more.map(describeItem),
  });

  it('shows the newest waiting job of any enabled plugin ahead of a newer failed job and a running job', () => {
    const result = slot(
      [
        job('old-waiting', 'waiting', '2026-12-01T08:00:00.000Z', REPO),
        { ...job('beta-waiting', 'waiting', '2026-12-01T09:00:00.000Z', REPO), pluginPath: BETA },
        failedJob('failed', '2026-12-01T12:00:00.000Z', 200, 100),
        job('running', 'running', '2026-12-01T13:00:00.000Z', REPO),
      ],
      ['alpha-card'],
    );
    expect(summary(result).shown).toBe('waiting:beta-waiting');
    expect(result.kind === 'waiting' && result.decision.title).toBe('beta-waiting?');
  });

  it('shows the newest job that failed after it was last opened, or that was never opened, when no job waits', () => {
    const running = job('running', 'running', '2026-12-01T13:00:00.000Z', REPO);
    expect(summary(slot([running, failedJob('failed', '2026-12-01T09:00:00.000Z', 200, 100)])).shown).toBe('failed:failed');
    expect(summary(slot([running, failedJob('never-opened', '2026-12-01T09:00:00.000Z', 50, null)])).shown).toBe(
      'failed:never-opened',
    );
    const both = [failedJob('older', '2026-12-01T09:00:00.000Z', 300, 100), failedJob('newer', '2026-12-01T10:00:00.000Z', 200, 100)];
    expect(summary(slot(both)).shown).toBe('failed:newer');
  });

  it('does not count a failed job opened at or after its app end entry', () => {
    expect(summary(slot([failedJob('opened-after', '2026-12-01T09:00:00.000Z', 100, 200)])).shown).toBe('empty');
    expect(summary(slot([failedJob('opened-same-time', '2026-12-01T09:00:00.000Z', 100, 100)])).shown).toBe('empty');
  });

  it('does not count a failed job whose history holds no app end entry', () => {
    const record: PluginJobRecord = {
      ...job('no-app-end', 'failed', '2026-12-01T09:00:00.000Z', REPO),
      history: {
        entries: [
          { actor: 'you', at: 10, kind: 'start', data: { input: [] } },
          { actor: 'app', at: 300, kind: 'cancel', data: {} },
          { actor: 'you', at: 300, kind: 'end', data: { outcome: 'failed' } },
        ],
        dropped: 0,
      },
      lastOpenedAt: null,
    };
    expect(failedSinceOpened(record)).toBe(false);
    expect(summary(slot([record])).shown).toBe('empty');
  });

  it('never compares a plugin time: a plugin end later than lastOpenedAt does not count when the app end is earlier', () => {
    const opened = Date.parse('2026-12-01T10:00:00.000Z');
    const record: PluginJobRecord = {
      ...job('plugin-time', 'failed', '2026-12-01T09:00:00.000Z', REPO),
      history: {
        entries: [
          appEnd(opened - 1000),
          { actor: 'plugin', pluginTime: '2026-12-01T11:00:00.000Z', kind: 'end', data: { outcome: 'failed' } },
        ],
        dropped: 0,
      },
      lastOpenedAt: opened,
    };
    expect(failedSinceOpened(record)).toBe(false);
    expect(summary(slot([record])).shown).toBe('empty');
  });

  it('uses the last app end entry when the history holds more than one', () => {
    const record = { ...failedJob('two-ends', '2026-12-01T09:00:00.000Z', 300, 100) };
    record.history = { entries: [appEnd(300), appEnd(50)], dropped: 0 };
    expect(failedSinceOpened(record)).toBe(false);
  });

  it('counts only the failed state as failed since opened', () => {
    const done = { ...failedJob('done', '2026-12-01T09:00:00.000Z', 200, 100), state: 'done' as const };
    expect(failedSinceOpened(done)).toBe(false);
    expect(summary(slot([done])).shown).toBe('empty');
  });

  it.each(['running', 'cancelling'] as const)('shows the newest %s job when nothing ranks above it', (state) => {
    const result = slot(
      [
        job('old', 'running', '2026-12-01T08:00:00.000Z', REPO),
        job('newest', state, '2026-12-01T12:00:00.000Z', REPO),
        failedJob('opened', '2026-12-01T13:00:00.000Z', 100, 200),
      ],
      ['alpha-card'],
    );
    expect(summary(result)).toEqual({ shown: 'running:newest', more: ['running:old', 'plugin:alpha-card'] });
  });

  it('shows the first applicable plugin as the badge when no job matches, with the other plugins behind it', () => {
    const records = [job('done', 'done', '2026-12-01T08:00:00.000Z', REPO), job('cancelled', 'cancelled', '2026-12-01T09:00:00.000Z', REPO)];
    expect(summary(slot(records, ['first', 'second', 'third']))).toEqual({
      shown: 'badge:first',
      more: ['plugin:second', 'plugin:third'],
    });
  });

  it('returns empty with nothing behind it when no job matches and no plugin applies', () => {
    expect(slot([])).toEqual({ kind: 'empty', more: [] });
  });

  it('lists every other waiting, failed-since-opened and running job and every plugin behind the shown job', () => {
    const records = [
      job('waiting-new', 'waiting', '2026-12-01T12:00:00.000Z', REPO),
      job('waiting-old', 'waiting', '2026-12-01T08:00:00.000Z', REPO),
      failedJob('failed-unseen', '2026-12-01T11:00:00.000Z', 200, 100),
      failedJob('failed-seen', '2026-12-01T11:30:00.000Z', 100, 200),
      job('running', 'running', '2026-12-01T09:00:00.000Z', REPO),
      job('cancelling', 'cancelling', '2026-12-01T10:00:00.000Z', REPO),
      job('done', 'done', '2026-12-01T13:00:00.000Z', REPO),
      job('cancelled', 'cancelled', '2026-12-01T14:00:00.000Z', REPO),
      job('elsewhere', 'running', '2026-12-01T15:00:00.000Z', '/code/other'),
      failedJob('no-repo', '2026-12-01T15:00:00.000Z', 200, null, null),
    ];
    expect(summary(slot(records, ['first', 'second']))).toEqual({
      shown: 'waiting:waiting-new',
      more: ['waiting:waiting-old', 'failed:failed-unseen', 'running:cancelling', 'running:running', 'plugin:first', 'plugin:second'],
    });
  });

  it('leaves out jobs of a plugin that is not enabled or awaits review', () => {
    const records = [
      job('waiting', 'waiting', '2026-12-01T08:00:00.000Z', REPO),
      failedJob('failed', '2026-12-01T09:00:00.000Z', 200, null),
      job('running', 'running', '2026-12-01T10:00:00.000Z', REPO),
    ];
    expect(summary(slot(records, ['card'], initialPluginState))).toEqual({ shown: 'badge:card', more: [] });
    const reviewing = { ...twoPlugins, needsReview: new Set([PLUGIN]) };
    expect(summary(slot(records, ['card'], reviewing))).toEqual({ shown: 'badge:card', more: [] });
  });
});

describe('repoJobCount', () => {
  it('counts every record on the repo, of any state or plugin, and 0 when there are none', () => {
    // Job ids must differ across repos, since the store keys a record by plugin path and job id.
    const renamed = (repo: string | null, prefix: string) => jobsFor(repo).map((r) => ({ ...r, jobId: `${prefix}-${r.jobId}` }));
    const off = { ...job('off', 'done', '2026-12-01T08:00:00.000Z', REPO), pluginPath: '/plugins/off' };
    const state = jobsLoaded(initialJobsState, [...jobsFor(REPO), off, ...renamed('/code/other', 'o'), ...renamed(null, 'n')]);
    expect(state.jobs.size).toBe(19);
    expect(repoJobCount(state, REPO)).toBe(7);
    expect(repoJobCount(state, '/code/other')).toBe(6);
    expect(repoJobCount(state, '/code/empty')).toBe(0);
    expect(repoJobCount(initialJobsState, REPO)).toBe(0);
  });
});

describe('isPluginEnabled', () => {
  it('is false for a plugin kept only for review', () => {
    expect(isPluginEnabled(plugins, PLUGIN)).toBe(true);
    expect(isPluginEnabled({ ...plugins, needsReview: new Set([PLUGIN]) }, PLUGIN)).toBe(false);
    expect(isPluginEnabled(plugins, '/plugins/gone')).toBe(false);
  });
});
