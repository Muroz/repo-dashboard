// Renderer state for jobs the user started: each job's record and the events
// main pushes, held in memory for the session only (ADR-0056 clause 1,
// ADR-0057 clause 5). It also holds what the user just did to a job, an answer
// sent or a cancel asked for, so a remount can't re-enable the controls
// (ADR-0058 clause 7, as ADR-0064 clause 5 amends it). Job ids, states, outcomes, summaries and every event
// came from a plugin, so components must render them as text (ADR-0058
// clause 16).

import { createContext, useContext, useEffect } from 'react';
import type {
  JobCallReply,
  JobMarkOpenedResult,
  OpenJobResult,
  PluginDecision,
  PluginJobEvent,
  PluginJobFailure,
  PluginJobKey,
  PluginJobRecord,
  PluginJobState,
  PluginJobUpdate,
  PluginJobsApi,
  RunActionResult,
} from '../../shared/types';

const FINISHED_STATES: readonly PluginJobState[] = ['done', 'failed', 'cancelled'];
const ALL_STATES: readonly PluginJobState[] = ['running', 'waiting', 'cancelling', ...FINISHED_STATES];

export const isFinishedState = (state: PluginJobState): boolean => FINISHED_STATES.includes(state);

/** The most `log` events the store keeps per job, the same limit main keeps; older ones drop first. */
export const LOG_EVENTS_KEPT = 200;

/**
 * A push as the store accepts it. Main sends no `job` today; when a push
 * does carry a full record, the store adds a job it does not yet hold.
 */
export type JobPush = PluginJobUpdate & { job?: unknown };

export interface JobEntry {
  job: PluginJobRecord;
  /** Events main pushed this session, oldest first, in rising `seq` order. */
  events: readonly PluginJobEvent[];
  /**
   * The answer in flight. Cleared by that answer's reply, unless it is
   * `STALE`, or by the job's next event, whichever comes first (ADR-0064
   * clause 5).
   */
  sentAnswer: SentAnswer | null;
  /**
   * The decision main accepted an answer to while no event had arrived since
   * the user sent it. Cleared by the next send or the job's next event.
   */
  answered: { decisionId: string } | null;
  /** The failure main returned for the latest answer. Cleared by the next send or the job's next event. */
  answerFailure: { decisionId: string; failure: PluginJobFailure } | null;
  /** Set by `markCancelling`; cleared when a push brings a finished state. */
  cancelling: boolean;
  /**
   * The id of the decision the user cancelled the job from, or `null` when the
   * cancel came from elsewhere. The store drops the open decision once the
   * job leaves `waiting`, so this lets that decision keep showing its cancel
   * state. Cleared with `cancelling`.
   */
  cancelDecisionId: string | null;
  /** The failure main returned for the latest cancel or message; cleared by a success or the next event. */
  error: PluginJobFailure | null;
  /** The failure of main's latest `events` poll; cleared by the next event. */
  pollError: Extract<PluginJobUpdate, { type: 'error' }>['error'] | null;
  /**
   * The decision the job waits on: from the newest `decision` event, or from a
   * `decision` push, which main sends after a version 1 `status` result names
   * it. It stops being current, and becomes `null`, when a `done` event
   * arrives or a push reports any state other than `waiting`. A newer decision
   * event or push replaces it.
   */
  openDecision: PluginDecision | null;
  /**
   * The answers main accepted this session, so the job's thread can show each
   * one under the decision it answered. Memory only (ADR-0057 clause 5).
   */
  answers: readonly AnsweredDecision[];
}

/**
 * One send of an answer. Each send gets a new object, and a reply applies only
 * while the entry still holds that same object. So the reply to an earlier
 * send of the same decision id never ends the wait of a later send.
 */
export interface SentAnswer {
  readonly decisionId: string;
}

/**
 * An accepted answer and the decision occurrence it answered. A plugin may
 * ask the same decision id more than once, so the decision id alone can't
 * place the answer.
 */
export interface AnsweredDecision {
  decisionId: string;
  /**
   * The `seq` of the newest `decision` event with that id when main accepted
   * the answer, or `null` when the store held no such event, that is, the
   * user answered the decision main recovered from a `status` result.
   */
  seq: number | null;
  /**
   * The `seq` of the newest event the store held when main accepted the
   * answer, or `null` when it held none. The thread draws a `seq: null` answer
   * before every later event, since a later decision event with the same id
   * may be a new ask.
   */
  afterSeq: number | null;
  /**
   * The chosen option's label, or its id when the decision lacks the option.
   * Kept here because the recovered decision is cleared once the job stops
   * waiting.
   */
  label: string;
  answer: AcceptedAnswer;
}

/** An answer main accepted: the option id the user chose, their notes, and when the renderer sent it. */
export interface AcceptedAnswer {
  choice: string;
  notes: string;
  /** ISO 8601, from the renderer's clock. */
  time: string;
}

export interface JobsState {
  /** Entries keyed by `jobKey`. */
  jobs: ReadonlyMap<string, JobEntry>;
}

export const initialJobsState: JobsState = { jobs: new Map() };

// NUL can't appear in a path or in a job id the `run` schema allows, so two
// different keys never join to the same string. Never key by job id alone
// (ADR-0056 clause 8).
export const jobKey = ({ pluginPath, jobId }: PluginJobKey): string => `${pluginPath}\0${jobId}`;

function newEntry(job: PluginJobRecord): JobEntry {
  return {
    job,
    events: [],
    sentAnswer: null,
    answered: null,
    answerFailure: null,
    cancelling: false,
    cancelDecisionId: null,
    error: null,
    pollError: null,
    openDecision: null,
    answers: [],
  };
}

function withEntry(state: JobsState, key: string, entry: JobEntry): JobsState {
  return { jobs: new Map(state.jobs).set(key, entry) };
}

function isFullRecord(value: unknown, key: PluginJobKey): value is PluginJobRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.pluginPath === key.pluginPath &&
    record.jobId === key.jobId &&
    typeof record.actionId === 'string' &&
    'input' in record &&
    (record.repo === null || typeof record.repo === 'string') &&
    typeof record.startedAt === 'string' &&
    ALL_STATES.includes(record.state as PluginJobState)
  );
}

/**
 * Adds the records `listJobs` returned. A job the store already holds, from a
 * run reply or a push that arrived first, keeps its entry and events.
 */
export function jobsLoaded(state: JobsState, records: readonly PluginJobRecord[]): JobsState {
  const jobs = new Map(state.jobs);
  for (const record of records) {
    const key = jobKey(record);
    if (!jobs.has(key)) jobs.set(key, newEntry(record));
  }
  return { jobs };
}

/** Adds the job a successful `runAction` started. Any other reply changes nothing. */
export function runReplied(state: JobsState, reply: RunActionResult): JobsState {
  if (!reply.ok) return state;
  const key = jobKey(reply.job);
  if (state.jobs.has(key)) return state;
  return withEntry(state, key, newEntry(reply.job));
}

/**
 * Applies a successful `openJob` reply as if main had pushed its events, with
 * the record's state. Adds the job when the store does not hold it yet. A
 * failed reply changes nothing.
 *
 * A push may finish the job while the call is in flight, so a reply never
 * turns a finished state the store holds back into an unfinished one. Any
 * other reply state applies, since the held entry may come from an older
 * `listJobs` record.
 */
export function jobOpened(state: JobsState, reply: OpenJobResult): JobsState {
  if (!reply.ok) return state;
  const key = jobKey(reply.job);
  const held = state.jobs.get(key);
  const entry = held ?? newEntry(reply.job);
  const jobState =
    isFinishedState(entry.job.state) && !isFinishedState(reply.job.state) ? entry.job.state : reply.job.state;
  const next = withEvents(entry, { type: 'events', key: reply.job, events: reply.events, state: jobState });
  return next === held ? state : withEntry(state, key, next);
}

function keepLogs(events: PluginJobEvent[]): PluginJobEvent[] {
  let logs = events.filter((event) => event.kind === 'log').length;
  if (logs <= LOG_EVENTS_KEPT) return events;
  return events.filter((event) => event.kind !== 'log' || logs-- <= LOG_EVENTS_KEPT);
}

function withState(entry: JobEntry, state: PluginJobState): JobEntry {
  const cancelling = entry.cancelling && !isFinishedState(state);
  const cancelDecisionId = cancelling ? entry.cancelDecisionId : null;
  // A job that no longer waits has no open decision to answer.
  const openDecision = state === 'waiting' ? entry.openDecision : null;
  if (
    entry.job.state === state &&
    cancelling === entry.cancelling &&
    cancelDecisionId === entry.cancelDecisionId &&
    openDecision === entry.openDecision
  ) {
    return entry;
  }
  return { ...entry, job: { ...entry.job, state }, cancelling, cancelDecisionId, openDecision };
}

/**
 * Applies one `plugin:jobUpdate` push. A push for a job the store does not
 * hold adds the job only when it carries a full record for that key;
 * otherwise the store ignores it.
 */
export function applyPush(state: JobsState, push: JobPush): JobsState {
  const key = jobKey(push.key);
  let entry = state.jobs.get(key);
  if (entry === undefined) {
    if (!isFullRecord(push.job, push.key)) return state;
    entry = newEntry(push.job);
  } else if (push.type === 'state' && entry.job.state === push.state) {
    return state;
  }

  let next: JobEntry;
  switch (push.type) {
    case 'error':
      next = { ...entry, pollError: push.error };
      break;
    case 'state':
      next = withState(entry, push.state);
      break;
    case 'decision':
      next = { ...entry, openDecision: push.decision };
      break;
    case 'events':
      next = withEvents(entry, push);
      break;
  }
  return next === state.jobs.get(key) ? state : withEntry(state, key, next);
}

function withEvents(entry: JobEntry, push: Extract<JobPush, { type: 'events' }>): JobEntry {
  // Main drops stale events too; this keeps a repeated push from doubling them.
  const lastSeq = entry.events.at(-1)?.seq ?? -Infinity;
  const fresh = push.events.filter((event) => event.jobId === push.key.jobId && event.seq > lastSeq);
  const next = withState(entry, push.state);
  if (fresh.length === 0) return next;
  const done = fresh.findLast((event) => event.kind === 'done');
  const job =
    done !== undefined && typeof done.outcome === 'string' && typeof done.summary === 'string'
      ? { ...next.job, outcome: done.outcome, summary: done.summary }
      : next.job;
  return {
    ...next,
    job,
    events: keepLogs([...entry.events, ...fresh]),
    sentAnswer: null,
    answered: null,
    answerFailure: null,
    error: null,
    pollError: null,
    openDecision: push.state === 'waiting' ? openDecisionAfter(next.openDecision, fresh) : null,
  };
}

/** The open decision after `events`, in order: a decision event replaces it and a done event clears it. */
function openDecisionAfter(current: PluginDecision | null, events: readonly PluginJobEvent[]): PluginDecision | null {
  let open = current;
  for (const event of events) {
    if (event.kind === 'done') open = null;
    else if (event.kind === 'decision' && isDecision(event.decision)) open = event.decision;
  }
  return open;
}

// Main checked the event against the version 1 schema. This shallow check
// only skips a `decision` that lacks a string id, title or summary, or an
// options array.
export function isDecision(value: unknown): value is PluginDecision {
  if (typeof value !== 'object' || value === null) return false;
  const { id, title, summary, options } = value as Record<string, unknown>;
  return typeof id === 'string' && typeof title === 'string' && typeof summary === 'string' && Array.isArray(options);
}

/** The id of the decision the job waits on, or `null` when it waits on none or the store does not hold it. */
export function latestOpenDecisionId(state: JobsState, key: PluginJobKey): string | null {
  return state.jobs.get(jobKey(key))?.openDecision?.id ?? null;
}

/** Whether the user sent an answer to `decisionId` and the job has had no event since. */
export function isAnswerPending(state: JobsState, key: PluginJobKey, decisionId: string): boolean {
  return state.jobs.get(jobKey(key))?.sentAnswer?.decisionId === decisionId;
}

function updateEntry(state: JobsState, key: PluginJobKey, change: (entry: JobEntry) => JobEntry): JobsState {
  const entry = state.jobs.get(jobKey(key));
  if (entry === undefined) return state;
  const next = change(entry);
  return next === entry ? state : withEntry(state, jobKey(key), next);
}

/** Whether main accepted an answer to `decisionId` and the job has had no event since. */
export function isAnswered(state: JobsState, key: PluginJobKey, decisionId: string): boolean {
  return state.jobs.get(jobKey(key))?.answered?.decisionId === decisionId;
}

/** The failure main returned for the latest answer to `decisionId`, or `null`. */
export function answerFailureFor(state: JobsState, key: PluginJobKey, decisionId: string): PluginJobFailure | null {
  const held = state.jobs.get(jobKey(key))?.answerFailure;
  return held?.decisionId === decisionId ? held.failure : null;
}

export function answerSent(state: JobsState, key: PluginJobKey, decisionId: string): JobsState {
  return updateEntry(state, key, (entry) => ({ ...entry, sentAnswer: { decisionId }, answered: null, answerFailure: null }));
}

/**
 * Applies the reply to the send `sent`, unless the entry no longer holds that
 * send: the job's next event or a newer send already ended its wait. `OK`
 * marks the decision answered. A `STALE` failure keeps the answer in flight,
 * so nothing re-enables (ADR-0058 clause 15). Any other failure ends the wait,
 * so the user can answer again (ADR-0064 clause 5).
 */
export function answerReplied(state: JobsState, key: PluginJobKey, sent: SentAnswer, reply: JobCallReply): JobsState {
  return updateEntry(state, key, (entry) => {
    if (entry.sentAnswer !== sent) return entry;
    const { decisionId } = sent;
    if (reply.ok) return { ...entry, sentAnswer: null, answered: { decisionId }, answerFailure: null };
    const answerFailure = { decisionId, failure: reply };
    return { ...entry, sentAnswer: reply.kind === 'STALE' ? entry.sentAnswer : null, answerFailure };
  });
}

/** Sets the job's `lastOpenedAt`, after main stored it. */
export function jobMarkedOpened(state: JobsState, key: PluginJobKey, at: number): JobsState {
  return updateEntry(state, key, (entry) => ({ ...entry, job: { ...entry.job, lastOpenedAt: at } }));
}

/**
 * Keeps the answer main accepted for `decisionId`, tied to the newest
 * `decision` event with that id, the one the user answered. It replaces an
 * earlier answer only to that same occurrence.
 */
export function answerAccepted(state: JobsState, key: PluginJobKey, decisionId: string, answer: AcceptedAnswer): JobsState {
  return updateEntry(state, key, (entry) => {
    const asked = entry.events.findLast(
      (event) => event.kind === 'decision' && isDecision(event.decision) && event.decision.id === decisionId,
    );
    const seq = asked?.seq ?? null;
    const decision = asked !== undefined ? (asked.decision as PluginDecision) : entry.openDecision;
    const label =
      decision?.id === decisionId
        ? (decision.options.find((option) => option.id === answer.choice)?.label ?? answer.choice)
        : answer.choice;
    const afterSeq = entry.events.at(-1)?.seq ?? null;
    const others = entry.answers.filter((held) => held.decisionId !== decisionId || held.seq !== seq);
    return { ...entry, answers: [...others, { decisionId, seq, afterSeq, label, answer }] };
  });
}

/**
 * Marks the job as cancelling, unless it already finished: nothing would clear
 * the flag then. `decisionId` names the decision the user cancelled from.
 */
export function cancelSent(state: JobsState, key: PluginJobKey, decisionId: string | null = null): JobsState {
  return updateEntry(state, key, (entry) =>
    isFinishedState(entry.job.state) ? entry : { ...entry, cancelling: true, cancelDecisionId: decisionId },
  );
}

/**
 * Whether the decision with `decisionId` shows the job's cancel control. While
 * the job is cancelling, only the decision the user cancelled from shows it,
 * until the job finishes. Otherwise the decision the waiting job waits on
 * shows it.
 */
export function showsDecisionCancel(state: JobsState, key: PluginJobKey, decisionId: string): boolean {
  const entry = state.jobs.get(jobKey(key));
  if (entry === undefined) return false;
  if (entry.cancelling) return entry.cancelDecisionId === decisionId;
  return entry.job.state === 'waiting' && entry.openDecision?.id === decisionId;
}

/**
 * Stores the reply to a cancel or message. A failure, `STALE` included,
 * becomes the job's error and leaves `cancelling` as it is, so nothing
 * re-enables (ADR-0058 clause 15).
 */
export function callReplied(state: JobsState, key: PluginJobKey, reply: JobCallReply): JobsState {
  const error = reply.ok ? null : reply;
  if (state.jobs.get(jobKey(key))?.error === error) return state;
  return updateEntry(state, key, (entry) => ({ ...entry, error }));
}

export interface JobsStore {
  getState(): JobsState;
  /**
   * Listens for `plugin:jobUpdate` pushes, then fills the store from
   * `listJobs`. Returns a function that stops listening.
   */
  start(): () => void;
  runReplied(reply: RunActionResult): void;
  /** Returns the send to pass to `answerReplied`, or `null` when the store does not hold the job. */
  markAnswerSent(pluginPath: string, jobId: string, decisionId: string): SentAnswer | null;
  /** Applies the reply to the send `markAnswerSent` returned. See `answerReplied`. */
  answerReplied(pluginPath: string, jobId: string, sent: SentAnswer, reply: JobCallReply): void;
  /** Call it after main accepted the answer, so the thread can show it. */
  answerAccepted(pluginPath: string, jobId: string, decisionId: string, answer: AcceptedAnswer): void;
  /** Applies a reply from `openJob`. */
  jobOpened(reply: OpenJobResult): void;
  /** `decisionId` names the decision the user cancelled from, when they did. */
  markCancelling(pluginPath: string, jobId: string, decisionId?: string): void;
  callReplied(pluginPath: string, jobId: string, reply: JobCallReply): void;
  /**
   * Calls `send`, which is `jobs.markJobOpened`, once and returns its reply.
   * On `OK` it sets the job's `lastOpenedAt` from the renderer's clock. Main
   * stored its own reading of the same machine clock, so the two differ by
   * the call's time at most. A rejected call resolves to `null`.
   */
  markOpened(
    pluginPath: string,
    jobId: string,
    send: PluginJobsApi['markJobOpened'],
  ): Promise<JobMarkOpenedResult | null>;
  /**
   * Counts one more component showing the job. Returns a function that counts
   * it off again. `useReportVisibleJob` is the usual caller.
   */
  reportVisible(key: PluginJobKey): () => void;
  /** Returns a function that removes the listener. */
  subscribe(listener: () => void): () => void;
}

export function createJobsStore(
  api: Pick<PluginJobsApi, 'listJobs' | 'onJobUpdate' | 'setVisibleJobs'> | null,
  initial: JobsState = initialJobsState,
): JobsStore {
  let state = initial;
  const listeners = new Set<() => void>();
  const update = (next: JobsState): void => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };

  // How many mounted components show each job, keyed by `jobKey`.
  const visible = new Map<string, { key: PluginJobKey; count: number }>();
  // The sorted keys of the last set sent, or `null` when the last call failed
  // and the next flush must send whatever the set is. '' is the empty set.
  let lastSent: string | null = '';
  let flushQueued = false;
  // Runs after the current commit, so an unmount and remount of the same job
  // in one commit leaves the set as it was and sends nothing.
  const flushVisible = (): void => {
    flushQueued = false;
    const ids = [...visible.keys()].sort();
    const signature = ids.join('\n');
    if (signature === lastSent) return;
    lastSent = signature;
    const keys = ids.map((id) => {
      const { pluginPath, jobId } = visible.get(id)!.key;
      return { pluginPath, jobId };
    });
    if (api === null) return;
    // After a failure the next report or release sends the set again, unless a
    // newer set went out meanwhile. The executor turns a synchronous throw
    // into a rejection too.
    void new Promise<void>((resolve) => resolve(api.setVisibleJobs({ keys }))).catch(() => {
      if (lastSent === signature) lastSent = null;
    });
  };
  const queueFlush = (): void => {
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(flushVisible);
  };

  return {
    getState: () => state,
    start() {
      if (api === null) return () => {};
      let stopped = false;
      const unsubscribe = api.onJobUpdate((push) => update(applyPush(state, push)));
      api.listJobs().then(
        (records) => {
          if (!stopped) update(jobsLoaded(state, records));
        },
        () => {},
      );
      return () => {
        stopped = true;
        unsubscribe();
      };
    },
    runReplied: (reply) => update(runReplied(state, reply)),
    markAnswerSent(pluginPath, jobId, decisionId) {
      const key = { pluginPath, jobId };
      update(answerSent(state, key, decisionId));
      return state.jobs.get(jobKey(key))?.sentAnswer ?? null;
    },
    answerReplied: (pluginPath, jobId, sent, reply) => update(answerReplied(state, { pluginPath, jobId }, sent, reply)),
    answerAccepted: (pluginPath, jobId, decisionId, answer) =>
      update(answerAccepted(state, { pluginPath, jobId }, decisionId, answer)),
    jobOpened: (reply) => update(jobOpened(state, reply)),
    markCancelling: (pluginPath, jobId, decisionId) =>
      update(cancelSent(state, { pluginPath, jobId }, decisionId ?? null)),
    callReplied: (pluginPath, jobId, reply) => update(callReplied(state, { pluginPath, jobId }, reply)),
    async markOpened(pluginPath, jobId, send) {
      let reply: JobMarkOpenedResult;
      try {
        reply = await send(pluginPath, jobId);
      } catch {
        return null;
      }
      if (reply === 'OK') update(jobMarkedOpened(state, { pluginPath, jobId }, Date.now()));
      return reply;
    },
    reportVisible(key) {
      const id = jobKey(key);
      const held = visible.get(id);
      if (held === undefined) visible.set(id, { key: { pluginPath: key.pluginPath, jobId: key.jobId }, count: 1 });
      else held.count += 1;
      queueFlush();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const current = visible.get(id);
        if (current === undefined) return;
        current.count -= 1;
        if (current.count === 0) visible.delete(id);
        queueFlush();
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const JobsStoreContext = createContext<JobsStore | null>(null);

/** Gives every component below it the jobs store. */
export const JobsStoreProvider = JobsStoreContext.Provider;

/** The jobs store from the nearest `JobsStoreProvider`, or `null` without one. */
export function useJobsStore(): JobsStore | null {
  return useContext(JobsStoreContext);
}

/**
 * Reports the job as on screen while the calling component is mounted, so
 * main polls it every second while it runs (ADR-0057 clause 9). Without a
 * provider it does nothing.
 */
export function useReportVisibleJob(pluginPath: string, jobId: string): void {
  const store = useJobsStore();
  useEffect(() => store?.reportVisible({ pluginPath, jobId }), [store, pluginPath, jobId]);
}
