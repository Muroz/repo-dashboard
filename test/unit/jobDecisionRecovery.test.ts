// Recovering a waiting job's open decision from the `openDecisions` of a
// version 1 `status` result. The unit cases run applyOpenDecisions against a
// real JobPoller with a fake job pool, so they also show that recovery starts
// no `events` call. The wiring cases drive the real card path of runScan and
// the real plugins:openPage handler.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runGit } from '../../src/main/git/runGit';
import { defaultSettings } from '../../src/main/persistence/defaultSettings';
import type { JobRecord } from '../../src/main/persistence/jobStore';
import { applyOpenDecisions, type ApplyOpenDecisionsRequest } from '../../src/main/plugins/jobDecisionRecovery';
import { HIDDEN_POLL_MS, JobPoller, type JobPollerDeps } from '../../src/main/plugins/jobPoller';
import { registerPluginIpc, type OpenPageDeps } from '../../src/main/plugins/pluginIpc';
import { runScan, type ScanPlugins } from '../../src/main/scan/orchestrator';
import { fakeGit } from '../../src/main/scan/__tests__/fakeGit';
import type { ScannedRepo } from '../../src/main/scannedRepos';
import { createPool } from '../../src/main/scan/pool';
import {
  IPC_CHANNELS,
  type PluginDecision,
  type PluginJobEvent,
  type PluginJobUpdate,
  type PluginRecord,
  type PluginRunResult,
  type ScanEvent,
} from '../../src/shared/types';
import { createFixture, type Fixture } from '../main/scan/fixtures';

vi.mock('../../src/main/git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/git/runGit')>()),
  runGit: vi.fn(),
  locateGit: () => '/usr/bin/git',
}));

const PLUGIN = '/plugins/flow';
const OTHER_PLUGIN = '/plugins/other';
const REPO = '/repos/app';
const OTHER_REPO = '/repos/other';

const DECISION: PluginDecision = {
  type: 'decision',
  id: 'merge-gate',
  title: 'Merge the branch?',
  summary: 'All checks passed.',
  options: [
    { id: 'merge', label: 'Merge' },
    { id: 'revise', label: 'Revise' },
  ],
};

const v1Plugin = (pluginPath = PLUGIN): PluginRecord => ({
  path: pluginPath,
  kind: 'executable',
  enabled: true,
  approvedHashes: { command: 'abc' },
  protocolVersion: 1,
});

const job = (jobId: string, overrides: Partial<JobRecord> = {}): JobRecord => ({
  pluginPath: PLUGIN,
  jobId,
  actionId: 'build',
  input: {},
  repo: REPO,
  startedAt: '2026-12-07T10:00:00.000Z',
  state: 'waiting',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
  ...overrides,
});

const status = (openDecisions?: unknown, protocolVersion: 0 | 1 = 1): PluginRunResult<unknown> => ({
  ok: true,
  value: { protocolVersion, primitives: [], ...(openDecisions === undefined ? {} : { openDecisions }) },
});

/** A real JobPoller over fakes, and the targets applyOpenDecisions writes to. */
function setup(records: JobRecord[]) {
  const listJobs = vi.fn(async () => records);
  const submitJobCall = vi.fn(async (..._args: unknown[]): Promise<PluginRunResult<PluginJobEvent[]>> => ({ ok: true, value: [] }));
  const poller = new JobPoller({
    jobPool: { submitJobCall } as unknown as JobPollerDeps['jobPool'],
    jobStore: {
      listJobs,
      getJob: async (key) => records.find((r) => r.pluginPath === key.pluginPath && r.jobId === key.jobId) ?? 'STALE',
      setState: vi.fn(async () => 'OK' as const),
      setDone: vi.fn(async () => 'OK' as const),
    },
    plugins: {
      getStore: () => ({ get: () => ({ ...defaultSettings('/nonexistent-home'), plugins: [v1Plugin()] }), updatePlugin: vi.fn() }),
      resolveDescribe: () => ({ ok: false, kind: 'STALE', message: 'No describe this session.' }),
    },
    onUpdate: vi.fn(),
  });
  const setOpenDecision = vi.spyOn(poller, 'setOpenDecision');
  const pushes: PluginJobUpdate[] = [];
  const pushJobUpdate = vi.fn((update: PluginJobUpdate) => void pushes.push(update));
  const apply = (request: Partial<ApplyOpenDecisionsRequest> & { result: PluginRunResult<unknown> }) =>
    applyOpenDecisions({
      pluginPath: PLUGIN,
      protocolVersion: 1,
      repoRealpath: REPO,
      jobStore: { listJobs },
      jobPoller: poller,
      pushJobUpdate,
      ...request,
    });
  return { poller, listJobs, submitJobCall, setOpenDecision, pushJobUpdate, pushes, apply };
}

describe('applyOpenDecisions', () => {
  it('applies an entry for a waiting job on the same repo and pushes one update with the decision', async () => {
    const t = setup([job('job-1')]);
    await expect(t.apply({ result: status([{ jobId: 'job-1', decision: DECISION }]) })).resolves.toBe(1);
    const key = { pluginPath: PLUGIN, jobId: 'job-1' };
    expect(t.setOpenDecision.mock.calls).toEqual([[key, DECISION]]);
    expect(t.pushes).toEqual([{ type: 'decision', key, decision: DECISION }]);
    expect(t.poller.latestDecision(key)).toEqual(DECISION);
    expect(t.submitJobCall).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'a running job', records: [job('job-1', { state: 'running' })] },
    { name: 'a cancelling job', records: [job('job-1', { state: 'cancelling' })] },
    { name: 'a finished job', records: [job('job-1', { state: 'done' })] },
    { name: 'an unknown jobId', records: [job('job-2')] },
    { name: 'a job on another repo', records: [job('job-1', { repo: OTHER_REPO })] },
    { name: 'a job with no repo, from a call with one', records: [job('job-1', { repo: null })] },
    { name: 'a job of another plugin', records: [job('job-1', { pluginPath: OTHER_PLUGIN })] },
  ])('drops an entry for $name and changes nothing', async ({ records }) => {
    const t = setup(records);
    await expect(t.apply({ result: status([{ jobId: 'job-1', decision: DECISION }]) })).resolves.toBe(0);
    expect(t.setOpenDecision).not.toHaveBeenCalled();
    expect(t.pushJobUpdate).not.toHaveBeenCalled();
    for (const record of records) expect(t.poller.latestDecision(record)).toBeNull();
  });

  it('matches a job with no repo only to a call with no repo', async () => {
    const t = setup([job('job-1', { repo: null })]);
    await expect(t.apply({ repoRealpath: null, result: status([{ jobId: 'job-1', decision: DECISION }]) })).resolves.toBe(1);
    expect(t.pushes).toEqual([{ type: 'decision', key: { pluginPath: PLUGIN, jobId: 'job-1' }, decision: DECISION }]);

    const repoJob = setup([job('job-1')]);
    await expect(repoJob.apply({ repoRealpath: null, result: status([{ jobId: 'job-1', decision: DECISION }]) })).resolves.toBe(0);
    expect(repoJob.pushJobUpdate).not.toHaveBeenCalled();
  });

  it('applies only the matching entries of a mixed list, and a repeated job id once', async () => {
    const t = setup([job('job-1'), job('job-2', { state: 'running' })]);
    const other = { ...DECISION, id: 'second' };
    const applied = await t.apply({
      result: status([
        { jobId: 'job-2', decision: DECISION },
        { jobId: 'job-1', decision: DECISION },
        { jobId: 'job-1', decision: other },
      ]),
    });
    expect(applied).toBe(1);
    expect(t.pushes).toEqual([{ type: 'decision', key: { pluginPath: PLUGIN, jobId: 'job-1' }, decision: DECISION }]);
  });

  it.each([
    { name: 'a non-object entry', entry: 'job-1' },
    { name: 'a job id that is not a string', entry: { jobId: 1, decision: DECISION } },
    { name: 'a job id that fails the run schema pattern', entry: { jobId: '../job-1', decision: DECISION } },
    { name: 'a decision that is not an object', entry: { jobId: 'job-1', decision: 'merge' } },
    { name: 'a decision of another type', entry: { jobId: 'job-1', decision: { ...DECISION, type: 'thread' } } },
  ])('drops $name', async ({ entry }) => {
    const t = setup([job('job-1'), job('../job-1')]);
    await expect(t.apply({ result: status([entry]) })).resolves.toBe(0);
    expect(t.pushJobUpdate).not.toHaveBeenCalled();
  });

  it('calls nothing in the job pool and leaves the open decision empty for a result with no openDecisions', async () => {
    vi.useFakeTimers();
    try {
      const t = setup([job('job-1')]);
      await t.poller.start();
      await expect(t.apply({ result: status() })).resolves.toBe(0);
      await expect(t.apply({ result: status([]) })).resolves.toBe(0);
      await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 3);
      expect(t.submitJobCall).not.toHaveBeenCalled();
      expect(t.poller.latestDecision({ pluginPath: PLUGIN, jobId: 'job-1' })).toBeNull();
      expect(t.pushJobUpdate).not.toHaveBeenCalled();
      t.poller.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never reads a version 0 result, even one whose payload carries openDecisions', async () => {
    const t = setup([job('job-1')]);
    const v0 = status([{ jobId: 'job-1', decision: DECISION }], 0);
    await expect(t.apply({ protocolVersion: 0, result: v0 })).resolves.toBe(0);
    expect(t.listJobs).not.toHaveBeenCalled();
    expect(t.pushJobUpdate).not.toHaveBeenCalled();
  });

  it('takes the version from the request, never from the payload', async () => {
    const t = setup([job('job-1')]);
    // A version 1 payload from a plugin approved as version 0 is still not read.
    await expect(t.apply({ protocolVersion: 0, result: status([{ jobId: 'job-1', decision: DECISION }]) })).resolves.toBe(0);
    expect(t.listJobs).not.toHaveBeenCalled();
  });

  it('reads no failed result', async () => {
    const t = setup([job('job-1')]);
    await expect(t.apply({ result: { ok: false, kind: 'NEEDS_REVIEW', message: 'changed', stderr: '' } })).resolves.toBe(0);
    expect(t.listJobs).not.toHaveBeenCalled();
  });
});

describe('the open decision the poller holds', () => {
  const key = { pluginPath: PLUGIN, jobId: 'job-1' };
  const polled = { ...DECISION, id: 'polled' };
  const decisionEvent: PluginJobEvent = { seq: 1, time: '2026-12-07T10:00:01Z', jobId: 'job-1', kind: 'decision', decision: polled };
  const doneEvent: PluginJobEvent = { seq: 1, time: '2026-12-07T10:00:01Z', jobId: 'job-1', kind: 'done', outcome: 'done', summary: 'Merged.' };

  /** Holds DECISION for a running job, then runs one poll that returns `events`. */
  async function pollAfterRecovery(records: JobRecord[], events: PluginJobEvent[]) {
    const t = setup(records);
    t.submitJobCall.mockResolvedValueOnce({ ok: true, value: events });
    expect(t.poller.setOpenDecision(key, DECISION)).toBe(true);
    expect(t.submitJobCall).not.toHaveBeenCalled();
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.submitJobCall).toHaveBeenCalledTimes(1);
    t.poller.stop();
    return t;
  }

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it.each([
    { name: 'a decision event', event: decisionEvent, latest: polled },
    { name: 'a done event', event: doneEvent, latest: null },
  ])('gives way to $name from a later poll', async ({ event, latest }) => {
    const t = await pollAfterRecovery([job('job-1', { state: 'running' })], [event]);
    expect(t.poller.latestDecision(key)).toEqual(latest);
  });

  it('keeps a polled decision when a status result for the waiting job arrives later', async () => {
    const records = [job('job-1', { state: 'running' })];
    const t = await pollAfterRecovery(records, [decisionEvent]);
    // The poll stored `waiting` through jobStore; the fake keeps the array as is.
    records[0] = job('job-1', { state: 'waiting' });
    await expect(t.apply({ result: status([{ jobId: 'job-1', decision: DECISION }]) })).resolves.toBe(0);
    expect(t.pushJobUpdate).not.toHaveBeenCalled();
    expect(t.poller.latestDecision(key)).toEqual(polled);
  });

  it.each([
    { name: 'running after an answer', records: [job('job-1', { state: 'running' })], latest: null },
    { name: 'cancelling after a cancel', records: [job('job-1', { state: 'cancelling' })], latest: null },
    { name: 'gone from jobs.json', records: [], latest: null },
    { name: 'still waiting', records: [job('job-1')], latest: DECISION },
  ])('on resume, drops the recovered decision only when the job is not waiting: $name', async ({ records, latest }) => {
    const stored = [job('job-1')];
    const t = setup(stored);
    await expect(t.apply({ result: status([{ jobId: 'job-1', decision: DECISION }]) })).resolves.toBe(1);
    // The fake jobStore reads this array, so this is what an answer or cancel wrote.
    stored.splice(0, stored.length, ...records);
    await t.poller.resume(key);
    expect(t.poller.latestDecision(key)).toEqual(latest);
    t.poller.stop();
  });
});

describe('the card path in runScan', () => {
  let fx: Fixture;

  beforeEach(async () => {
    fx = await createFixture();
    vi.mocked(runGit).mockReset();
    vi.mocked(runGit).mockImplementation(fakeGit());
  });

  afterEach(async () => {
    await fx.cleanup();
  });

  const DESCRIBE = { contributions: [{ kind: 'repo.card', id: 'card', view: 'summary' }] };

  async function scanWith(
    record: PluginRecord,
    result: (repoRealpath: string) => PluginRunResult<unknown>,
    records: (repo: string) => JobRecord[],
    prepare: (t: ReturnType<typeof setup>) => void = () => {},
  ) {
    const repo = await fx.repo('app');
    const t = setup(records(repo));
    prepare(t);
    const runPlugin = vi.fn<ScanPlugins['runner']['runPlugin']>(async (req) =>
      req.verb === 'status' ? (result(req.repoRealpath) as PluginRunResult<never>) : { ok: true, value: DESCRIBE },
    );
    const events: ScanEvent[] = [];
    await runScan({ roots: [fx.base], skipList: [], ignorePatterns: [] }, (event) => void events.push(event), {
      homeDir: '/nonexistent-home',
      plugins: {
        listPlugins: () => [record],
        runner: { runPlugin, latestDescribe: () => DESCRIBE },
        ensureShellEnv: async () => ({}),
        send: () => {},
        openDecisions: { jobStore: { listJobs: t.listJobs }, jobPoller: t.poller, pushJobUpdate: t.pushJobUpdate },
      },
    });
    return { ...t, repo, events, runPlugin };
  }

  it("applies a card result's open decision with the card call's repo", async () => {
    const t = await scanWith(
      v1Plugin(),
      () => status([{ jobId: 'job-1', decision: DECISION }]),
      (repo) => [job('job-1', { repo })],
    );
    expect(t.runPlugin.mock.calls.map(([req]) => req)).toEqual([
      { pluginPath: PLUGIN, verb: 'status', viewId: 'summary', repoRealpath: t.repo },
    ]);
    expect(t.pushes).toEqual([{ type: 'decision', key: { pluginPath: PLUGIN, jobId: 'job-1' }, decision: DECISION }]);
    expect(t.submitJobCall).not.toHaveBeenCalled();
  });

  it('drops an entry for a job on a repo other than the card call', async () => {
    const t = await scanWith(
      v1Plugin(),
      () => status([{ jobId: 'job-1', decision: DECISION }]),
      () => [job('job-1', { repo: OTHER_REPO })],
    );
    expect(t.listJobs).toHaveBeenCalled();
    expect(t.pushJobUpdate).not.toHaveBeenCalled();
  });

  it('passes the stored version, so a plugin stored as version 0 is never read', async () => {
    const { protocolVersion: _v1, ...v0 } = v1Plugin();
    const t = await scanWith(
      v0,
      () => status([{ jobId: 'job-1', decision: DECISION }]),
      (repo) => [job('job-1', { repo })],
    );
    expect(t.listJobs).not.toHaveBeenCalled();
    expect(t.pushJobUpdate).not.toHaveBeenCalled();
  });

  it('still ends the scan when jobs.json cannot be read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await scanWith(
      v1Plugin(),
      () => status([{ jobId: 'job-1', decision: DECISION }]),
      (repo) => [job('job-1', { repo })],
      (fakes) => fakes.listJobs.mockRejectedValueOnce(new Error('EACCES')),
    );
    expect(t.events.at(-1)).toEqual({ type: 'scanFinished' });
    expect(t.pushJobUpdate).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});

describe('the plugins:openPage handler', () => {
  const PAGE_DESCRIBE = {
    contributions: [
      { kind: 'repo.page', id: 'detail', view: 'detail-view' },
      { kind: 'nav.page', id: 'home', view: 'home-view' },
    ],
  };

  function page(
    records: JobRecord[],
    result: PluginRunResult<unknown> | ((viewId: string | undefined) => PluginRunResult<unknown>),
    record: PluginRecord = v1Plugin(),
    describe: { contributions: unknown[] } = PAGE_DESCRIBE,
  ) {
    const t = setup(records);
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const runPlugin = vi.fn<OpenPageDeps['runner']['runPlugin']>(
      async (req) => (typeof result === 'function' ? result('viewId' in req ? req.viewId : undefined) : result) as PluginRunResult<never>,
    );
    registerPluginIpc({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      showOpenDialog: vi.fn(),
      registry: {} as never,
      listPlugins: () => [record],
      runner: { runPlugin, latestDescribe: () => describe as never, nextDescribe: vi.fn() },
      scannedRepos: { get: (realpath: string) => (realpath === REPO ? ({} as ScannedRepo) : undefined) },
      runningScan: () => null,
      pool: createPool(),
      lastFinishedScan: () => null,
      openDecisions: { jobStore: { listJobs: t.listJobs }, jobPoller: t.poller, pushJobUpdate: t.pushJobUpdate },
    });
    const open = (...args: unknown[]) => handlers.get(IPC_CHANNELS.pluginsOpenPage)!({}, ...args);
    return { ...t, open, runPlugin };
  }

  it("applies a repo.page result's open decision with the page's re-checked repo", async () => {
    const result = status([{ jobId: 'job-1', decision: DECISION }]);
    const t = page([job('job-1')], result);
    await expect(t.open(PLUGIN, 'detail', REPO)).resolves.toEqual(result);
    expect(t.pushes).toEqual([{ type: 'decision', key: { pluginPath: PLUGIN, jobId: 'job-1' }, decision: DECISION }]);
  });

  it('applies a nav.page result only to a job with no repo', async () => {
    const result = status([
      { jobId: 'job-1', decision: DECISION },
      { jobId: 'job-2', decision: DECISION },
    ]);
    const t = page([job('job-1'), job('job-2', { repo: null })], result);
    await t.open(PLUGIN, 'home');
    expect(t.pushes).toEqual([{ type: 'decision', key: { pluginPath: PLUGIN, jobId: 'job-2' }, decision: DECISION }]);
  });

  it('applies the open decision of a statusOnRefresh: false card result run while a repo.page opens', async () => {
    const describe = {
      contributions: [...PAGE_DESCRIBE.contributions, { kind: 'repo.card', id: 'card', view: 'card-view', statusOnRefresh: false }],
    };
    const t = page(
      [job('job-1')],
      (viewId) => (viewId === 'card-view' ? status([{ jobId: 'job-1', decision: DECISION }]) : status()),
      v1Plugin(),
      describe,
    );
    await t.open(PLUGIN, 'detail', REPO);
    expect(t.runPlugin.mock.calls.map(([req]) => ('viewId' in req ? req.viewId : undefined)).sort()).toEqual(['card-view', 'detail-view']);
    expect(t.pushes).toEqual([{ type: 'decision', key: { pluginPath: PLUGIN, jobId: 'job-1' }, decision: DECISION }]);
  });

  it.each([
    { name: 'repo.page', args: [PLUGIN, 'detail', REPO], records: [job('job-1')] },
    { name: 'nav.page', args: [PLUGIN, 'home'], records: [job('job-1', { repo: null })] },
  ])('passes the stored version, so a $name of a plugin stored as version 0 is never read', async ({ args, records }) => {
    const { protocolVersion: _v1, ...v0 } = v1Plugin();
    const t = page(records, status([{ jobId: 'job-1', decision: DECISION }]), v0);
    await t.open(...args);
    expect(t.runPlugin).toHaveBeenCalled();
    expect(t.listJobs).not.toHaveBeenCalled();
    expect(t.pushJobUpdate).not.toHaveBeenCalled();
  });

  it('reads nothing when the page is STALE or the call fails', async () => {
    const t = page([job('job-1')], { ok: false, kind: 'NEEDS_REVIEW', message: 'changed', stderr: '' });
    await t.open(PLUGIN, 'detail', OTHER_REPO);
    expect(t.runPlugin).not.toHaveBeenCalled();
    await t.open(PLUGIN, 'detail', REPO);
    expect(t.listJobs).not.toHaveBeenCalled();
    expect(t.pushJobUpdate).not.toHaveBeenCalled();
  });

  it('still returns the page result when jobs.json cannot be read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = status([{ jobId: 'job-1', decision: DECISION }]);
    const t = page([job('job-1')], result);
    t.listJobs.mockRejectedValueOnce(new Error('EACCES'));
    await expect(t.open(PLUGIN, 'detail', REPO)).resolves.toEqual(result);
    expect(t.pushJobUpdate).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
