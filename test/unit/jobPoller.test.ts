import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createJobStore, type JobKey, type JobRecord, type JobState } from '../../src/main/persistence/jobStore';
import type { JobCall, JobCallContext } from '../../src/main/plugins/jobPool';
import {
  HIDDEN_POLL_MS,
  JobPoller,
  LOG_EVENTS_KEPT,
  VISIBLE_POLL_MS,
  type JobPollerDeps,
  type JobPollerUpdate,
} from '../../src/main/plugins/jobPoller';
import { createSettingsStore } from '../../src/main/persistence/settingsStore';
import { MANIFEST_FILE } from '../../src/main/plugins/pluginHash';
import { createPluginRegistry, type ResolvedDescribe } from '../../src/main/plugins/registry';
import type { PluginDescribe, PluginJobEvent, PluginRecord, PluginRunResult } from '../../src/shared/types';

// Approving a plugin starts loading the login shell; these tests need no shell.
vi.mock('../../src/main/plugins/shellEnv', () => ({
  ensureShellEnv: vi.fn(async () => ({})),
  getLoadedShellEnv: vi.fn(() => null),
}));

const PLUGIN = '/plugins/one';
const OTHER = '/plugins/two';
const DESCRIBE: PluginDescribe = { contributions: [] };

const plugin = (pluginPath: string, changes: Partial<PluginRecord> = {}): PluginRecord => ({
  path: pluginPath,
  kind: 'executable',
  enabled: true,
  approvedHashes: { command: 'abc' },
  protocolVersion: 1,
  ...changes,
});

const job = (jobId: string, state: JobState, pluginPath = PLUGIN): JobRecord => ({
  pluginPath,
  jobId,
  actionId: 'act',
  input: {},
  repo: null,
  startedAt: '2026-01-01T00:00:00.000Z',
  state,
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
});

const keyOf = (record: JobKey): JobKey => ({ pluginPath: record.pluginPath, jobId: record.jobId });
const k = (key: JobKey): string => `${key.pluginPath}\n${key.jobId}`;

const event = (seq: number, kind: PluginJobEvent['kind'] = 'progress', extra: Record<string, unknown> = {}, jobId = 'job-1'): PluginJobEvent => ({
  seq,
  time: '2026-01-01T00:00:00Z',
  jobId,
  kind,
  ...(kind === 'progress' ? { phase: 'work' } : {}),
  ...(kind === 'log' ? { line: `line ${seq}` } : {}),
  ...extra,
});

type Respond = (call: JobCall) => PluginRunResult<unknown> | Promise<PluginRunResult<unknown>>;

/** An in-memory jobStore, so every step is a microtask the fake clock can flush. */
function memoryStore(records: JobRecord[]) {
  const stored = new Map(records.map((record) => [k(record), { ...record }]));
  return {
    stored,
    listJobs: vi.fn(async () => [...stored.values()].map((record) => ({ ...record }))),
    getJob: vi.fn(async (key: JobKey) => {
      const record = stored.get(k(key));
      return record === undefined ? ('STALE' as const) : { ...record };
    }),
    setState: vi.fn(async (key: JobKey, state: JobState) => {
      const record = stored.get(k(key));
      if (record === undefined) return 'STALE' as const;
      record.state = state;
      return 'OK' as const;
    }),
    setDone: vi.fn(async (key: JobKey, state: JobState, outcome: string, summary: string) => {
      const record = stored.get(k(key));
      if (record === undefined) return 'STALE' as const;
      Object.assign(record, { state, outcome, summary });
      return 'OK' as const;
    }),
  };
}

interface Setup {
  records?: JobRecord[];
  plugins?: PluginRecord[];
  respond?: Respond;
  jobStore?: JobPollerDeps['jobStore'];
  resolveDescribe?: JobPollerDeps['plugins']['resolveDescribe'];
  getStore?: JobPollerDeps['plugins']['getStore'];
  onJobEnded?: JobPollerDeps['onJobEnded'];
}

function setup(options: Setup = {}) {
  const memory = memoryStore(options.records ?? [job('job-1', 'running')]);
  const plugins = options.plugins ?? [plugin(PLUGIN), plugin(OTHER)];
  let respond: Respond = options.respond ?? (() => ({ ok: true, value: [] }));

  // Counts every jobStore and job pool call that has not settled, so a test
  // can wait for real file reads to finish without guessing how long they take.
  let inFlight = 0;
  let idleWaiters: (() => void)[] = [];
  const track = <T>(work: () => Promise<T>): Promise<T> => {
    inFlight += 1;
    return work().finally(() => {
      inFlight -= 1;
      if (inFlight > 0) return;
      const waiters = idleWaiters;
      idleWaiters = [];
      for (const resolve of waiters) resolve();
    });
  };
  const store = options.jobStore ?? memory;
  const jobStore: JobPollerDeps['jobStore'] = {
    listJobs: () => track(() => store.listJobs()),
    getJob: (key) => track(() => store.getJob(key)),
    setState: (key, state) => track(() => store.setState(key, state)),
    setDone: (key, state, outcome, summary) => track(() => store.setDone(key, state, outcome, summary)),
  };

  const made: JobCall[] = [];
  const callWaiters: { match: (call: JobCall) => boolean; from: number; resolve: (call: JobCall) => void }[] = [];
  const submitJobCall = vi.fn((_record: PluginRecord, call: JobCall, _context: JobCallContext) => {
    const index = made.push(call) - 1;
    for (const waiter of [...callWaiters]) {
      if (index < waiter.from || !waiter.match(call)) continue;
      callWaiters.splice(callWaiters.indexOf(waiter), 1);
      waiter.resolve(call);
    }
    return track(async () => respond(call));
  });
  /** Resolves with the first job call at or after index `from` that `match` accepts. */
  const waitForCall = (match: (call: JobCall) => boolean, from = 0): Promise<JobCall> => {
    const earlier = made.slice(from).find(match);
    if (earlier !== undefined) return Promise.resolve(earlier);
    return new Promise((resolve) => callWaiters.push({ match, from, resolve }));
  };
  /**
   * Resolves once no jobStore or job pool call is in flight, and none starts
   * while the poller's pending promise callbacks run.
   */
  const waitForIdle = async (): Promise<void> => {
    for (;;) {
      if (inFlight > 0) await new Promise<void>((resolve) => idleWaiters.push(resolve));
      // After its last call settles, a tick still needs promise callbacks to
      // reschedule its timer, and one may start another call. A setImmediate
      // callback runs only after every pending promise callback has run.
      await new Promise((resolve) => setImmediate(resolve));
      if (inFlight === 0) return;
    }
  };

  const settings = { get: () => ({ plugins }), updatePlugin: vi.fn() };
  const resolveDescribe = options.resolveDescribe ?? ((): ResolvedDescribe => ({ ok: true, describe: DESCRIBE }));
  const updates: JobPollerUpdate[] = [];
  const poller = new JobPoller({
    jobPool: { submitJobCall } as unknown as JobPollerDeps['jobPool'],
    jobStore,
    plugins: { getStore: options.getStore ?? (() => settings), resolveDescribe } as unknown as JobPollerDeps['plugins'],
    onUpdate: (update) => updates.push(update),
    ...(options.onJobEnded === undefined ? {} : { onJobEnded: options.onJobEnded }),
  });
  const calls = (jobId?: string) =>
    submitJobCall.mock.calls.map(([, call]) => call).filter((call) => jobId === undefined || ('jobId' in call && call.jobId === jobId));
  return {
    poller,
    memory,
    plugins,
    settings,
    submitJobCall,
    updates,
    calls,
    waitForCall,
    waitForIdle,
    setRespond: (next: Respond) => (respond = next),
  };
}

const KEY: JobKey = { pluginPath: PLUGIN, jobId: 'job-1' };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('poll intervals (ADR-0057 clause 9)', () => {
  it('defines 1 s while visible and 15 s otherwise', () => {
    expect(VISIBLE_POLL_MS).toBe(1000);
    expect(HIDDEN_POLL_MS).toBe(15000);
  });

  it('polls a running job every 15 s while it is not visible', async () => {
    const t = setup();
    await t.poller.start();

    // A new set that leaves this job hidden doesn't restart its wait.
    await vi.advanceTimersByTimeAsync(10_000);
    await t.poller.setVisibleJobs([]);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS - 10_000 - 1);
    expect(t.calls()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.calls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls()).toHaveLength(2);
  });

  it('polls a visible job every 1 s, and every 15 s again once it leaves the visible set', async () => {
    const t = setup();
    await t.poller.start();
    await t.poller.setVisibleJobs([KEY]);

    await vi.advanceTimersByTimeAsync(3 * VISIBLE_POLL_MS);
    expect(t.calls()).toHaveLength(3);

    await t.poller.setVisibleJobs([]);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS - 1);
    expect(t.calls()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.calls()).toHaveLength(4);
  });

  it('ignores a visible key that is not in jobs.json, even once a job with that key appears', async () => {
    const t = setup();
    await t.poller.start();
    const later: JobKey = { pluginPath: PLUGIN, jobId: 'job-2' };
    await t.poller.setVisibleJobs([later]);

    t.memory.stored.set(k(later), job('job-2', 'running'));
    await t.poller.resume(later);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS - 1);
    expect(t.calls('job-2')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.calls('job-2')).toHaveLength(1);
  });

  it('keeps only the latest visible set when two calls overlap', async () => {
    const t = setup();
    await t.poller.start();
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    const realList = t.memory.listJobs.getMockImplementation()!;
    t.memory.listJobs.mockImplementationOnce(async () => {
      await slow;
      return realList();
    });

    const first = t.poller.setVisibleJobs([KEY]);
    await t.poller.setVisibleJobs([]);
    release();
    await first;

    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS - 1);
    expect(t.calls()).toHaveLength(0);
  });

  it('applies a visibility change made during a poll once that poll ends', async () => {
    let release!: (result: PluginRunResult<unknown>) => void;
    const t = setup({ respond: () => new Promise((resolve) => (release = resolve)) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls()).toHaveLength(1);

    await t.poller.setVisibleJobs([KEY]);
    // No second poll starts while the first still runs.
    await vi.advanceTimersByTimeAsync(VISIBLE_POLL_MS);
    expect(t.calls()).toHaveLength(1);

    t.setRespond(() => ({ ok: true, value: [] }));
    release({ ok: true, value: [] });
    await vi.advanceTimersByTimeAsync(VISIBLE_POLL_MS);
    expect(t.calls()).toHaveLength(2);
  });
});

describe('each poll', () => {
  it('asks for events after 0, then after the highest seq applied, with the plugin and its latest describe', async () => {
    const t = setup({ respond: () => ({ ok: true, value: [event(1), event(2), event(3)] }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    t.setRespond(() => ({ ok: true, value: [] }));
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.calls()).toEqual([
      { verb: 'events', jobId: 'job-1', after: 0 },
      { verb: 'events', jobId: 'job-1', after: 3 },
    ]);
    const [record, , context] = t.submitJobCall.mock.calls[0]!;
    expect(record).toEqual(plugin(PLUGIN));
    expect(context).toEqual({ store: t.settings, describe: DESCRIBE });
  });

  it("drops events at or below the highest applied seq and events for another job (ADR-0057 clause 16)", async () => {
    const t = setup({
      respond: () => ({ ok: true, value: [event(1, 'log'), event(2, 'progress', {}, 'job-9'), event(1), event(3)] }),
    });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.poller.getEvents(KEY).map((e) => e.seq)).toEqual([1, 3]);
    expect(t.updates).toEqual([{ type: 'events', key: KEY, events: [event(1, 'log'), event(3)], state: 'running' }]);

    // A plugin that ignores --after sends old lines again; none applies.
    t.setRespond(() => ({ ok: true, value: [event(2), event(3)] }));
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls().at(-1)).toEqual({ verb: 'events', jobId: 'job-1', after: 3 });
    expect(t.poller.getEvents(KEY).map((e) => e.seq)).toEqual([1, 3]);
    expect(t.updates).toHaveLength(1);
    expect(t.memory.setState).not.toHaveBeenCalled();
  });

  it('sets the record to waiting on a decision that ends its batch and stops polling', async () => {
    const decision = event(2, 'decision', { decision: { id: 'd1' } });
    const t = setup({ respond: () => ({ ok: true, value: [event(1), decision] }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.memory.setState).toHaveBeenCalledWith(KEY, 'waiting');
    expect(t.memory.stored.get(k(KEY))!.state).toBe('waiting');
    expect(t.updates).toEqual([{ type: 'events', key: KEY, events: [event(1), decision], state: 'waiting' }]);
    expect(t.poller.getEvents(KEY).map((e) => e.seq)).toEqual([1, 2]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.calls()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['done', 'failed', 'cancelled'] as const)(
    'sets the record to %s from a done event, saves its outcome and summary, and stops polling',
    async (outcome) => {
      const done = event(1, 'done', { outcome, summary: 'All set' });
      const t = setup({ records: [job('job-1', 'cancelling')], respond: () => ({ ok: true, value: [done] }) });
      await t.poller.start();
      await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

      expect(t.memory.setDone).toHaveBeenCalledWith(KEY, outcome, outcome, 'All set');
      expect(t.memory.stored.get(k(KEY))).toMatchObject({ state: outcome, outcome, summary: 'All set' });
      expect(t.updates).toEqual([{ type: 'events', key: KEY, events: [done], state: outcome }]);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(t.calls()).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('stops without writing when a done event carries an outcome the schema does not allow', async () => {
    const t = setup({ respond: () => ({ ok: true, value: [event(1, 'done', { outcome: 'odd', summary: 'x' })] }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.memory.setDone).not.toHaveBeenCalled();
    expect(t.memory.stored.get(k(KEY))!.state).toBe('running');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { kind: 'TIMEOUT', message: 'The plugin ran longer than 10000 ms.' },
    { kind: 'SCHEMA', message: 'Line 2: bad' },
  ] as const)('changes no state on a $kind error, emits it and polls again at the next interval', async ({ kind, message }) => {
    const error = { ok: false, kind, message, stderr: '' } as const;
    const t = setup({ respond: () => error });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.updates).toEqual([{ type: 'error', key: KEY, error }]);
    expect(t.memory.setState).not.toHaveBeenCalled();
    expect(t.memory.setDone).not.toHaveBeenCalled();
    expect(t.memory.stored.get(k(KEY))!.state).toBe('running');

    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls()).toEqual([
      { verb: 'events', jobId: 'job-1', after: 0 },
      { verb: 'events', jobId: 'job-1', after: 0 },
    ]);
  });

  it('polls again at the next interval when a jobStore read fails', async () => {
    const t = setup();
    t.memory.getJob.mockRejectedValueOnce(new Error('EIO'));
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls()).toHaveLength(1);
  });

  it('keeps no event from a poll whose state write throws, and fetches them again at the next interval', async () => {
    const decision = event(2, 'decision', { decision: {} });
    const t = setup({ respond: () => ({ ok: true, value: [event(1), decision] }) });
    t.memory.setState.mockRejectedValueOnce(new Error('EIO'));
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.poller.getEvents(KEY)).toEqual([]);
    expect(t.updates).toEqual([]);

    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls().map((call) => ('after' in call ? call.after : -1))).toEqual([0, 0]);
    expect(t.memory.stored.get(k(KEY))!.state).toBe('waiting');
    expect(t.poller.getEvents(KEY)).toEqual([event(1), decision]);
  });

  it('keeps every non-log event and the last 200 log events of a job', async () => {
    const events: PluginJobEvent[] = [];
    for (let seq = 1; seq <= 250; seq++) events.push(event(seq, seq % 50 === 0 ? 'progress' : 'log'));
    const t = setup({ respond: () => ({ ok: true, value: events }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    const kept = t.poller.getEvents(KEY);
    const logs = kept.filter((e) => e.kind === 'log');
    expect(LOG_EVENTS_KEPT).toBe(200);
    expect(logs).toHaveLength(200);
    expect(logs[0]!.seq).toBe(46);
    expect(logs.at(-1)!.seq).toBe(249);
    expect(kept.filter((e) => e.kind === 'progress').map((e) => e.seq)).toEqual([50, 100, 150, 200, 250]);
    // Order stays as the plugin sent it.
    expect(kept.map((e) => e.seq)).toEqual([...kept.map((e) => e.seq)].sort((a, b) => a - b));
  });
});

// ADR-0061 clause 4: next steps are checked against the latest describe at the job's place.
describe('done next steps', () => {
  const STEPS_DESCRIBE: PluginDescribe = {
    contributions: [{ kind: 'repo.page', id: 'detail' }],
    actions: [
      { id: 'build', label: 'Build', scope: 'repo' },
      { id: 'sync-all', label: 'Sync all', scope: 'none' },
    ],
  };
  const resolveDescribe = (): ResolvedDescribe => ({ ok: true, describe: STEPS_DESCRIBE });
  const repoJob = (): JobRecord => ({ ...job('job-1', 'running'), repo: '/repos/a' });
  const doneWith = (nextSteps: unknown[]) => event(2, 'done', { outcome: 'done', summary: 'Built', nextSteps });
  const stepTo = (run: string) => ({ label: 'Next', target: { run } });

  it.each([
    ['a repo job', repoJob(), 'build'],
    ['a no-repo job', job('job-1', 'running'), 'sync-all'],
  ])('passes the next steps of %s to the renderer with the done event', async (_case, record, run) => {
    const done = doneWith([stepTo(run), { label: 'Open', target: { page: 'detail' } }]);
    const onJobEnded = vi.fn();
    const t = setup({ records: [record], resolveDescribe, onJobEnded, respond: () => ({ ok: true, value: [event(1), done] }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.updates).toEqual([{ type: 'events', key: KEY, events: [event(1), done], state: 'done' }]);
    expect(t.poller.getEvents(KEY).at(-1)).toEqual(done);
    // jobs.json gets the outcome and summary only.
    expect(t.memory.setDone).toHaveBeenCalledWith(KEY, 'done', 'done', 'Built');
    expect(onJobEnded).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a repo job', 'sync-all', repoJob(), 'run names no action with repo scope in the latest describe'],
    ['a no-repo job', 'build', job('job-1', 'running'), 'run names no action with no-repo scope in the latest describe'],
    ['a repo job', 'deploy', repoJob(), 'run names no action with repo scope in the latest describe'],
  ])('treats the whole batch of %s as a SCHEMA failure for a next step to %s', async (_case, run, record, why) => {
    const onJobEnded = vi.fn();
    const t = setup({
      records: [record],
      resolveDescribe,
      onJobEnded,
      respond: () => ({ ok: true, value: [event(1, 'log'), doneWith([{ label: 'Open', target: { page: 'detail' } }, stepTo(run)])] }),
    });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.updates).toEqual([
      { type: 'error', key: KEY, error: { ok: false, kind: 'SCHEMA', message: `Event 2: /nextSteps/1/target/${why}`, stderr: '' } },
    ]);
    expect(t.poller.getEvents(KEY)).toEqual([]);
    expect(t.memory.setState).not.toHaveBeenCalled();
    expect(t.memory.setDone).not.toHaveBeenCalled();
    expect(t.memory.stored.get(k(KEY))!.state).toBe('running');
    expect(onJobEnded).not.toHaveBeenCalled();

    // As for any invalid events output, the next poll asks for the same events again.
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls().map((call) => ('after' in call ? call.after : -1))).toEqual([0, 0]);
  });

  it.each([
    ['a repo job', repoJob()],
    ['a no-repo job', job('job-1', 'running')],
  ])('ends %s resumed with no describe and passes on its done event without next steps', async (_case, record) => {
    const onJobEnded = vi.fn();
    const t = setup({
      records: [record],
      resolveDescribe: () => ({ ok: false, kind: 'STALE', message: 'none' }),
      onJobEnded,
      respond: () => ({ ok: true, value: [event(1, 'log'), doneWith([stepTo('sync-all'), stepTo('deploy')])] }),
    });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    const done = event(2, 'done', { outcome: 'done', summary: 'Built' });
    expect(t.updates).toEqual([{ type: 'events', key: KEY, events: [event(1, 'log'), done], state: 'done' }]);
    expect(t.poller.getEvents(KEY).at(-1)).not.toHaveProperty('nextSteps');
    expect(t.memory.setDone).toHaveBeenCalledWith(KEY, 'done', 'done', 'Built');
    expect(onJobEnded).toHaveBeenCalledTimes(1);
    // The job ended, so no poll follows.
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls()).toHaveLength(1);
  });

  it('applies a done event with no next steps when the app holds no describe', async () => {
    const done = event(1, 'done', { outcome: 'done', summary: 'Built' });
    const t = setup({ resolveDescribe: () => ({ ok: false, kind: 'STALE', message: 'none' }), respond: () => ({ ok: true, value: [done] }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.updates).toEqual([{ type: 'events', key: KEY, events: [done], state: 'done' }]);
  });
});

describe('stopping and resuming', () => {
  it('stops polling a key once jobStore reports it STALE before the call', async () => {
    const t = setup();
    await t.poller.start();
    t.memory.stored.delete(k(KEY));
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.calls()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops polling a key once jobStore reports it STALE on the state write', async () => {
    const t = setup({ respond: () => ({ ok: true, value: [event(1, 'decision', { decision: {} })] }) });
    t.memory.setState.mockResolvedValueOnce('STALE');
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.updates).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops polling a key once jobStore reports it STALE on the done write', async () => {
    const t = setup({ respond: () => ({ ok: true, value: [event(1, 'done', { outcome: 'done', summary: '' })] }) });
    t.memory.setDone.mockResolvedValueOnce('STALE');
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.updates).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { name: 'unchanged, with progress', during: 'none', events: [event(1)], state: 'running', polledAgain: true },
    { name: 'set to cancelling, with progress', during: 'cancelling', events: [event(1)], state: 'cancelling', polledAgain: true },
    { name: 'set to cancelling, with a decision', during: 'cancelling', events: [event(1, 'decision', { decision: {} })], state: 'waiting', polledAgain: false },
    { name: 'removed, with progress', during: 'removed', events: [event(1)], state: null, polledAgain: false },
  ] as const)('reads the record again after the call: $name', async ({ during, events, state, polledAgain }) => {
    const t = setup();
    t.setRespond(() => {
      if (during === 'cancelling') t.memory.stored.get(k(KEY))!.state = 'cancelling';
      if (during === 'removed') t.memory.stored.delete(k(KEY));
      return { ok: true, value: [...events] };
    });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.updates).toEqual(state === null ? [] : [{ type: 'events', key: KEY, events, state }]);
    if (state !== null) expect(t.memory.stored.get(k(KEY))!.state).toBe(state);
    expect(vi.getTimerCount()).toBe(polledAgain ? 1 : 0);
  });

  it('spawns nothing and stops when the record has left running or cancelling by the time it is polled', async () => {
    const t = setup();
    await t.poller.start();
    t.memory.stored.get(k(KEY))!.state = 'waiting';
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.calls()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { name: 'a waiting job set to running', state: 'running' },
    { name: 'a waiting job set to cancelling', state: 'cancelling' },
  ] as const)('polls $name and then resumed again, after the last applied seq', async ({ state }) => {
    const t = setup({ respond: () => ({ ok: true, value: [event(1), event(2, 'decision', { decision: {} })] }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.memory.stored.get(k(KEY))!.state).toBe('waiting');

    // Resuming a waiting job does nothing.
    await t.poller.resume(KEY);
    expect(vi.getTimerCount()).toBe(0);

    t.setRespond(() => ({ ok: true, value: [] }));
    await t.memory.setState(KEY, state);
    await t.poller.resume(KEY);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls()).toEqual([
      { verb: 'events', jobId: 'job-1', after: 0 },
      { verb: 'events', jobId: 'job-1', after: 2 },
    ]);
  });

  it.each(['waiting', 'done', 'failed', 'cancelled'] as const)('does nothing when resuming a %s job', async (state) => {
    const t = setup({ records: [job('job-1', state)] });
    await t.poller.resume(KEY);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.calls()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does nothing when resuming a key that is not in jobs.json', async () => {
    const t = setup();
    await t.poller.resume({ pluginPath: PLUGIN, jobId: 'missing' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not start a second timer chain when resuming a job it already polls', async () => {
    const t = setup();
    await t.poller.start();
    await t.poller.resume(KEY);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('clears every timer on stop, drops a result that arrives after it and resumes nothing', async () => {
    let release!: (result: PluginRunResult<unknown>) => void;
    const t = setup({
      records: [job('job-1', 'running'), job('job-2', 'running')],
      respond: (call) =>
        'jobId' in call && call.jobId === 'job-1' ? new Promise((resolve) => (release = resolve)) : { ok: true, value: [] },
    });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    t.poller.stop();
    expect(vi.getTimerCount()).toBe(0);
    release({ ok: true, value: [event(1)] });
    await vi.advanceTimersByTimeAsync(60_000);
    await t.poller.resume(KEY);

    expect(t.updates).toEqual([]);
    expect(t.poller.getEvents(KEY)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('plugin checks', () => {
  it.each([
    { name: 'no plugin is enabled', plugins: [plugin(PLUGIN, { enabled: false })] },
    { name: 'only a version 0 plugin is enabled', plugins: [plugin(PLUGIN, { protocolVersion: 0 })] },
    { name: 'the plugin has no stored version', plugins: [(({ protocolVersion: _v, ...rest }) => rest)(plugin(PLUGIN))] },
    { name: 'the plugin is not approved', plugins: [plugin(PLUGIN, { approvedHashes: null })] },
    { name: 'the plugin is not stored', plugins: [] },
  ])('starts no timer when $name', async ({ plugins }) => {
    const t = setup({ plugins, records: [job('job-1', 'running'), job('job-2', 'cancelling')] });
    await t.poller.start();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.calls()).toHaveLength(0);
  });

  it('at launch polls only running and cancelling jobs: none for waiting, done or cancelled ones in 60 s', async () => {
    const t = setup({ records: [job('job-w', 'waiting'), job('job-d', 'done'), job('job-c', 'cancelled')] });
    await t.poller.start();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.calls()).toHaveLength(0);
  });

  it('at launch polls running and cancelling jobs of enabled version 1 plugins', async () => {
    const t = setup({
      plugins: [plugin(PLUGIN), plugin(OTHER, { enabled: false })],
      records: [job('job-r', 'running'), job('job-c', 'cancelling'), job('job-x', 'running', OTHER)],
    });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls().map((call) => ('jobId' in call ? call.jobId : '')).sort()).toEqual(['job-c', 'job-r']);
  });

  it('spawns nothing and stops when the plugin was disabled in settings, for example by a hash change, before the tick', async () => {
    const t = setup();
    await t.poller.start();
    t.plugins[0]!.enabled = false;
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.calls()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops polling every job of a plugin whose call returns NEEDS_REVIEW, and emits the error", async () => {
    const error = { ok: false, kind: 'NEEDS_REVIEW', message: 'changed', stderr: '' } as const;
    const t = setup({
      records: [job('job-1', 'running'), job('job-2', 'running'), job('job-3', 'running', OTHER)],
      respond: (call) => ('jobId' in call && call.jobId === 'job-1' ? error : { ok: true, value: [] }),
    });
    await t.poller.start();
    await t.poller.setVisibleJobs([KEY]);
    await vi.advanceTimersByTimeAsync(VISIBLE_POLL_MS);
    expect(t.updates).toEqual([{ type: 'error', key: KEY, error }]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.calls('job-1')).toHaveLength(1);
    expect(t.calls('job-2')).toHaveLength(0);
    expect(t.calls('job-3').length).toBeGreaterThan(0);
  });
});

describe('disabling and approving a plugin (ADR-0057 clause 12)', () => {
  let base: string;
  let userDataDir: string;

  beforeEach(() => {
    base = mkdtempSync(path.join(os.tmpdir(), 'job-poller-'));
    userDataDir = path.join(base, 'userData');
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('stops all its jobs before the next tick with no cancel and the same jobs.json bytes, then resumes them on approval', async () => {
    const records = [
      job('job-r', 'running'),
      job('job-c', 'cancelling'),
      job('job-w', 'waiting'),
      job('job-o', 'running', OTHER),
    ];
    mkdirSync(userDataDir, { recursive: true });
    const file = path.join(userDataDir, 'jobs.json');
    writeFileSync(file, JSON.stringify(records));
    const before = readFileSync(file);
    const firstEvents: Record<string, PluginJobEvent[]> = {
      'job-r': [event(1, 'progress', {}, 'job-r'), event(2, 'progress', {}, 'job-r')],
      'job-c': [event(5, 'progress', {}, 'job-c')],
    };
    const t = setup({
      jobStore: createJobStore({ userDataDir }),
      respond: (call) => ({ ok: true, value: ('jobId' in call && firstEvents[call.jobId]) || [] }),
    });
    const isEventsFor = (jobId: string) => (call: JobCall) => call.verb === 'events' && call.jobId === jobId;
    const since = (from: number) => t.calls().slice(from).sort((a, b) => ('jobId' in a && 'jobId' in b ? a.jobId.localeCompare(b.jobId) : 0));
    await t.poller.start();
    expect(vi.getTimerCount()).toBe(3);

    // One poll of every job first, so the resumed polls have a seq to ask after.
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    await Promise.all(['job-r', 'job-c', 'job-o'].map((jobId) => t.waitForCall(isEventsFor(jobId))));
    await t.waitForIdle();
    t.setRespond(() => ({ ok: true, value: [] }));
    expect(vi.getTimerCount()).toBe(3);
    const afterFirst = t.calls().length;
    // job-r waits the 1 s interval and job-c the 15 s one (ADR-0057 clause 9).
    await t.poller.setVisibleJobs([{ pluginPath: PLUGIN, jobId: 'job-r' }]);

    t.plugins[0]!.enabled = false;
    t.poller.onPluginDisabled(PLUGIN);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    await t.waitForCall(isEventsFor('job-o'), afterFirst);
    await t.waitForIdle();

    expect(since(afterFirst)).toEqual([{ verb: 'events', jobId: 'job-o', after: 0 }]);
    expect(vi.getTimerCount()).toBe(1);
    expect(t.submitJobCall.mock.calls.every(([, call]) => call.verb === 'events')).toBe(true);
    expect(readFileSync(file).equals(before)).toBe(true);

    // Hidden again, so each resumed job polls once in the next 15 s.
    await t.poller.setVisibleJobs([]);
    t.plugins[0]!.enabled = true;
    await t.poller.onPluginEnabled(PLUGIN);
    expect(vi.getTimerCount()).toBe(3);
    const afterApproval = t.calls().length;
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    await Promise.all(['job-r', 'job-c', 'job-o'].map((jobId) => t.waitForCall(isEventsFor(jobId), afterApproval)));
    await t.waitForIdle();

    expect(since(afterApproval)).toEqual([
      { verb: 'events', jobId: 'job-c', after: 5 },
      { verb: 'events', jobId: 'job-o', after: 0 },
      { verb: 'events', jobId: 'job-r', after: 2 },
    ]);
    expect(t.submitJobCall.mock.calls.every(([, call]) => call.verb === 'events')).toBe(true);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it('drops the result of a call that was running when the plugin was disabled', async () => {
    let release!: (result: PluginRunResult<unknown>) => void;
    const t = setup({ respond: () => new Promise((resolve) => (release = resolve)) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls()).toHaveLength(1);

    t.poller.onPluginDisabled(PLUGIN);
    release({ ok: true, value: [event(1, 'done', { outcome: 'done', summary: 'x' })] });
    await vi.advanceTimersByTimeAsync(60_000);

    expect(t.updates).toEqual([]);
    expect(t.memory.setDone).not.toHaveBeenCalled();
    expect(t.poller.getEvents(KEY)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the describe each poll sends', () => {
  let base: string;

  beforeEach(() => {
    base = mkdtempSync(path.join(os.tmpdir(), 'job-poller-describe-'));
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('polls a job whose plugin has only the describe the user approved this session, and sends that describe', async () => {
    const folder = path.join(base, 'plugin');
    mkdirSync(folder);
    const manifest = {
      ...JSON.parse(readFileSync(path.join(import.meta.dirname, '../../protocol/examples/example-plugin/dashboard-plugin.json'), 'utf8')),
      command: 'plugin.mjs',
    };
    writeFileSync(path.join(folder, MANIFEST_FILE), JSON.stringify(manifest));
    writeFileSync(path.join(folder, 'plugin.mjs'), '');
    const store = createSettingsStore({ userDataDir: path.join(base, 'userData'), homeDir: base });
    await store.load();
    // No runner: the registry has no latest describe to prefer.
    const registry = createPluginRegistry({ getStore: () => store });
    await store.addPlugin({ path: folder, kind: 'folder' });
    const review = await registry.getReview(folder);
    if (review.stage !== 'review') throw new Error(`expected a review, got ${review.stage}`);
    await expect(registry.approve(folder, review.hashes)).resolves.toEqual({ ok: true });

    const t = setup({
      records: [job('job-1', 'running', folder)],
      getStore: () => store,
      resolveDescribe: registry.resolveDescribe,
    });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls()).toEqual([{ verb: 'events', jobId: 'job-1', after: 0 }]);
    const [record, , context] = t.submitJobCall.mock.calls[0]!;
    expect(record).toMatchObject({ path: folder, enabled: true, protocolVersion: 1 });
    expect(context.describe).toMatchObject({ actions: manifest.actions, settingsFields: manifest.settingsFields });
  });

  it('still polls, with no describe, when the plugin has none this session', async () => {
    const t = setup({ resolveDescribe: () => ({ ok: false, kind: 'STALE', message: 'No describe this session.' }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls()).toEqual([{ verb: 'events', jobId: 'job-1', after: 0 }]);
    expect(t.submitJobCall.mock.calls[0]![2]).toEqual({ store: t.settings, describe: null });
  });
});
