import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createJobStore,
  HISTORY_LIMIT,
  HISTORY_TEXT_LIMIT,
  type EventBatch,
  type JobKey,
  type JobRecord,
  type JobState,
} from '../../src/main/persistence/jobStore';
import type { JobCall, JobCallContext } from '../../src/main/plugins/jobPool';
import {
  HIDDEN_POLL_MS,
  JobPoller,
  LOG_EVENTS_KEPT,
  messageBodyText,
  pluginHistoryEntries,
  VISIBLE_POLL_MS,
  type JobPollerDeps,
  type JobPollerUpdate,
} from '../../src/main/plugins/jobPoller';
import { createSettingsStore } from '../../src/main/persistence/settingsStore';
import { MANIFEST_FILE } from '../../src/main/plugins/pluginHash';
import { createPluginRegistry, type ResolvedDescribe } from '../../src/main/plugins/registry';
import type { JobHistoryEntry, PluginDecision, PluginDescribe, PluginJobEvent, PluginRecord, PluginRunResult } from '../../src/shared/types';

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
    /** Not a poller dependency: tests use it to change a state as a handler would. */
    setState: vi.fn(async (key: JobKey, state: JobState) => {
      const record = stored.get(k(key));
      if (record === undefined) return 'STALE' as const;
      record.state = state;
      return 'OK' as const;
    }),
    applyEventBatch: vi.fn(async (key: JobKey, { entries, ...fields }: EventBatch) => {
      const record = stored.get(k(key));
      if (record === undefined) return 'STALE' as const;
      Object.assign(record, fields, { history: { ...record.history, entries: [...record.history.entries, ...entries] } });
      return 'OK' as const;
    }),
  };
}

/** The batch of each `applyEventBatch` call, in call order. */
const batches = (memory: ReturnType<typeof memoryStore>): EventBatch[] => memory.applyEventBatch.mock.calls.map(([, batch]) => batch);

interface Setup {
  records?: JobRecord[];
  plugins?: PluginRecord[];
  respond?: Respond;
  jobStore?: JobPollerDeps['jobStore'];
  resolveDescribe?: JobPollerDeps['plugins']['resolveDescribe'];
  getStore?: JobPollerDeps['plugins']['getStore'];
  onJobEnded?: JobPollerDeps['onJobEnded'];
  now?: JobPollerDeps['now'];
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
    applyEventBatch: (key, batch) => track(() => store.applyEventBatch(key, batch)),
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
    ...(options.now === undefined ? {} : { now: options.now }),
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
    // One write for the first batch, holding only its kept log line; none for the second.
    expect(batches(t.memory)).toEqual([{ entries: [{ actor: 'plugin', pluginTime: '2026-01-01T00:00:00Z', kind: 'log', data: { text: 'line 1' } }] }]);
  });

  it('sets the record to waiting on a decision that ends its batch and stops polling', async () => {
    const decision = event(2, 'decision', { decision: { id: 'd1' } });
    const t = setup({ respond: () => ({ ok: true, value: [event(1), decision] }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    // The decision lacks the fields a question entry needs, so it adds none.
    expect(batches(t.memory)).toEqual([{ state: 'waiting', entries: [] }]);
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

      expect(batches(t.memory)).toEqual([
        { state: outcome, outcome, summary: 'All set', entries: [{ actor: 'app', at: expect.any(Number), kind: 'end', data: { outcome } }] },
      ]);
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

    expect(t.memory.applyEventBatch).not.toHaveBeenCalled();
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
    expect(t.memory.applyEventBatch).not.toHaveBeenCalled();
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
    t.memory.applyEventBatch.mockRejectedValueOnce(new Error('EIO'));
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

describe('History entries from each applied batch (ADR-0063 clauses 2, 5 and 7)', () => {
  const NOW = 1_767_000_000_000;
  const TIME = '2026-01-01T00:00:00Z';
  const DECISION = {
    type: 'decision',
    id: 'gate',
    title: 'Merge?',
    summary: 'Ready **now**.',
    options: [
      { id: 'merge', label: 'Merge' },
      { id: 'wait', label: 'Wait' },
    ],
    detail: { type: 'document', markdown: '# Detail' },
  };
  const message = (from: 'plugin' | 'user', body: unknown[]) => ({ id: `m-${from}`, from, time: TIME, body });
  const LOG_ENTRY = (seq: number) => ({ actor: 'plugin', pluginTime: TIME, kind: 'log', data: { text: `line ${seq}` } });
  const QUESTION_ENTRY = {
    actor: 'plugin',
    pluginTime: TIME,
    kind: 'question',
    data: { decisionId: 'gate', title: 'Merge?', options: DECISION.options, summary: 'Ready **now**.', detail: '# Detail' },
  };

  it('makes one write holding a log, a plugin message and a question entry in event order, and sets waiting', async () => {
    const body = [
      { type: 'document', markdown: 'Built **ok**.' },
      { type: 'table', columns: ['a'], rows: [['b']] },
      { type: 'code', text: 'npm test' },
    ];
    const events = [
      event(1, 'log'),
      event(2, 'progress'),
      event(3, 'message', { message: message('plugin', body) }),
      // The user's own reply: the message call already added its entry.
      event(4, 'message', { message: message('user', [{ type: 'document', markdown: 'mine' }]) }),
      event(5, 'decision', { decision: DECISION }),
    ];
    const t = setup({ now: () => NOW, respond: () => ({ ok: true, value: events }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(batches(t.memory)).toEqual([
      {
        state: 'waiting',
        entries: [
          LOG_ENTRY(1),
          { actor: 'plugin', pluginTime: TIME, kind: 'message', data: { text: 'Built **ok**.\n\nnpm test' } },
          QUESTION_ENTRY,
        ],
      },
    ]);
    expect(t.memory.stored.get(k(KEY))!.state).toBe('waiting');
  });

  it('puts the done outcome and summary and a trailing app end entry in the same one write', async () => {
    const events = [
      event(1, 'decision', { decision: DECISION }),
      event(2, 'log'),
      event(3, 'done', { outcome: 'failed', summary: 'Tests broke.' }),
    ];
    const t = setup({ now: () => NOW, respond: () => ({ ok: true, value: events }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    // The decision has a later event, so it was answered and writes no waiting.
    expect(batches(t.memory)).toEqual([
      {
        state: 'failed',
        outcome: 'failed',
        summary: 'Tests broke.',
        entries: [QUESTION_ENTRY, LOG_ENTRY(2), { actor: 'app', at: NOW, kind: 'end', data: { outcome: 'failed' } }],
      },
    ]);
  });

  it('adds no entry for a batch of progress events only, and writes no file for it', async () => {
    const t = setup({ respond: () => ({ ok: true, value: [event(1), event(2)] }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(batches(t.memory)).toEqual([{ entries: [] }]);
  });

  describe('after a restart, when the poll from seq 0 replays events the History already holds', () => {
    const LONG = 'x'.repeat(HISTORY_TEXT_LIMIT + 50);
    const YOU_MESSAGE = { actor: 'you', at: NOW, kind: 'message', data: { text: 'Built **ok**.' } };
    const PLUGIN_MESSAGE = { actor: 'plugin', pluginTime: TIME, kind: 'message', data: { text: 'Built **ok**.' } };
    const pluginMessage = (seq: number) => event(seq, 'message', { message: message('plugin', [{ type: 'document', markdown: 'Built **ok**.' }]) });
    const logs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
    const cases: { name: string; stored: unknown[]; dropped?: number; events: PluginJobEvent[]; added: unknown[] }[] = [
      {
        name: 'a History at its cap gets only the lines printed after its last entry, not the dropped ones',
        stored: logs(3, HISTORY_LIMIT + 2).map(LOG_ENTRY),
        dropped: 2,
        events: logs(1, HISTORY_LIMIT + 4).map((seq) => event(seq, 'log')),
        added: [LOG_ENTRY(HISTORY_LIMIT + 3), LOG_ENTRY(HISTORY_LIMIT + 4)],
      },
      {
        name: 'a question kept past the cap still lines up with its replay',
        stored: [QUESTION_ENTRY, LOG_ENTRY(4)],
        dropped: 2,
        events: [event(1, 'decision', { decision: DECISION }), event(2, 'log'), event(3, 'log'), event(4, 'log'), event(5, 'log')],
        added: [LOG_ENTRY(5)],
      },
      {
        name: 'dropped plugin messages are not added back',
        stored: [LOG_ENTRY(3)],
        dropped: 2,
        events: [pluginMessage(1), pluginMessage(2), event(3, 'log'), pluginMessage(4)],
        added: [PLUGIN_MESSAGE],
      },
      {
        name: 'a dropped line printed again after the stored ones is added',
        stored: [LOG_ENTRY(2)],
        dropped: 1,
        events: [event(1, 'log'), event(2, 'log'), event(3, 'log', { line: 'line 1' })],
        added: [LOG_ENTRY(1)],
      },
      {
        name: 'a stored line printed again counts as new when the dropped count cannot cover the skipped lines',
        stored: [LOG_ENTRY(2)],
        dropped: 1,
        events: [event(1, 'log'), event(2, 'log'), event(3, 'log', { line: 'line 2' })],
        added: [LOG_ENTRY(2)],
      },
      {
        name: 'a stored line older than a dropped one fits no position, so every entry is added',
        stored: [LOG_ENTRY(1), LOG_ENTRY(3)],
        dropped: 1,
        events: [event(1, 'log'), event(2, 'log'), event(3, 'log')],
        added: [LOG_ENTRY(1), LOG_ENTRY(2), LOG_ENTRY(3)],
      },
      {
        name: 'a replayed question before the stored line is never counted as dropped, so every entry is added',
        stored: [LOG_ENTRY(3)],
        dropped: 2,
        events: [event(1, 'log'), event(2, 'decision', { decision: DECISION }), event(3, 'log'), event(4, 'log')],
        added: [LOG_ENTRY(1), QUESTION_ENTRY, LOG_ENTRY(3), LOG_ENTRY(4)],
      },
      {
        name: 'a replayed question after the stored line is still added as new',
        stored: [LOG_ENTRY(3)],
        dropped: 2,
        events: [event(1, 'log'), event(2, 'log'), event(3, 'log'), event(4, 'decision', { decision: DECISION }), event(5, 'log')],
        added: [QUESTION_ENTRY, LOG_ENTRY(5)],
      },
      {
        name: 'a replay whose question differs from the stored one adds every entry',
        stored: [QUESTION_ENTRY, LOG_ENTRY(2)],
        dropped: 1,
        events: [event(1, 'log'), event(2, 'log')],
        added: [LOG_ENTRY(1), LOG_ENTRY(2)],
      },
      {
        name: 'a line after a stored question tail is new even when the dropped count could cover it',
        stored: [QUESTION_ENTRY],
        dropped: 5,
        events: [event(1, 'log'), event(2, 'log'), event(3, 'decision', { decision: DECISION }), event(4, 'log')],
        added: [LOG_ENTRY(4)],
      },
      {
        name: 'a line after a stored log tail is new even when the dropped count could cover it',
        stored: [LOG_ENTRY(3)],
        dropped: 5,
        events: [event(1, 'log'), event(2, 'log'), event(3, 'log'), event(4, 'log')],
        added: [LOG_ENTRY(4)],
      },
      {
        name: 'a line after a stored message tail is new even when the dropped count could cover it',
        stored: [PLUGIN_MESSAGE],
        dropped: 5,
        events: [event(1, 'log'), pluginMessage(2), event(3, 'log')],
        added: [LOG_ENTRY(3)],
      },
      { name: 'an empty History gets every entry', stored: [], events: [event(1, 'log'), event(2, 'log')], added: [LOG_ENTRY(1), LOG_ENTRY(2)] },
      { name: 'entries already held add nothing', stored: [LOG_ENTRY(1), LOG_ENTRY(2)], events: [event(1, 'log'), event(2, 'log')], added: [] },
      {
        name: 'only the events printed since are added',
        stored: [LOG_ENTRY(1)],
        events: [event(1, 'log'), event(2, 'log'), event(3, 'log')],
        added: [LOG_ENTRY(2), LOG_ENTRY(3)],
      },
      {
        name: 'a line printed again after the stored one is added once',
        stored: [LOG_ENTRY(1)],
        events: [event(1, 'log'), event(2, 'log', { line: 'line 1' })],
        added: [LOG_ENTRY(1)],
      },
      {
        name: 'a stored line cut to the text limit matches its long replay',
        stored: [{ actor: 'plugin', pluginTime: TIME, kind: 'log', data: { text: LONG.slice(0, HISTORY_TEXT_LIMIT) } }],
        events: [event(1, 'log', { line: LONG })],
        added: [],
      },
      {
        name: 'the same text with another plugin time is added',
        stored: [LOG_ENTRY(1)],
        events: [event(1, 'log', { time: '2026-01-01T00:00:09Z' })],
        added: [{ ...LOG_ENTRY(1), pluginTime: '2026-01-01T00:00:09Z' }],
      },
      { name: 'a stored user message does not hide a plugin message', stored: [YOU_MESSAGE], events: [pluginMessage(1)], added: [PLUGIN_MESSAGE] },
      { name: 'a held plugin message adds nothing', stored: [PLUGIN_MESSAGE], events: [pluginMessage(1)], added: [] },
    ];

    it.each(cases)('$name', async ({ stored, dropped = 0, events, added }) => {
      const record = { ...job('job-1', 'running'), history: { entries: stored as JobHistoryEntry[], dropped } };
      const t = setup({ records: [record], respond: () => ({ ok: true, value: events }) });
      await t.poller.start();
      await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
      expect(t.calls()[0]).toMatchObject({ verb: 'events', after: 0 });
      expect(batches(t.memory)).toEqual([{ entries: added }]);
    });

    it('matches only on the poll from seq 0: a later poll adds a repeated line', async () => {
      const t = setup({ respond: (call) => ({ ok: true, value: 'after' in call && call.after === 0 ? [event(1, 'log')] : [event(2, 'log', { line: 'line 1' })] }) });
      await t.poller.start();
      await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 2);
      expect(batches(t.memory)).toEqual([{ entries: [LOG_ENTRY(1)] }, { entries: [LOG_ENTRY(1)] }]);
    });

    it('adds no second question entry when the left-behind decision is read again after an answer', async () => {
      const record = { ...job('job-1', 'waiting'), history: { entries: [LOG_ENTRY(1), QUESTION_ENTRY] as JobHistoryEntry[], dropped: 0 } };
      const replay = [event(1, 'log'), event(2, 'decision', { decision: DECISION })];
      const t = setup({ records: [record], respond: () => ({ ok: true, value: replay }) });
      await t.poller.start();
      t.poller.setOpenDecision(KEY, DECISION as unknown as PluginDecision);
      expect(await t.poller.readAnsweredSeq(KEY)).toBeNull();
      await t.memory.setState(KEY, 'running');
      await t.poller.resume(KEY);
      await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

      expect(batches(t.memory)).toEqual([{ entries: [] }]);
      expect(t.memory.stored.get(k(KEY))!.history.entries).toEqual([LOG_ENTRY(1), QUESTION_ENTRY]);
      expect(t.memory.stored.get(k(KEY))!.state).toBe('running');
    });
  });

  describe('with the real jobStore', () => {
    let userDataDir: string;

    beforeEach(() => {
      userDataDir = mkdtempSync(path.join(os.tmpdir(), 'job-poller-history-'));
    });

    afterEach(() => {
      rmSync(userDataDir, { recursive: true, force: true });
    });

    it('makes exactly one jobStore write per applied batch, for a decision that sets waiting and for a done', async () => {
      writeFileSync(path.join(userDataDir, 'jobs.json'), JSON.stringify([job('job-1', 'running'), job('job-2', 'running')]));
      const store = createJobStore({ userDataDir });
      const writes = (['startJob', 'setState', 'setStateIfActive', 'setDone', 'appendHistory', 'applyEventBatch', 'markOpened'] as const).map(
        (name) => [name, vi.spyOn(store, name)] as const,
      );
      const byJob: Record<string, PluginJobEvent[]> = {
        'job-1': [event(1, 'log', {}, 'job-1'), event(2, 'decision', { decision: DECISION }, 'job-1')],
        'job-2': [event(1, 'progress', {}, 'job-2'), event(2, 'done', { outcome: 'done', summary: 'Shipped.' }, 'job-2')],
      };
      const t = setup({
        jobStore: store,
        now: () => NOW,
        respond: (call) => ({ ok: true, value: ('jobId' in call && byJob[call.jobId]) || [] }),
      });
      await t.poller.start();
      await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
      await t.waitForIdle();

      expect(Object.fromEntries(writes.map(([name, spy]) => [name, spy.mock.calls.length]))).toEqual({
        startJob: 0,
        setState: 0,
        setStateIfActive: 0,
        setDone: 0,
        appendHistory: 0,
        applyEventBatch: 2,
        markOpened: 0,
      });
      const stored = await store.listJobs();
      expect(stored.find((record) => record.jobId === 'job-1')).toMatchObject({
        state: 'waiting',
        history: { entries: [LOG_ENTRY(1), QUESTION_ENTRY], dropped: 0 },
      });
      expect(stored.find((record) => record.jobId === 'job-2')).toMatchObject({
        state: 'done',
        outcome: 'done',
        summary: 'Shipped.',
        history: { entries: [{ actor: 'app', at: NOW, kind: 'end', data: { outcome: 'done' } }], dropped: 0 },
      });
    });

    it('writes no file for a batch of progress events only', async () => {
      const file = path.join(userDataDir, 'jobs.json');
      writeFileSync(file, JSON.stringify([job('job-1', 'running')]));
      const before = readFileSync(file);
      const store = createJobStore({ userDataDir });
      const t = setup({ jobStore: store, respond: () => ({ ok: true, value: [event(1), event(2)] }) });
      await t.poller.start();
      await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
      await t.waitForIdle();

      expect(t.updates).toMatchObject([{ type: 'events', state: 'running' }]);
      expect(readFileSync(file).equals(before)).toBe(true);
    });

    it('writes no state and appends no entry for a batch that fails the schema check', async () => {
      const file = path.join(userDataDir, 'jobs.json');
      writeFileSync(file, JSON.stringify([job('job-1', 'running')]));
      const before = readFileSync(file);
      const store = createJobStore({ userDataDir });
      const apply = vi.spyOn(store, 'applyEventBatch');
      const t = setup({ jobStore: store, respond: () => ({ ok: false, kind: 'SCHEMA', message: 'Line 1: bad', stderr: '' }) });
      await t.poller.start();
      await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
      await t.waitForIdle();

      expect(apply).not.toHaveBeenCalled();
      expect(readFileSync(file).equals(before)).toBe(true);
    });
  });
});

describe('pluginHistoryEntries', () => {
  const TIME = '2026-01-01T00:00:00Z';

  it('skips events missing the fields an entry needs, and options that are not id and label text', () => {
    expect(
      pluginHistoryEntries([
        event(1, 'log', { line: 7 }),
        event(2, 'decision', { decision: { id: 'd', title: 'T', options: [] } }),
        event(3, 'message', { message: 'not a message' }),
        event(4, 'decision', { decision: { id: 'd', title: 'T', summary: 'S', options: [{ id: 'a', label: 'A' }, { id: 'b' }, 'c'] } }),
        event(5, 'message', { message: { from: 'plugin' } }),
      ]),
    ).toEqual([
      // No detail becomes empty text.
      { actor: 'plugin', pluginTime: TIME, kind: 'question', data: { decisionId: 'd', title: 'T', options: [{ id: 'a', label: 'A' }], summary: 'S', detail: '' } },
      { actor: 'plugin', pluginTime: TIME, kind: 'message', data: { text: '' } },
    ]);
  });
});

describe('messageBodyText', () => {
  it('joins the text of each primitive that has some, in body order', () => {
    expect(
      messageBodyText([
        { type: 'badge', label: 'ok', tone: 'success' },
        { type: 'stats', items: [{ label: 'a', value: '1' }] },
        { type: 'diff', text: '+a' },
        { type: 'decision', title: 'Go?' },
        { type: 'progress', phase: 'build' },
      ]),
    ).toBe('ok\n\n+a\n\nGo?\n\nbuild');
  });

  it('gives empty text for a body that is not a list', () => {
    expect(messageBodyText(undefined)).toBe('');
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
    // jobs.json gets the outcome and summary only, never the next steps.
    expect(batches(t.memory)).toEqual([
      { state: 'done', outcome: 'done', summary: 'Built', entries: [{ actor: 'app', at: expect.any(Number), kind: 'end', data: { outcome: 'done' } }] },
    ]);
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
    expect(t.memory.applyEventBatch).not.toHaveBeenCalled();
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
    expect(batches(t.memory)).toMatchObject([{ state: 'done', outcome: 'done', summary: 'Built' }]);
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

// ADR-0068 clause 2: list item targets in a message body get the same checks as next steps.
describe('message list item targets', () => {
  const ROWS_DESCRIBE: PluginDescribe = {
    contributions: [{ kind: 'repo.page', id: 'detail' }],
    actions: [
      { id: 'build', label: 'Build', scope: 'repo' },
      { id: 'sync-all', label: 'Sync all', scope: 'none' },
    ],
  };
  const resolveDescribe = (): ResolvedDescribe => ({ ok: true, describe: ROWS_DESCRIBE });
  const repoJob = (): JobRecord => ({ ...job('job-1', 'running'), repo: '/repos/a' });
  const rows = (...targets: unknown[]) => ({
    type: 'list',
    groups: [{ items: [{ title: 'Plain' }, ...targets.map((target) => ({ title: 'Row', target }))] }],
  });
  const messageWith = (...body: unknown[]) =>
    event(2, 'message', { message: { id: 'm1', from: 'plugin', time: '2026-12-06T10:00:00Z', body } });

  it.each([
    ['a repo job', repoJob(), 'build'],
    ['a no-repo job', job('job-1', 'running'), 'sync-all'],
  ])('passes a message whose rows are backed at the place of %s', async (_case, record, run) => {
    const message = messageWith({ type: 'document', markdown: 'Rows' }, rows({ page: 'detail' }, { run }));
    const t = setup({ records: [record], resolveDescribe, respond: () => ({ ok: true, value: [event(1), message] }) });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.updates).toEqual([expect.objectContaining({ type: 'events', events: [event(1), message] })]);
    expect(t.poller.getEvents(KEY).at(-1)).toEqual(message);
  });

  it.each([
    ['a repo job', repoJob(), { run: 'sync-all' }, 'run "sync-all" has scope "none", but this place needs "repo"'],
    ['a no-repo job', job('job-1', 'running'), { run: 'build' }, 'run "build" has scope "repo", but this place needs "none"'],
    ['a repo job', repoJob(), { run: 'deploy' }, 'run "deploy" names no declared action'],
    ['a repo job', repoJob(), { page: 'detail', input: { task: 't-1' } }, 'input "task" is not an input of page "detail"'],
  ])('treats the whole batch of %s as a SCHEMA failure for a row target %j', async (_case, record, target, problem) => {
    const t = setup({
      records: [record],
      resolveDescribe,
      respond: () => ({ ok: true, value: [event(1, 'log'), messageWith({ type: 'badge', label: 'x' }, rows({ page: 'detail' }, target))] }),
    });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.updates).toEqual([
      {
        type: 'error',
        key: KEY,
        error: { ok: false, kind: 'SCHEMA', message: `Event 2: /message/body/1/groups/0/items/2/target: ${problem}`, stderr: '' },
      },
    ]);
    expect(t.poller.getEvents(KEY)).toEqual([]);
    expect(t.memory.applyEventBatch).not.toHaveBeenCalled();
  });

  it('takes the row targets off a message when the app holds no describe, and keeps the rows', async () => {
    const message = messageWith({ type: 'document', markdown: 'Rows' }, rows({ run: 'deploy' }, { page: 'detail' }));
    const t = setup({
      records: [repoJob()],
      resolveDescribe: () => ({ ok: false, kind: 'STALE', message: 'none' }),
      respond: () => ({ ok: true, value: [event(1, 'log'), message] }),
    });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    const stripped = messageWith(
      { type: 'document', markdown: 'Rows' },
      { type: 'list', groups: [{ items: [{ title: 'Plain' }, { title: 'Row' }, { title: 'Row' }] }] },
    );
    expect(t.updates).toEqual([expect.objectContaining({ type: 'events', events: [event(1, 'log'), stripped] })]);
    expect(t.poller.getEvents(KEY).at(-1)).toEqual(stripped);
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
    t.memory.applyEventBatch.mockResolvedValueOnce('STALE');
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.updates).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops polling a key once jobStore reports it STALE on the done write', async () => {
    const t = setup({ respond: () => ({ ok: true, value: [event(1, 'done', { outcome: 'done', summary: '' })] }) });
    t.memory.applyEventBatch.mockResolvedValueOnce('STALE');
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
    expect(t.memory.applyEventBatch).not.toHaveBeenCalled();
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
