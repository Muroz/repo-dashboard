// How the job poller reads a batch of `events` that holds a decision the user
// has already answered, as after a restart, when the poller reads from seq 0,
// and how it reports a job that ends. Every dependency is an in-memory stub and
// the clock is fake, so no plugin runs.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyPush,
  initialJobsState,
  isFinishedState,
  jobKey,
  jobsLoaded,
  latestOpenDecisionId,
  showsDecisionCancel,
  type JobsState,
} from '../../../renderer/store/jobsStore';
import type { PluginDecision, PluginJobEvent, PluginRecord, PluginRunResult } from '../../../shared/types';
import type { EventBatch, JobKey, JobRecord, JobState } from '../../persistence/jobStore';
import type { JobCall } from '../jobPool';
import { HIDDEN_POLL_MS, JobPoller, type JobPollerDeps, type JobPollerUpdate } from '../jobPoller';

const PLUGIN = '/plugins/flows';
const REPO = '/code/app';
const KEY: JobKey = { pluginPath: PLUGIN, jobId: 'job-1' };
const RECORD: PluginRecord = { path: PLUGIN, kind: 'executable', enabled: true, approvedHashes: { command: 'c1' }, protocolVersion: 1 };
const DECISION: PluginDecision = {
  type: 'decision',
  id: 'merge-gate',
  title: 'Merge the branch?',
  summary: 'Ready to merge.',
  options: [
    { id: 'merge', label: 'Merge' },
    { id: 'discard', label: 'Discard' },
  ],
};

const EVENT_TIME = '2026-12-20T10:00:00Z';
const APP_NOW = '2026-12-20T10:00:30Z';

const event = (seq: number, kind: PluginJobEvent['kind'], extra: Record<string, unknown> = {}): PluginJobEvent => ({
  seq,
  time: EVENT_TIME,
  jobId: KEY.jobId,
  kind,
  ...(kind === 'log' ? { line: `line ${seq}` } : {}),
  ...(kind === 'decision' ? { decision: DECISION } : {}),
  ...extra,
});
const DONE = (seq: number) => event(seq, 'done', { outcome: 'done', summary: 'Merged into main.' });

const FAILED: PluginRunResult<unknown> = { ok: false, kind: 'TIMEOUT', message: 'timed out', stderr: '' };

function setup(state: JobState, events: () => PluginJobEvent[] | 'fail') {
  const record: JobRecord = { ...KEY, actionId: 'merge', input: {}, repo: REPO, startedAt: '2026-12-20T09:00:00.000Z', state, history: { entries: [], dropped: 0 }, lastOpenedAt: null };
  const jobStore = {
    listJobs: vi.fn(async () => [{ ...record }]),
    getJob: vi.fn(async () => ({ ...record })),
    // Stands in for the answer and cancel handlers' own state write.
    setState: vi.fn(async (_key: JobKey, next: JobState) => {
      record.state = next;
      return 'OK' as const;
    }),
    applyEventBatch: vi.fn(async (_key: JobKey, batch: EventBatch) => {
      const { entries: _entries, ...fields } = batch;
      Object.assign(record, fields);
      return 'OK' as const;
    }),
  };
  const calls: JobCall[] = [];
  const submitJobCall = vi.fn(async (_plugin: PluginRecord, call: JobCall): Promise<PluginRunResult<unknown>> => {
    calls.push(call);
    const value = events();
    return value === 'fail' ? FAILED : { ok: true, value };
  });
  const updates: JobPollerUpdate[] = [];
  const onJobEnded = vi.fn<NonNullable<JobPollerDeps['onJobEnded']>>();
  const poller = new JobPoller({
    jobPool: { submitJobCall } as unknown as JobPollerDeps['jobPool'],
    jobStore,
    plugins: {
      getStore: () => ({ get: () => ({ plugins: [RECORD] }), updatePlugin: vi.fn() }),
      resolveDescribe: () => ({ ok: true, describe: { contributions: [] } }),
    } as unknown as JobPollerDeps['plugins'],
    onUpdate: (update) => updates.push(update),
    onJobEnded,
  });
  return { poller, record, jobStore, calls, updates, onJobEnded };
}

/** The poller's writes that set `waiting`. */
const waitingWrites = (jobStore: ReturnType<typeof setup>['jobStore']) =>
  jobStore.applyEventBatch.mock.calls.filter(([, batch]) => batch.state === 'waiting');

/** An `events` stub that serves `replies` in turn, then empty batches. */
const queued = (...replies: readonly (readonly PluginJobEvent[] | 'fail')[]) => {
  const queue = replies.map((reply) => (reply === 'fail' ? reply : [...reply]));
  return () => queue.shift() ?? [];
};

/**
 * What the answer or cancel handler does for a recovered decision: read the
 * job's events, then, once the plugin accepted the call, store the new state
 * and resume.
 */
async function answerRecovered(t: ReturnType<typeof setup>, state: JobState = 'running') {
  expect(await t.poller.readAnsweredSeq(KEY)).toBeNull();
  await t.jobStore.setState(KEY, state);
  await t.poller.resume(KEY);
}

const READ = { verb: 'events', jobId: 'job-1', after: 0 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  // The app's clock. Plugin event times never count, so rows may set them
  // far from it.
  vi.setSystemTime(APP_NOW);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('a decision with a later event in the same batch', () => {
  it('counts as answered: the poller reads on to done, stores its outcome and never writes waiting', async () => {
    const batch = [event(1, 'log'), event(2, 'decision'), DONE(3)];
    const t = setup('running', () => batch);
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.record).toMatchObject({ state: 'done', outcome: 'done', summary: 'Merged into main.' });
    expect(t.updates).toEqual([{ type: 'events', key: KEY, events: batch, state: 'done' }]);
    expect(t.poller.getEvents(KEY)).toEqual(batch);
    expect(waitingWrites(t.jobStore)).toEqual([]);
    // A finished job is not polled again.
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 4);
    expect(t.calls).toHaveLength(1);
  });

  it('keeps the job running and polling when a log follows the decision', async () => {
    const t = setup('running', () => [event(1, 'decision'), event(2, 'log')]);
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.record.state).toBe('running');
    // The batch's one write sets no state.
    expect(t.jobStore.applyEventBatch.mock.calls.map(([, batch]) => batch.state)).toEqual([undefined]);
    expect(t.updates).toEqual([{ type: 'events', key: KEY, events: [event(1, 'decision'), event(2, 'log')], state: 'running' }]);

    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls).toEqual([
      { verb: 'events', jobId: 'job-1', after: 0 },
      { verb: 'events', jobId: 'job-1', after: 2 },
    ]);
  });

  it('still stops at the last decision when it has no later event', async () => {
    const t = setup('running', () => [event(1, 'decision', { decision: { ...DECISION, id: 'first' } }), event(2, 'log'), event(3, 'decision')]);
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(waitingWrites(t.jobStore)).toHaveLength(1);
    expect(t.record.state).toBe('waiting');
    expect(t.poller.latestDecision(KEY)).toEqual(DECISION);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 4);
    expect(t.calls).toHaveLength(1);
  });

  it('drops events that come after done', async () => {
    const t = setup('running', () => [event(1, 'decision'), DONE(2), event(3, 'log')]);
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.record.state).toBe('done');
    expect(t.poller.getEvents(KEY).map((e) => e.seq)).toEqual([1, 2]);
  });
});

describe('after a restart', () => {
  it('finishes a job answered from a recovered decision, and the renderer store disables the decision', async () => {
    // The read before the answer, then the first poll after it.
    const t = setup('waiting', queued([event(1, 'log'), event(2, 'decision')], [event(1, 'log'), event(2, 'decision'), DONE(3)]));
    // Launch: a waiting job is not polled, and `status` recovery hands the
    // poller the open decision.
    await t.poller.start();
    expect(t.poller.setOpenDecision(KEY, DECISION)).toBe(true);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.calls).toEqual([]);

    let store: JobsState = jobsLoaded(initialJobsState, [{ ...t.record }]);
    store = applyPush(store, { type: 'decision', key: KEY, decision: DECISION });
    expect(latestOpenDecisionId(store, KEY)).toBe('merge-gate');

    await answerRecovered(t);
    store = applyPush(store, { type: 'state', key: KEY, state: 'running' });
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.calls).toEqual([READ, READ]);
    expect(t.record).toMatchObject({ state: 'done', outcome: 'done', summary: 'Merged into main.' });
    expect(t.jobStore.setState.mock.calls).toEqual([[KEY, 'running']]);
    expect(t.poller.latestDecision(KEY)).toBeNull();

    for (const update of t.updates) store = applyPush(store, update);
    const entry = store.jobs.get(jobKey(KEY))!;
    expect(isFinishedState(entry.job.state)).toBe(true);
    expect(entry.job).toMatchObject({ outcome: 'done', summary: 'Merged into main.' });
    // DecisionBlock locks its buttons when the decision is not the open one.
    expect(latestOpenDecisionId(store, KEY)).toBeNull();
    expect(showsDecisionCancel(store, KEY, 'merge-gate')).toBe(false);
  });

  const A = (seq: number, time: string = EVENT_TIME) => event(seq, 'decision', { time });
  const other = (seq: number) => event(seq, 'decision', { decision: { ...DECISION, id: 'next' } });

  // `seen` is what the read before the answer returns, `batch` the first poll
  // after it. A decision with the answered id and a seq at or below the
  // newest one `seen` holds is answered; a higher seq is the job asking again.
  // Event times sit far from the app's clock in some rows and never count.
  it.each([
    { name: 'batch ends at the answered decision', seen: [event(1, 'log'), A(2)], batch: [event(1, 'log'), A(2)], state: 'running' },
    { name: 'batch is only the answered decision', seen: [A(1)], batch: [A(1)], state: 'running' },
    { name: 'a cancel, batch ends at the left decision', after: 'cancelling', seen: [A(1)], batch: [A(1)], state: 'cancelling' },
    { name: 'a new decision ends the batch', seen: [A(1)], batch: [A(1), event(2, 'log'), other(3)], state: 'waiting' },
    { name: 'an earlier round, then the answered one', seen: [A(1), event(2, 'log'), A(3)], batch: [A(1), event(2, 'log'), A(3)], state: 'running' },
    { name: 'an earlier round, the answered one, then a new decision', seen: [A(1), event(2, 'log'), A(3)], batch: [A(1), event(2, 'log'), A(3), other(4)], state: 'waiting' },
    { name: 'then done', seen: [A(1)], batch: [A(1), DONE(2)], state: 'done' },
    { name: 'the same id asked again ends the batch', seen: [A(1)], batch: [A(1), event(2, 'log'), A(3)], state: 'waiting' },
    { name: 'the same id asked again right after', seen: [A(1)], batch: [A(1), A(2)], state: 'waiting' },
    { name: 'the same id asked again, then a log', seen: [A(1)], batch: [A(1), A(2), event(3, 'log')], state: 'running' },
    { name: 'the same id asked again, then done', seen: [A(1)], batch: [A(1), A(2), DONE(3)], state: 'done' },
    { name: 'plugin clock far ahead of the app clock', seen: [A(1, '2099-01-01T00:00:00Z')], batch: [A(1, '2099-01-01T00:00:00Z')], state: 'running' },
    {
      name: 'plugin clock far ahead, the same id asked again',
      seen: [A(1, '2099-01-01T00:00:00Z')],
      batch: [A(1, '2099-01-01T00:00:00Z'), A(2, '2099-01-01T00:00:05Z')],
      state: 'waiting',
    },
    {
      name: 'plugin clock far behind, the same id asked again',
      seen: [A(1, '1990-01-01T00:00:00Z')],
      batch: [A(1, '1990-01-01T00:00:00Z'), A(2, '1990-01-01T00:00:05Z')],
      state: 'waiting',
    },
    { name: 'a time that does not parse', seen: [A(1, 'not a time')], batch: [A(1, 'not a time')], state: 'running' },
    // The read keeps only this job's events, so another job's seq can't raise the answered seq.
    { name: 'the read also holds another job', seen: [A(1), { ...A(5), jobId: 'job-2' }], batch: [A(1), event(2, 'log'), A(3)], state: 'waiting' },
    // No event for the decision, so nothing counts as answered.
    { name: 'the read holds no event for the decision', seen: [event(1, 'log')], batch: [event(1, 'log'), A(2)], state: 'waiting' },
  ] as const)('answer, then $name', async ({ seen, batch, state, ...row }) => {
    const t = setup('waiting', queued(seen, batch));
    await t.poller.start();
    expect(t.poller.setOpenDecision(KEY, DECISION)).toBe(true);
    await answerRecovered(t, 'after' in row ? row.after : 'running');
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 3);

    expect(t.record.state).toBe(state);
    expect(waitingWrites(t.jobStore)).toHaveLength(state === 'waiting' ? 1 : 0);
    expect(t.calls.slice(0, 2)).toEqual([READ, READ]);
    // A job still polled asks for events above the batch next.
    const polled = state === 'running' || state === 'cancelling';
    expect(t.calls.length > 2).toBe(polled);
    if (polled) expect(t.calls[2]).toEqual({ verb: 'events', jobId: 'job-1', after: batch.at(-1)!.seq });
    expect(t.poller.getEvents(KEY)).toEqual(batch);
  });

  // The answered seq lasts across polls that don't reach it, and across a
  // batch whose state write throws, and goes once a batch reaches it.
  it.each([
    { name: 'an empty poll, then the decision', polls: [[], [A(1)]], state: 'running', waiting: 0 },
    { name: 'a failed poll, then the decision', polls: ['fail', [A(1)]], state: 'running', waiting: 0 },
    { name: 'the decision, then a log and the same id again', polls: [[A(1)], [event(2, 'log'), A(3)]], state: 'waiting', waiting: 1 },
    { name: 'the done write throws once, then the decision alone', throws: true, polls: [[A(1), DONE(2)], [A(1)]], state: 'running', waiting: 0 },
    // The one waiting write is the attempt that throws.
    { name: 'the waiting write throws once, then the decision alone', throws: true, polls: [[A(1), event(2, 'log'), other(3)], [A(1)]], state: 'running', waiting: 1 },
  ] as const)('answer, then $name', async ({ polls, state, waiting, ...row }) => {
    const t = setup('waiting', queued([A(1)], ...polls));
    await t.poller.start();
    expect(t.poller.setOpenDecision(KEY, DECISION)).toBe(true);
    await answerRecovered(t);
    if ('throws' in row) t.jobStore.applyEventBatch.mockRejectedValueOnce(new Error('disk full'));
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * (polls.length + 2));

    expect(t.record.state).toBe(state);
    expect(waitingWrites(t.jobStore)).toHaveLength(waiting);
    // The read, then the polls. A waiting job stops after the poll that read its decision.
    expect(t.calls).toHaveLength(1 + (state === 'waiting' ? polls.length : polls.length + 2));
  });

  it.each([
    { name: 'resume runs while the record is still waiting', stale: false },
    { name: 'resume finds the record stale', stale: true },
  ])('treats the recovered decision as open when $name', async ({ stale }) => {
    const t = setup('waiting', queued([A(1)], [A(1)]));
    await t.poller.start();
    expect(t.poller.setOpenDecision(KEY, DECISION)).toBe(true);
    expect(await t.poller.readAnsweredSeq(KEY)).toBeNull();
    if (stale) t.jobStore.getJob.mockResolvedValueOnce('STALE' as never);
    await t.poller.resume(KEY);
    // The record turns running some other way, and polling starts.
    await t.jobStore.setState(KEY, 'running');
    await t.poller.onPluginEnabled(PLUGIN);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 3);

    expect(t.record.state).toBe('waiting');
    expect(waitingWrites(t.jobStore)).toHaveLength(1);
    expect(t.calls).toHaveLength(2);
  });

  it('treats a decision that ends the batch as open when the job left no recovered decision', async () => {
    const t = setup('waiting', () => [event(1, 'log'), event(2, 'decision')]);
    await t.poller.start();
    expect(await t.poller.readAnsweredSeq(KEY)).toBeNull();
    await t.jobStore.setState(KEY, 'running');
    await t.poller.resume(KEY);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 3);

    expect(t.record.state).toBe('waiting');
    // No recovered decision, so the read asked for nothing.
    expect(t.calls).toEqual([READ]);
  });

  it('returns a failed read and notes nothing, so a later answer still reads first', async () => {
    const t = setup('waiting', queued('fail', [A(1)], [A(1)]));
    await t.poller.start();
    expect(t.poller.setOpenDecision(KEY, DECISION)).toBe(true);
    expect(await t.poller.readAnsweredSeq(KEY)).toEqual(FAILED);
    expect(t.poller.latestDecision(KEY)).toEqual(DECISION);

    await answerRecovered(t);
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.record.state).toBe('running');
    expect(t.calls).toEqual([READ, READ, READ]);
  });
});

describe('onJobEnded', () => {
  it('is told the job and its repo once, after the done write and its update', async () => {
    const t = setup('running', () => [DONE(1)]);
    t.onJobEnded.mockImplementation(() => {
      expect(t.record.state).toBe('done');
      expect(t.updates).toHaveLength(1);
    });
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);

    expect(t.onJobEnded.mock.calls).toEqual([[{ key: KEY, repo: REPO }]]);
  });

  it.each(['done', 'failed', 'cancelled'] as const)('is told once when the job ends %s', async (outcome) => {
    const t = setup('running', () => [event(1, 'done', { outcome, summary: 'Ended.' })]);
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 3);

    expect(t.record).toMatchObject({ state: outcome, outcome, summary: 'Ended.' });
    expect(t.onJobEnded.mock.calls).toEqual([[{ key: KEY, repo: REPO }]]);
  });

  it('is not told about a decision or a running job', async () => {
    const t = setup('running', () => [event(1, 'log'), event(2, 'decision')]);
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.onJobEnded).not.toHaveBeenCalled();
  });

  it('is not told when the done write finds the record gone', async () => {
    const t = setup('running', () => [DONE(1)]);
    t.jobStore.applyEventBatch.mockResolvedValueOnce('STALE' as never);
    await t.poller.start();
    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS);
    expect(t.onJobEnded).not.toHaveBeenCalled();
  });

  it('logs a throw and leaves the job finished and unpolled', async () => {
    const t = setup('running', () => [DONE(1)]);
    t.onJobEnded.mockImplementation(() => {
      throw new Error('boom');
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await t.poller.start();
      await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 3);
      expect(error).toHaveBeenCalledWith('Could not run the card views of a finished job', expect.objectContaining({ message: 'boom' }));
      expect(t.record.state).toBe('done');
      expect(t.calls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      error.mockRestore();
    }
  });
});
