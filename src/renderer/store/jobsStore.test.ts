// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { createElement, Fragment, useSyncExternalStore, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  JobCallReply,
  PluginDecision,
  PluginJobEvent,
  PluginJobRecord,
  PluginJobState,
  PluginJobUpdate,
  PluginJobsApi,
} from '../../shared/types';
import { selectJobList } from '../selectors/jobList';
import {
  answerFailureFor,
  answerSent,
  applyPush,
  cancelSent,
  createJobsStore,
  initialJobsState,
  isAnswered,
  isAnswerPending,
  jobKey,
  jobMarkedOpened,
  jobsLoaded,
  JobsStoreProvider,
  latestOpenDecisionId,
  LOG_EVENTS_KEPT,
  runReplied,
  showsDecisionCancel,
  useReportVisibleJob,
  type JobEntry,
  type JobPush,
  type JobsStore,
} from './jobsStore';
import { initialPluginState, setContributions, type PluginState } from './pluginStore';

afterEach(cleanup);

const PLUGIN = '/plugins/alpha';
const OTHER_PLUGIN = '/plugins/beta';
const REPO = '/code/app';

const record = (overrides: Partial<PluginJobRecord> = {}): PluginJobRecord => ({
  pluginPath: PLUGIN,
  jobId: 'job-1',
  actionId: 'build',
  input: {},
  repo: REPO,
  startedAt: '2026-12-01T10:00:00.000Z',
  state: 'running',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
  ...overrides,
});

const event = (seq: number, kind: PluginJobEvent['kind'] = 'progress', extra: Record<string, unknown> = {}): PluginJobEvent => ({
  seq,
  time: '2026-12-01T10:00:01.000Z',
  jobId: 'job-1',
  kind,
  ...extra,
});

const KEY = { pluginPath: PLUGIN, jobId: 'job-1' };
const STALE: JobCallReply = { ok: false, kind: 'STALE', message: 'stale' };

function fakeApi(records: PluginJobRecord[] = []) {
  let listener: ((update: PluginJobUpdate) => void) | undefined;
  const unsubscribe = vi.fn();
  const api = {
    listJobs: vi.fn(async () => records),
    setVisibleJobs: vi.fn(async () => undefined),
    onJobUpdate: vi.fn((next: (update: PluginJobUpdate) => void) => {
      listener = next;
      return unsubscribe;
    }),
  } satisfies Pick<PluginJobsApi, 'listJobs' | 'onJobUpdate' | 'setVisibleJobs'>;
  const push = (update: JobPush) => listener?.(update);
  return { api, push, unsubscribe };
}

const flush = () => act(async () => {});

describe('filling the store', () => {
  it('fills from listJobs after it starts listening for pushes', async () => {
    const { api } = fakeApi([record(), record({ jobId: 'job-2', repo: null })]);
    const store = createJobsStore(api);
    store.start();
    expect(api.onJobUpdate.mock.invocationCallOrder[0]).toBeLessThan(api.listJobs.mock.invocationCallOrder[0]!);
    await flush();
    expect([...store.getState().jobs.keys()]).toEqual([jobKey(KEY), jobKey({ pluginPath: PLUGIN, jobId: 'job-2' })]);
  });

  it('keeps an entry it already holds when listJobs returns an older record', () => {
    const started = runReplied(initialJobsState, { ok: true, jobId: 'job-1', job: record({ state: 'waiting' }) });
    const loaded = jobsLoaded(started, [record({ state: 'running' })]);
    expect(loaded.jobs.get(jobKey(KEY))?.job.state).toBe('waiting');
  });

  it('stays empty when listJobs fails, and ignores a list that arrives after stop', async () => {
    const failing = fakeApi();
    failing.api.listJobs.mockRejectedValueOnce(new Error('gone'));
    const store = createJobsStore(failing.api);
    store.start();
    await flush();
    expect(store.getState().jobs.size).toBe(0);

    const late = fakeApi([record()]);
    const lateStore = createJobsStore(late.api);
    const stop = lateStore.start();
    stop();
    await flush();
    expect(lateStore.getState().jobs.size).toBe(0);
    expect(late.unsubscribe).toHaveBeenCalledOnce();
  });

  it('starts nothing without an API', () => {
    const store = createJobsStore(null);
    expect(() => store.start()()).not.toThrow();
  });
});

describe('a job started this session', () => {
  it('is added from the runAction reply, and its later waiting push applies', async () => {
    const { api, push } = fakeApi();
    const store = createJobsStore(api);
    store.start();
    await flush();
    store.runReplied({ ok: true, jobId: 'job-1', job: record() });
    expect(store.getState().jobs.get(jobKey(KEY))?.job.state).toBe('running');

    push({ type: 'events', key: KEY, events: [event(1), event(2, 'decision', { id: 'd1' })], state: 'waiting' });
    const entry = store.getState().jobs.get(jobKey(KEY));
    expect(entry?.job.state).toBe('waiting');
    expect(entry?.events.map((e) => e.seq)).toEqual([1, 2]);
  });

  it('adds nothing for a failed run reply, and keeps a job it already holds', () => {
    expect(runReplied(initialJobsState, { ok: false, kind: 'DUPLICATE', jobId: 'job-1', message: 'dup' })).toBe(
      initialJobsState,
    );
    const held = runReplied(initialJobsState, { ok: true, jobId: 'job-1', job: record() });
    expect(runReplied(held, { ok: true, jobId: 'job-1', job: record({ state: 'done' }) })).toBe(held);
  });
});

describe('pushes for a key the store does not hold', () => {
  it('adds the job when the push carries a full record for that key', () => {
    const next = applyPush(initialJobsState, {
      type: 'events',
      key: KEY,
      events: [event(1, 'decision', { id: 'd1' })],
      state: 'waiting',
      job: record(),
    });
    const entry = next.jobs.get(jobKey(KEY));
    expect(entry?.job.state).toBe('waiting');
    expect(entry?.events).toHaveLength(1);
  });

  it('ignores a push without a full record', () => {
    const pushes: JobPush[] = [
      { type: 'events', key: KEY, events: [event(1)], state: 'running' },
      { type: 'state', key: KEY, state: 'running' },
      { type: 'error', key: KEY, error: { ok: false, kind: 'TIMEOUT', message: 'slow', stderr: '' } },
    ];
    for (const push of pushes) expect(applyPush(initialJobsState, push)).toBe(initialJobsState);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['another job id', record({ jobId: 'job-2' })],
    ['another plugin', record({ pluginPath: OTHER_PLUGIN })],
    ['no action id', { ...record(), actionId: undefined }],
    ['no input', (({ input: _input, ...rest }) => rest)(record())],
    ['a repo that is not a string or null', { ...record(), repo: 7 }],
    ['no start time', { ...record(), startedAt: undefined }],
    ['an unknown state', { ...record(), state: 'paused' }],
  ])('ignores a push whose record has %s', (_name, job) => {
    expect(applyPush(initialJobsState, { type: 'state', key: KEY, state: 'running', job })).toBe(initialJobsState);
  });

  it('adds the job from a state or error push that carries a full record', () => {
    const fromState = applyPush(initialJobsState, { type: 'state', key: KEY, state: 'cancelling', job: record() });
    expect(fromState.jobs.get(jobKey(KEY))?.job.state).toBe('cancelling');
    const error = { ok: false, kind: 'TIMEOUT', message: 'slow', stderr: '' } as const;
    const fromError = applyPush(initialJobsState, { type: 'error', key: KEY, error, job: record() });
    expect(fromError.jobs.get(jobKey(KEY))?.pollError).toEqual(error);
  });
});

describe('applying pushes to a held job', () => {
  const held = runReplied(initialJobsState, { ok: true, jobId: 'job-1', job: record() });

  it('drops events whose seq is not higher, or that name another job', () => {
    const once = applyPush(held, { type: 'events', key: KEY, events: [event(1), event(2)], state: 'running' });
    const again = applyPush(once, {
      type: 'events',
      key: KEY,
      events: [event(2), { ...event(3), jobId: 'job-9' }, event(4)],
      state: 'running',
    });
    expect(again.jobs.get(jobKey(KEY))?.events.map((e) => e.seq)).toEqual([1, 2, 4]);
    expect(applyPush(again, { type: 'events', key: KEY, events: [event(4)], state: 'running' })).toBe(again);
  });

  it('sets the outcome and summary from a done event', () => {
    const done = applyPush(held, {
      type: 'events',
      key: KEY,
      events: [event(1, 'done', { outcome: 'done', summary: 'Built' })],
      state: 'done',
    });
    expect(done.jobs.get(jobKey(KEY))?.job).toMatchObject({ state: 'done', outcome: 'done', summary: 'Built' });
  });

  it.each<[string, Record<string, unknown>]>([
    ['no outcome', { summary: 'Built' }],
    ['no summary', { outcome: 'done' }],
    ['neither', {}],
    ['an outcome that is not a string', { outcome: 1, summary: 'Built' }],
  ])('sets no outcome or summary from a done event with %s', (_name, extra) => {
    const done = applyPush(held, { type: 'events', key: KEY, events: [event(1, 'done', extra)], state: 'done' });
    const job = done.jobs.get(jobKey(KEY))?.job;
    expect(job?.state).toBe('done');
    expect(job).not.toHaveProperty('outcome');
    expect(job).not.toHaveProperty('summary');
  });

  it('keeps only the newest log events', () => {
    const logs = Array.from({ length: LOG_EVENTS_KEPT + 5 }, (_, i) => event(i + 2, 'log', { line: `l${i}` }));
    const next = applyPush(held, { type: 'events', key: KEY, events: [event(1), ...logs], state: 'running' });
    const events = next.jobs.get(jobKey(KEY))!.events;
    expect(events.filter((e) => e.kind === 'log')).toHaveLength(LOG_EVENTS_KEPT);
    expect(events[0]?.seq).toBe(1);
    expect(events[1]?.seq).toBe(7);
  });

  it('changes nothing for a state push that repeats the state', () => {
    expect(applyPush(held, { type: 'state', key: KEY, state: 'running' })).toBe(held);
  });

  const decision: PluginDecision = {
    type: 'decision',
    id: 'gate',
    title: 'Merge?',
    summary: 'Checks passed.',
    options: [{ id: 'merge', label: 'Merge' }],
  };
  const pollError = { ok: false, kind: 'TIMEOUT', message: 'slow', stderr: '' } as const;

  it.each<[string, JobPush, Partial<JobEntry>]>([
    [
      'an events push adds its events and state, and leaves the open decision empty',
      { type: 'events', key: KEY, events: [event(1, 'decision', { id: 'd1' })], state: 'waiting' },
      { job: record({ state: 'waiting' }), events: [event(1, 'decision', { id: 'd1' })], openDecision: null },
    ],
    [
      'a decision push sets the open decision, and leaves state and events as they were',
      { type: 'decision', key: KEY, decision },
      { job: record(), events: [], openDecision: decision },
    ],
    ['a state push sets the state', { type: 'state', key: KEY, state: 'cancelling' }, { job: record({ state: 'cancelling' }), openDecision: null }],
    ['an error push sets the poll error', { type: 'error', key: KEY, error: pollError }, { pollError, openDecision: null }],
  ])('%s', (_name, push, expected) => {
    expect(applyPush(held, push).jobs.get(jobKey(KEY))).toMatchObject(expected);
  });

  it('keeps the open decision through a later events push, and ignores a decision push for a job it does not hold', () => {
    const decided = applyPush(held, { type: 'decision', key: KEY, decision });
    const polled = applyPush(decided, { type: 'events', key: KEY, events: [event(1)], state: 'waiting' });
    expect(polled.jobs.get(jobKey(KEY))?.openDecision).toEqual(decision);
    const other = { pluginPath: OTHER_PLUGIN, jobId: 'job-1' };
    expect(applyPush(held, { type: 'decision', key: other, decision })).toBe(held);
  });

  describe('the open decision', () => {
    const waiting = runReplied(initialJobsState, { ok: true, jobId: 'job-1', job: record({ state: 'waiting' }) });
    const newer: PluginDecision = { ...decision, id: 'gate-2', title: 'Merge again?' };
    const open = (state: ReturnType<typeof applyPush>) => state.jobs.get(jobKey(KEY))?.openDecision ?? null;
    const decisionEvent = (seq: number, value: unknown) => event(seq, 'decision', { decision: value });

    it('comes from a decision event, and a newer decision event replaces it', () => {
      const first = applyPush(waiting, { type: 'events', key: KEY, events: [decisionEvent(1, decision)], state: 'waiting' });
      expect(open(first)).toEqual(decision);
      expect(latestOpenDecisionId(first, KEY)).toBe('gate');
      const second = applyPush(first, { type: 'events', key: KEY, events: [decisionEvent(2, newer)], state: 'waiting' });
      expect(open(second)).toEqual(newer);
    });

    it('is replaced by a newer decision push', () => {
      const first = applyPush(waiting, { type: 'decision', key: KEY, decision });
      expect(open(applyPush(first, { type: 'decision', key: KEY, decision: newer }))).toEqual(newer);
    });

    it('is cleared by a done event, and set by a decision event that comes after one', () => {
      const decided = applyPush(waiting, { type: 'decision', key: KEY, decision });
      const done = event(1, 'done', { outcome: 'done', summary: 'Built' });
      expect(open(applyPush(decided, { type: 'events', key: KEY, events: [done], state: 'waiting' }))).toBeNull();
      const reopened = applyPush(decided, { type: 'events', key: KEY, events: [done, decisionEvent(2, newer)], state: 'waiting' });
      expect(open(reopened)).toEqual(newer);
    });

    it.each<PluginJobState>(['running', 'cancelling', 'done', 'failed', 'cancelled'])(
      'is cleared when a push reports the job %s',
      (state) => {
        const decided = applyPush(waiting, { type: 'decision', key: KEY, decision });
        expect(open(applyPush(decided, { type: 'state', key: KEY, state }))).toBeNull();
        expect(open(applyPush(decided, { type: 'events', key: KEY, events: [event(1)], state }))).toBeNull();
      },
    );

    it('is not set by a decision event in a push that reports the job running', () => {
      expect(open(applyPush(waiting, { type: 'events', key: KEY, events: [decisionEvent(1, decision)], state: 'running' }))).toBeNull();
    });

    it('is cleared by an events push with no new events that reports the job still running', () => {
      // A decision push may reach a job the store still holds as running.
      const decided = applyPush(held, { type: 'decision', key: KEY, decision });
      expect(open(decided)).toEqual(decision);
      expect(open(applyPush(decided, { type: 'events', key: KEY, events: [], state: 'running' }))).toBeNull();
    });

    it.each<[string, unknown]>([
      ['null', null],
      ['no id', { ...decision, id: undefined }],
      ['no title', { ...decision, title: undefined }],
      ['no summary', { ...decision, summary: undefined }],
      ['options that are not an array', { ...decision, options: 'merge' }],
    ])('skips a decision event whose decision is %s', (_name, value) => {
      const decided = applyPush(waiting, { type: 'decision', key: KEY, decision });
      expect(open(applyPush(decided, { type: 'events', key: KEY, events: [decisionEvent(1, value)], state: 'waiting' }))).toEqual(
        decision,
      );
    });

    it('has no id for a job the store does not hold', () => {
      expect(latestOpenDecisionId(initialJobsState, KEY)).toBeNull();
      expect(latestOpenDecisionId(waiting, KEY)).toBeNull();
    });
  });

  it('reports an answer pending only for the decision it was sent to', () => {
    const sent = answerSent(held, KEY, 'gate');
    expect(isAnswerPending(sent, KEY, 'gate')).toBe(true);
    expect(isAnswerPending(sent, KEY, 'other')).toBe(false);
    expect(isAnswerPending(held, KEY, 'gate')).toBe(false);
    expect(isAnswerPending(initialJobsState, KEY, 'gate')).toBe(false);
  });

  it('holds a poll error until the next event', () => {
    const error = { ok: false, kind: 'TIMEOUT', message: 'slow', stderr: '' } as const;
    const failed = applyPush(held, { type: 'error', key: KEY, error });
    expect(failed.jobs.get(jobKey(KEY))?.pollError).toEqual(error);
    const recovered = applyPush(failed, { type: 'events', key: KEY, events: [event(1)], state: 'running' });
    expect(recovered.jobs.get(jobKey(KEY))?.pollError).toBeNull();
  });
});

function heldStore(): { store: JobsStore; push: (update: JobPush) => void } {
  const { api, push } = fakeApi();
  const store = createJobsStore(api);
  store.start();
  store.runReplied({ ok: true, jobId: 'job-1', job: record({ state: 'waiting' }) });
  return { store, push };
}

describe('a sent answer', () => {
  it('survives an unmount and remount, and clears only at the next event', () => {
    const { store, push } = heldStore();
    const useSent = () => useSyncExternalStore(store.subscribe, () => store.getState().jobs.get(jobKey(KEY))?.sentAnswer);

    const first = renderHook(useSent);
    act(() => store.markAnswerSent(PLUGIN, 'job-1', 'd1'));
    expect(first.result.current).toEqual({ decisionId: 'd1' });
    first.unmount();

    const second = renderHook(useSent);
    expect(second.result.current).toEqual({ decisionId: 'd1' });

    act(() => push({ type: 'state', key: KEY, state: 'running' }));
    expect(second.result.current).toEqual({ decisionId: 'd1' });

    act(() => push({ type: 'events', key: KEY, events: [event(5)], state: 'running' }));
    expect(second.result.current).toBeNull();
  });

  it('is ignored for a job the store does not hold', () => {
    const { store } = heldStore();
    const before = store.getState();
    store.markAnswerSent(PLUGIN, 'job-404', 'd1');
    store.markCancelling(PLUGIN, 'job-404');
    expect(store.getState()).toBe(before);
  });
});

describe('an answer reply (ADR-0064 clause 5)', () => {
  const entry = (store: JobsStore) => store.getState().jobs.get(jobKey(KEY))!;
  const REFUSED: JobCallReply = { ok: false, kind: 'REFUSED', message: 'no' };

  it('marks the decision answered on OK and ends the wait, until the next event', () => {
    const { store, push } = heldStore();
    const sent = store.markAnswerSent(PLUGIN, 'job-1', 'd1')!;
    store.answerReplied(PLUGIN, 'job-1', sent, { ok: true });
    expect(isAnswerPending(store.getState(), KEY, 'd1')).toBe(false);
    expect(isAnswered(store.getState(), KEY, 'd1')).toBe(true);
    expect(isAnswered(store.getState(), KEY, 'd2')).toBe(false);
    push({ type: 'events', key: KEY, events: [event(1)], state: 'waiting' });
    expect(isAnswered(store.getState(), KEY, 'd1')).toBe(false);
  });

  it('ends the wait and holds the failure on an error other than STALE', () => {
    const { store } = heldStore();
    const sent = store.markAnswerSent(PLUGIN, 'job-1', 'd1')!;
    store.answerReplied(PLUGIN, 'job-1', sent, REFUSED);
    expect(entry(store).sentAnswer).toBeNull();
    expect(answerFailureFor(store.getState(), KEY, 'd1')).toEqual(REFUSED);
    expect(answerFailureFor(store.getState(), KEY, 'd2')).toBeNull();
    expect(isAnswered(store.getState(), KEY, 'd1')).toBe(false);
    // The next send clears it.
    store.markAnswerSent(PLUGIN, 'job-1', 'd1');
    expect(answerFailureFor(store.getState(), KEY, 'd1')).toBeNull();
  });

  it('keeps the wait on STALE, and holds the failure until the next event', () => {
    const { store, push } = heldStore();
    const sent = store.markAnswerSent(PLUGIN, 'job-1', 'd1')!;
    store.answerReplied(PLUGIN, 'job-1', sent, STALE);
    expect(entry(store).sentAnswer).toEqual({ decisionId: 'd1' });
    expect(answerFailureFor(store.getState(), KEY, 'd1')).toEqual(STALE);
    push({ type: 'events', key: KEY, events: [event(1)], state: 'waiting' });
    expect(entry(store).sentAnswer).toBeNull();
    expect(answerFailureFor(store.getState(), KEY, 'd1')).toBeNull();
  });

  it.each<[string, JobCallReply]>([
    ['OK', { ok: true }],
    ['REFUSED', { ok: false, kind: 'REFUSED', message: 'no' }],
    ['STALE', STALE],
  ])('ignores a %s reply that arrives after the next event already ended the wait', (_name, reply) => {
    const { store, push } = heldStore();
    const sent = store.markAnswerSent(PLUGIN, 'job-1', 'd1')!;
    push({ type: 'events', key: KEY, events: [event(1)], state: 'waiting' });
    const before = store.getState();
    store.answerReplied(PLUGIN, 'job-1', sent, reply);
    expect(store.getState()).toBe(before);
  });

  // The job asked d1 again and the user answered it again before the first
  // send's reply arrived. That reply must not end the second send's wait.
  it.each<[string, JobCallReply]>([
    ['OK', { ok: true }],
    ['REFUSED', { ok: false, kind: 'REFUSED', message: 'no' }],
    ['STALE', STALE],
  ])('ignores a %s reply to an earlier send of the same decision id', (_name, reply) => {
    const { store, push } = heldStore();
    const first = store.markAnswerSent(PLUGIN, 'job-1', 'd1')!;
    push({ type: 'events', key: KEY, events: [event(1)], state: 'waiting' });
    const second = store.markAnswerSent(PLUGIN, 'job-1', 'd1')!;
    const before = store.getState();
    store.answerReplied(PLUGIN, 'job-1', first, reply);
    expect(store.getState()).toBe(before);
    expect(entry(store).sentAnswer).toBe(second);
    // The second send's own reply still applies.
    store.answerReplied(PLUGIN, 'job-1', second, reply);
    expect(store.getState()).not.toBe(before);
  });

  it('returns no send for a job the store does not hold', () => {
    const { store } = heldStore();
    expect(store.markAnswerSent(PLUGIN, 'job-404', 'd1')).toBeNull();
  });
});

describe('markOpened', () => {
  it('calls markJobOpened once and, on OK, sets lastOpenedAt from the clock', async () => {
    const { store } = heldStore();
    vi.spyOn(Date, 'now').mockReturnValue(1_767_000_000_000);
    const send = vi.fn<PluginJobsApi['markJobOpened']>(async () => 'OK');
    await expect(store.markOpened(PLUGIN, 'job-1', send)).resolves.toBe('OK');
    expect(send.mock.calls).toEqual([[PLUGIN, 'job-1']]);
    expect(store.getState().jobs.get(jobKey(KEY))?.job.lastOpenedAt).toBe(1_767_000_000_000);
    vi.restoreAllMocks();
  });

  it.each<[string, () => Promise<never> | Promise<'STALE' | 'INVALID_STATE'>, string | null]>([
    ['STALE', async () => 'STALE', 'STALE'],
    ['INVALID_STATE', async () => 'INVALID_STATE', 'INVALID_STATE'],
    ['a rejection', async () => Promise.reject(new Error('closed')), null],
  ])('leaves lastOpenedAt alone on %s', async (_name, reply, expected) => {
    const { store } = heldStore();
    await expect(store.markOpened(PLUGIN, 'job-1', vi.fn(reply))).resolves.toBe(expected);
    expect(store.getState().jobs.get(jobKey(KEY))?.job.lastOpenedAt).toBeNull();
  });

  it('sets nothing for a job the store does not hold', () => {
    const held = runReplied(initialJobsState, { ok: true, jobId: 'job-1', job: record() });
    expect(jobMarkedOpened(held, { pluginPath: PLUGIN, jobId: 'job-404' }, 5)).toBe(held);
    expect(jobMarkedOpened(held, KEY, 5).jobs.get(jobKey(KEY))?.job.lastOpenedAt).toBe(5);
  });
});

describe('a cancel', () => {
  it('stays cancelling until the job reaches a finished state', () => {
    const { store, push } = heldStore();
    store.markCancelling(PLUGIN, 'job-1');
    push({ type: 'state', key: KEY, state: 'cancelling' });
    push({ type: 'events', key: KEY, events: [event(1, 'log', { line: 'stopping' })], state: 'cancelling' });
    expect(store.getState().jobs.get(jobKey(KEY))?.cancelling).toBe(true);
    push({ type: 'events', key: KEY, events: [event(2, 'done', { outcome: 'cancelled', summary: 'Stopped' })], state: 'cancelled' });
    expect(store.getState().jobs.get(jobKey(KEY))?.cancelling).toBe(false);
  });

  it.each<[PluginJobState, boolean]>([
    ['running', true],
    ['waiting', true],
    ['cancelling', true],
    ['done', false],
    ['failed', false],
    ['cancelled', false],
  ])('for a %s job sets cancelling: %s', (state, expected) => {
    const held = runReplied(initialJobsState, { ok: true, jobId: 'job-1', job: record({ state }) });
    const next = cancelSent(held, KEY);
    expect(next.jobs.get(jobKey(KEY))?.cancelling).toBe(expected);
    if (!expected) expect(next).toBe(held);
  });

  it.each<[PluginJobState, boolean]>([
    ['running', true],
    ['waiting', true],
    ['done', false],
    ['failed', false],
    ['cancelled', false],
  ])('after a state push of %s keeps cancelling: %s', (state, expected) => {
    const held = cancelSent(
      runReplied(initialJobsState, { ok: true, jobId: 'job-1', job: record({ state: 'cancelling' }) }),
      KEY,
      'gate',
    );
    const next = applyPush(held, { type: 'state', key: KEY, state });
    expect(next.jobs.get(jobKey(KEY))).toMatchObject({
      cancelling: expected,
      cancelDecisionId: expected ? 'gate' : null,
      job: { state },
    });
  });

  it('records the decision it came from, or none', () => {
    const { store } = heldStore();
    store.markCancelling(PLUGIN, 'job-1');
    expect(store.getState().jobs.get(jobKey(KEY))?.cancelDecisionId).toBeNull();
    store.markCancelling(PLUGIN, 'job-1', 'gate');
    expect(store.getState().jobs.get(jobKey(KEY))?.cancelDecisionId).toBe('gate');
  });
});

describe('showsDecisionCancel', () => {
  const GATE: PluginDecision = { type: 'decision', id: 'gate', title: 'Gate', summary: 'S', options: [] };
  const waiting = () =>
    applyPush(runReplied(initialJobsState, { ok: true, jobId: 'job-1', job: record({ state: 'waiting' }) }), {
      type: 'decision',
      key: KEY,
      decision: GATE,
    });

  it.each<[string, () => ReturnType<typeof waiting>, string, boolean]>([
    ['the open decision of a waiting job', waiting, 'gate', true],
    ['another decision', waiting, 'other', false],
    ['a job the store does not hold', () => initialJobsState, 'gate', false],
    ['a waiting job with no open decision', () => runReplied(initialJobsState, { ok: true, jobId: 'job-1', job: record({ state: 'waiting' }) }), 'gate', false],
    ['a running job', () => applyPush(waiting(), { type: 'state', key: KEY, state: 'running' }), 'gate', false],
    ['the decision a cancel came from, after the job left waiting', () => applyPush(cancelSent(waiting(), KEY, 'gate'), { type: 'state', key: KEY, state: 'cancelling' }), 'gate', true],
    ['the open decision while a cancel from elsewhere runs', () => cancelSent(waiting(), KEY), 'gate', false],
    ['the decision a cancel came from, once the job finished', () => applyPush(cancelSent(waiting(), KEY, 'gate'), { type: 'state', key: KEY, state: 'cancelled' }), 'gate', false],
  ])('for %s is %s', (_name, state, decisionId, expected) => {
    expect(showsDecisionCancel(state(), KEY, decisionId)).toBe(expected);
  });
});

describe('a STALE reply', () => {
  it('is stored as the job error and clears neither the sent answer nor cancelling', () => {
    const { store } = heldStore();
    store.markAnswerSent(PLUGIN, 'job-1', 'd1');
    store.markCancelling(PLUGIN, 'job-1');
    store.callReplied(PLUGIN, 'job-1', STALE);
    const entry = store.getState().jobs.get(jobKey(KEY));
    expect(entry?.error).toEqual(STALE);
    expect(entry?.sentAnswer).toEqual({ decisionId: 'd1' });
    expect(entry?.cancelling).toBe(true);
  });

  it('is replaced by a later success, and cleared by the next event', () => {
    const { store, push } = heldStore();
    store.callReplied(PLUGIN, 'job-1', STALE);
    store.callReplied(PLUGIN, 'job-1', { ok: true });
    expect(store.getState().jobs.get(jobKey(KEY))?.error).toBeNull();
    const cleared = store.getState();
    store.callReplied(PLUGIN, 'job-1', { ok: true });
    expect(store.getState()).toBe(cleared);

    store.callReplied(PLUGIN, 'job-1', STALE);
    push({ type: 'events', key: KEY, events: [event(1)], state: 'running' });
    expect(store.getState().jobs.get(jobKey(KEY))?.error).toBeNull();
  });
});

function Reporter({ pluginPath, jobId }: { pluginPath: string; jobId: string }) {
  useReportVisibleJob(pluginPath, jobId);
  return null;
}

function reporters(store: JobsStore, children: ReactNode) {
  return createElement(JobsStoreProvider, { value: store }, children);
}

const reporter = (key: string, jobId = 'job-1') => createElement(Reporter, { key, pluginPath: PLUGIN, jobId });

describe('useReportVisibleJob', () => {
  it('sends the full visible set once per change, and nothing when the set is unchanged', async () => {
    const { api } = fakeApi();
    const store = createJobsStore(api);

    const view = render(reporters(store, reporter('a')));
    await flush();
    expect(api.setVisibleJobs.mock.calls).toEqual([[{ keys: [KEY] }]]);

    view.rerender(reporters(store, createElement(Fragment, null, reporter('a'), reporter('b'))));
    await flush();
    expect(api.setVisibleJobs).toHaveBeenCalledTimes(1);

    view.rerender(reporters(store, createElement(Fragment, null, reporter('a'), reporter('b'), reporter('c', 'job-2'))));
    await flush();
    expect(api.setVisibleJobs).toHaveBeenLastCalledWith({ keys: [KEY, { pluginPath: PLUGIN, jobId: 'job-2' }] });
    expect(api.setVisibleJobs).toHaveBeenCalledTimes(2);

    view.rerender(reporters(store, createElement(Fragment, null, reporter('b'), reporter('c', 'job-2'))));
    await flush();
    expect(api.setVisibleJobs).toHaveBeenCalledTimes(2);

    // A different component instance takes over the same jobs in one commit.
    view.rerender(reporters(store, createElement(Fragment, null, reporter('d'), reporter('e', 'job-2'))));
    await flush();
    expect(api.setVisibleJobs).toHaveBeenCalledTimes(2);

    view.rerender(reporters(store, reporter('d')));
    await flush();
    expect(api.setVisibleJobs).toHaveBeenLastCalledWith({ keys: [KEY] });

    view.unmount();
    await flush();
    expect(api.setVisibleJobs).toHaveBeenLastCalledWith({ keys: [] });
    expect(api.setVisibleJobs).toHaveBeenCalledTimes(4);
  });

  it('makes no call for an unmount and remount that leave the set unchanged', async () => {
    const { api } = fakeApi();
    const store = createJobsStore(api);
    const view = render(reporters(store, reporter('a')));
    await flush();
    view.rerender(reporters(store, reporter('b')));
    await flush();
    expect(api.setVisibleJobs).toHaveBeenCalledOnce();
  });

  it('counts a release only once', async () => {
    const { api } = fakeApi();
    const store = createJobsStore(api);
    const releaseA = store.reportVisible(KEY);
    const releaseB = store.reportVisible(KEY);
    await flush();
    releaseA();
    releaseA();
    await flush();
    expect(api.setVisibleJobs).toHaveBeenCalledOnce();
    releaseB();
    await flush();
    expect(api.setVisibleJobs).toHaveBeenLastCalledWith({ keys: [] });
  });

  it.each<[string, () => Promise<undefined>]>([
    ['rejects', () => Promise.reject(new Error('closed'))],
    [
      'throws',
      () => {
        throw new Error('closed');
      },
    ],
  ])('sends the unchanged set again at the next report after a call that %s', async (_name, fail) => {
    const { api } = fakeApi();
    api.setVisibleJobs.mockImplementationOnce(fail);
    const store = createJobsStore(api);
    store.reportVisible(KEY);
    await flush();
    store.reportVisible(KEY);
    await flush();
    expect(api.setVisibleJobs.mock.calls).toEqual([[{ keys: [KEY] }], [{ keys: [KEY] }]]);
    store.reportVisible(KEY);
    await flush();
    expect(api.setVisibleJobs).toHaveBeenCalledTimes(2);
  });

  it('keeps a newer sent set when an older call fails after it', async () => {
    const { api } = fakeApi();
    let failFirst: (error: Error) => void = () => {};
    api.setVisibleJobs.mockImplementationOnce(
      () => new Promise<undefined>((_resolve, reject) => (failFirst = reject)),
    );
    const store = createJobsStore(api);
    const release = store.reportVisible(KEY);
    await flush();
    release();
    await flush();
    expect(api.setVisibleJobs).toHaveBeenLastCalledWith({ keys: [] });
    failFirst(new Error('closed'));
    await flush();
    store.reportVisible(KEY)();
    await flush();
    expect(api.setVisibleJobs).toHaveBeenCalledTimes(2);
  });

  it('does nothing without a provider or an API', async () => {
    expect(() => render(createElement(Reporter, { pluginPath: PLUGIN, jobId: 'job-1' }))).not.toThrow();
    const store = createJobsStore(null);
    render(reporters(store, reporter('a')));
    await flush();
  });
});

describe('needing review', () => {
  const enabled = setContributions(initialPluginState, [{ path: PLUGIN, contributions: [] }]);

  it('comes back from the selector for a plugin that is disabled, awaiting review or gone', () => {
    const awaitingReview: PluginState = { ...enabled, needsReview: new Set([PLUGIN]) };
    const state = jobsLoaded(initialJobsState, [record(), record({ pluginPath: OTHER_PLUGIN })]);

    const flags = (plugins: PluginState) =>
      Object.fromEntries(selectJobList(state, plugins, REPO).map((item) => [item.entry.job.pluginPath, item.needsReview]));
    expect(flags(enabled)).toEqual({ [PLUGIN]: false, [OTHER_PLUGIN]: true });
    expect(flags(awaitingReview)).toEqual({ [PLUGIN]: true, [OTHER_PLUGIN]: true });
    expect(flags(initialPluginState)).toEqual({ [PLUGIN]: true, [OTHER_PLUGIN]: true });
  });

  it('is never sent to main', async () => {
    const { api, push } = fakeApi([record({ pluginPath: OTHER_PLUGIN })]);
    const store = createJobsStore(api);
    store.start();
    await flush();
    push({ type: 'events', key: { pluginPath: OTHER_PLUGIN, jobId: 'job-1' }, events: [event(1)], state: 'running' });
    const [item] = selectJobList(store.getState(), enabled, REPO);
    expect(item?.needsReview).toBe(true);

    const view = render(reporters(store, createElement(Reporter, item!.entry.job)));
    await flush();
    view.unmount();
    await flush();
    const sent = JSON.stringify([api.listJobs.mock.calls, api.onJobUpdate.mock.calls, api.setVisibleJobs.mock.calls]);
    expect(api.setVisibleJobs).toHaveBeenCalledTimes(2);
    expect(sent).not.toContain('needsReview');
    expect(store.getState().jobs.get(jobKey({ pluginPath: OTHER_PLUGIN, jobId: 'job-1' }))).not.toHaveProperty(
      'needsReview',
    );
  });
});
