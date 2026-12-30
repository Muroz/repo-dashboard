// Polls `events` for jobs the user started, the only plugin call a timer
// starts (ADR-0057 clause 7). `events --job <id> --after <seq>` is the job verb
// that prints, one JSON line each, the job's events numbered above `seq`. The
// job pool (`jobPool.ts`) queues job calls under their own limit and hands
// each to the runner (`runner.ts`), the one module that spawns a plugin. The poller polls a job only while its record in
// `jobs.json` is `running` or `cancelling` and its plugin is enabled, approved
// and stored as protocol version 1. Every call goes through the job pool, so
// the runner still checks the plugin's hashes before it spawns (ADR-0057
// clauses 1 and 2).
//
// Events stay in memory for the session. Each applied batch makes one
// jobStore write, `applyEventBatch` (ADR-0063 clause 5). It holds a History
// entry for each log line, plugin message and decision, in event order. On a
// poll from seq 0, which replays every event, the poller adds only the entries
// after the last one the stored History holds, so it adds back neither held
// lines nor lines the History cap dropped (see `withoutStoredEntries`). A
// `decision` that is the last event of its batch also sets the state to
// `waiting`. A `done` event sets the finished state with its outcome and
// summary, and adds an `app` end entry after the plugin entries (ADR-0056
// clauses 3 and 4, ADR-0063 clauses 2 and 7). A decision with a later event in
// the same batch was already answered, so the poller keeps it and reads on.
// So does a recovered decision the user answered or cancelled, even when it
// ends the batch (ADR-0060). Event contents are hostile plugin output that the
// runner has already checked against the version 1 schema (ADR-0057 clause
// 17). The poller also checks each `done` event's next steps against the
// latest describe, and applies none of a batch that fails.

import type {
  JobHistoryEntry,
  PluginDecision,
  PluginDescribe,
  PluginJobEvent,
  PluginRecord,
  PluginRunResult,
} from '../../shared/types';
import {
  FINISHED_JOB_STATES,
  sanitizeEntry,
  type EventBatch,
  type FinishedJobState,
  type JobKey,
  type JobRecord,
  type JobState,
  type JobStore,
} from '../persistence/jobStore';
import type { SettingsStore } from '../persistence/settingsStore';
import { actionTargetError, listTargetError, type ActionPlace } from './actionTargets';
import type { JobPool } from './jobPool';
import type { PluginRegistry } from './registry';

/** Poll interval while the job's page or card is visible (ADR-0057 clause 9). */
export const VISIBLE_POLL_MS = 1000;
/** Poll interval while it is not (ADR-0057 clause 9). */
export const HIDDEN_POLL_MS = 15000;
/** How many `log` events the poller keeps in memory per job. Other events are all kept. */
export const LOG_EVENTS_KEPT = 200;

export type JobPollerUpdate =
  /**
   * A poll returned new events. `state` is the job's state after them: the
   * state they set, or the record's state when they set none.
   */
  | { type: 'events'; key: JobKey; events: PluginJobEvent[]; state: JobState }
  /**
   * The `events` call failed. The poller changes no state. It polls again at
   * the next interval, except after `NEEDS_REVIEW`, when it stops polling
   * every job of the plugin.
   */
  | { type: 'error'; key: JobKey; error: Extract<PluginRunResult, { ok: false }> };

export interface JobPollerDeps {
  jobPool: Pick<JobPool, 'submitJobCall'>;
  jobStore: Pick<JobStore, 'listJobs' | 'getJob' | 'applyEventBatch'>;
  /** The app clock in milliseconds, for the `app` end entry. Leave out for `Date.now`. */
  now?(): number;
  plugins: {
    /** Where the stored plugins come from, and where the runner stores `enabled: false` on a hash mismatch. */
    getStore(): Pick<SettingsStore, 'get' | 'updatePlugin'>;
    /**
     * The registry's `resolveDescribe`, which picks the settings values sent.
     * With no describe the poll still runs and sends no settings values, as a
     * job started in an earlier session needs polling before any scan runs
     * `describe`.
     */
    resolveDescribe: PluginRegistry['resolveDescribe'];
  };
  /** Receives every update. An `events` update goes out after its jobStore write has finished. */
  onUpdate(update: JobPollerUpdate): void;
  /**
   * Told after a `done` event's jobStore write succeeds and its `events`
   * update has gone out, with the job's key and the record's repo realpath or
   * `null`. The poller doesn't wait on it and logs a throw. `appIpc.ts` passes
   * a step that runs the plugin's card views for that repo (ADR-0060).
   */
  onJobEnded?(job: { key: JobKey; repo: string | null }): void;
}

interface Polled {
  key: JobKey;
  timer: ReturnType<typeof setTimeout> | null;
  /** True while a tick is reading the record or waiting for its `events` call. */
  busy: boolean;
}

interface Kept {
  /** The highest `seq` applied, or 0 before any. */
  lastSeq: number;
  events: PluginJobEvent[];
  logCount: number;
}

/** A recovered decision the user answered or cancelled, and the seq of its event. */
interface Answered {
  decisionId: string;
  /** The seq of the newest `decision` event with that id, read before the answer or cancel went out. */
  seq: number;
}

type RunFailure = Extract<PluginRunResult, { ok: false }>;

const keyString = (key: JobKey): string => JSON.stringify([key.pluginPath, key.jobId]);

const isPolledState = (state: JobState): boolean => state === 'running' || state === 'cancelling';

const isFinishedState = (value: unknown): value is FinishedJobState => (FINISHED_JOB_STATES as readonly unknown[]).includes(value);

/**
 * The first problem with the next steps of any `done` event in `events`, or
 * with a list item target in any `message` event's body, or `null` when there
 * is none. Each target must be backed by `describe` at `place`, the job's
 * place (ADR-0061 clause 4, ADR-0068 clause 2).
 */
function targetsError(events: readonly PluginJobEvent[], describe: PluginDescribe, place: ActionPlace): string | null {
  for (const [index, event] of events.entries()) {
    let problem: string | null = null;
    if (event.kind === 'done' && event.nextSteps !== undefined) {
      problem = actionTargetError(describe, event.nextSteps, place, `Event ${index + 1}: /nextSteps`);
    } else if (event.kind === 'message') {
      // The events schema has already checked that the message holds a body array.
      const body = asObject(event.message).body as unknown[];
      problem = listTargetError(describe, body, place, `Event ${index + 1}: /message/body`);
    }
    if (problem !== null) return problem;
  }
  return null;
}

const isText = (value: unknown): value is string => typeof value === 'string';
const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * The text of a thread message body for its History entry: each document's
 * Markdown, each code or diff block's text, each badge's label, each decision's
 * title and each progress phase, in body order, joined by blank lines. Stats,
 * list and table primitives add nothing.
 */
export function messageBodyText(body: unknown): string {
  if (!Array.isArray(body)) return '';
  const parts: string[] = [];
  for (const item of body) {
    const primitive = asObject(item);
    const field = { document: 'markdown', code: 'text', diff: 'text', badge: 'label', decision: 'title', progress: 'phase' }[
      String(primitive.type)
    ];
    const text = field === undefined ? undefined : primitive[field];
    if (isText(text)) parts.push(text);
  }
  return parts.join('\n\n');
}

/**
 * The `plugin` History entries of `events`, in event order: one `log` entry
 * per log line, one `message` entry per thread message from the plugin, and
 * one `question` entry per decision. A user's own message is left out, since
 * the `message` call already added it. The plugin's event time is kept only as
 * display text (ADR-0063 clause 7). An event missing a field these entries
 * need adds nothing.
 */
export function pluginHistoryEntries(events: readonly PluginJobEvent[]): JobHistoryEntry[] {
  const entries: JobHistoryEntry[] = [];
  for (const event of events) {
    const stamp = { actor: 'plugin' as const, pluginTime: event.time };
    if (event.kind === 'log' && isText(event.line)) {
      entries.push({ ...stamp, kind: 'log', data: { text: event.line } });
    } else if (event.kind === 'message') {
      const message = asObject(event.message);
      if (message.from === 'plugin') entries.push({ ...stamp, kind: 'message', data: { text: messageBodyText(message.body) } });
    } else if (event.kind === 'decision') {
      const decision = asObject(event.decision);
      const { id, title, summary } = decision;
      if (!isText(id) || !isText(title) || !isText(summary) || !Array.isArray(decision.options)) continue;
      const options = decision.options.map(asObject).flatMap((option) =>
        isText(option.id) && isText(option.label) ? [{ id: option.id, label: option.label }] : [],
      );
      const markdown = asObject(decision.detail).markdown;
      const detail = isText(markdown) ? markdown : '';
      entries.push({ ...stamp, kind: 'question', data: { decisionId: id, title, options, summary, detail } });
    }
  }
  return entries;
}

const isDroppable = (entry: JobHistoryEntry): boolean => entry.kind === 'log' || entry.kind === 'message';

/**
 * The replayed `entries` that come after the last `plugin` entry `stored`
 * holds. `entries` replays the job from its first event, in event order.
 *
 * The stored plugin entries are that replay's entries up to some point, minus
 * up to `dropped` of the oldest log and message entries that the History cap
 * (`capHistory` in `jobStore.ts`) removed. The cap never removes a question.
 * The poller looks for
 * the latest replay position where the stored entries end and that holds
 * under this rule, and returns what follows it. A line the job printed again
 * after the stored ones is still new, and a line the cap dropped is not added
 * back. When no position fits, as when the plugin replays other events, every
 * entry counts as new. Both sides go through `sanitizeEntry`, because the
 * stored text was cut to `HISTORY_TEXT_LIMIT`.
 */
export function withoutStoredEntries(
  entries: readonly JobHistoryEntry[],
  stored: readonly JobHistoryEntry[],
  dropped: number,
): JobHistoryEntry[] {
  const toKey = (entry: JobHistoryEntry) => ({ id: JSON.stringify(sanitizeEntry(entry)), droppable: isDroppable(entry) });
  const held = stored.filter((entry) => entry.actor === 'plugin').map(toKey);
  const replay = entries.map(toKey);
  // Walks back from `end`, which must hold the newest held entry: the cap drops
  // only the oldest entries, so nothing after the stored ones was removed. Past
  // the newest replay entry the cap dropped, every older log and message entry
  // was dropped too, so only questions still match. Each step matches a held
  // entry or counts one more removed entry, and the walk stops once `removed`
  // passes `dropped`, so one position costs at most
  // `held.length + dropped + 1` steps.
  const endsAt = (end: number): boolean => {
    if (held.length === 0) return end === -1;
    if (end < 0 || replay[end]!.id !== held[held.length - 1]!.id) return false;
    let j = held.length - 1;
    let removed = 0;
    for (let i = end; i >= 0; i -= 1) {
      const entry = replay[i]!;
      const want = held[j];
      if (want !== undefined && entry.id === want.id && (removed === 0 || !want.droppable)) j -= 1;
      else if (entry.droppable) removed += 1;
      else return false;
      if (removed > dropped) return false;
    }
    return j < 0;
  };
  for (let end = entries.length - 1; end >= -1; end -= 1) {
    if (endsAt(end)) return entries.slice(end + 1);
  }
  return [...entries];
}

/** `primitives` with `target` taken off every list item. */
function withoutListTargets(primitives: readonly unknown[]): unknown[] {
  return primitives.map((primitive) => {
    const list = asObject(primitive);
    if (list.type !== 'list' || !Array.isArray(list.groups)) return primitive;
    const groups = list.groups.map((group) => {
      const items = asObject(group).items;
      if (!Array.isArray(items)) return group;
      return {
        ...asObject(group),
        items: items.map((item) => {
          const copy = { ...asObject(item) };
          delete copy.target;
          return copy;
        }),
      };
    });
    return { ...list, groups };
  });
}

/**
 * `events` with the next steps taken off every `done` event and the target
 * taken off every list item in a `message` event's body.
 */
function withoutTargets(events: PluginJobEvent[]): PluginJobEvent[] {
  return events.map((event) => {
    if (event.kind === 'message') {
      const message = asObject(event.message);
      if (!Array.isArray(message.body)) return event;
      return { ...event, message: { ...message, body: withoutListTargets(message.body) } };
    }
    if (event.kind !== 'done' || event.nextSteps === undefined) return event;
    const copy = { ...event };
    delete copy.nextSteps;
    return copy;
  });
}

export class JobPoller {
  private readonly deps: JobPollerDeps;
  /** Jobs with a timer chain. A tick that finds its entry replaced or gone drops its result. */
  private readonly polled = new Map<string, Polled>();
  private readonly kept = new Map<string, Kept>();
  /**
   * Open decisions taken from `status` results, until an `events` decision or
   * `done` replaces them or `resume` finds the job no longer `waiting`.
   */
  private readonly recovered = new Map<string, PluginDecision>();
  /** What `readAnsweredSeq` read, until `resume` moves it to `leftBehind`. */
  private readonly answered = new Map<string, Answered>();
  /**
   * A recovered decision the job left behind, by an answer or a cancel, before
   * any poll read it. A poll from seq 0 reads that decision again and may find
   * it last in its batch, as when the job has printed nothing since the
   * answer. The entry stays until a poll applies events up to its seq, or a
   * `done`. A poll whose state write throws or finds the record gone applies
   * nothing, so the entry stays.
   */
  private readonly leftBehind = new Map<string, Answered>();
  private visible = new Set<string>();
  private visibleCall = 0;
  private stopped = false;

  constructor(deps: JobPollerDeps) {
    this.deps = deps;
  }

  /**
   * Schedules every `running` or `cancelling` job in `jobs.json` whose plugin
   * qualifies. Starts no timer when none does.
   */
  async start(): Promise<void> {
    this.stopped = false;
    for (const record of await this.deps.jobStore.listJobs()) this.track(record);
  }

  /** Clears every timer. Ticks already in flight drop their results. */
  stop(): void {
    this.stopped = true;
    for (const entry of this.polled.values()) if (entry.timer !== null) clearTimeout(entry.timer);
    this.polled.clear();
  }

  /**
   * Replaces the set of visible jobs. Keys not in `jobs.json` are left out.
   * A job whose visibility changed waits its new interval from now, or from
   * the end of its poll when one is running.
   */
  async setVisibleJobs(keys: readonly JobKey[]): Promise<void> {
    const call = ++this.visibleCall;
    const stored = new Set((await this.deps.jobStore.listJobs()).map(keyString));
    // A later call has replaced the set while this one read the file.
    if (call !== this.visibleCall) return;
    const before = this.visible;
    this.visible = new Set(keys.map(keyString).filter((key) => stored.has(key)));
    for (const [id, entry] of this.polled) {
      if (before.has(id) !== this.visible.has(id) && !entry.busy) this.schedule(entry);
    }
  }

  /**
   * Starts polling `key` again when its record is `running` or `cancelling`
   * and its plugin qualifies. Call it after setting the record through
   * jobStore, for example to `running` after a successful `answer` or to
   * `cancelling` after a successful `cancel`. When the record is no longer
   * `waiting`, it also drops the open decision `setOpenDecision` held, since
   * the job has left that decision behind. When `readAnsweredSeq` found that
   * decision's event, a later poll treats every `decision` event with its id
   * and a seq at or below that event's as answered, even when it ends the batch.
   */
  async resume(key: JobKey): Promise<void> {
    const id = keyString(key);
    const record = await this.deps.jobStore.getJob(key);
    if (record === 'STALE' || record.state !== 'waiting') {
      const answered = this.answered.get(id);
      if (record !== 'STALE' && answered !== undefined) this.leftBehind.set(id, answered);
      this.answered.delete(id);
      this.recovered.delete(id);
    }
    if (record !== 'STALE') this.track(record);
  }

  /**
   * Stops polling every job of `pluginPath` at once. Sends no `cancel` and
   * writes nothing to `jobs.json` (ADR-0057 clause 12, ADR-0056 clause 6).
   */
  onPluginDisabled(pluginPath: string): void {
    for (const [id, entry] of this.polled) {
      if (entry.key.pluginPath !== pluginPath) continue;
      if (entry.timer !== null) clearTimeout(entry.timer);
      this.polled.delete(id);
    }
  }

  /** Resumes polling of the plugin's `running` and `cancelling` jobs once it is approved again. */
  async onPluginEnabled(pluginPath: string): Promise<void> {
    for (const record of await this.deps.jobStore.listJobs()) {
      if (record.pluginPath === pluginPath) this.track(record);
    }
  }

  /** The events kept in memory for `key`, oldest first. */
  getEvents(key: JobKey): PluginJobEvent[] {
    return [...(this.kept.get(keyString(key))?.events ?? [])];
  }

  /**
   * Holds `decision` in memory as the open decision of `key`, a job whose
   * record is `waiting`. A waiting job is never polled, so this starts no poll
   * and writes nothing (ADR-0057 clauses 7 and 9). A later `decision` or
   * `done` event for the job replaces it.
   *
   * Recovery is for jobs this session has polled no decision for, such as
   * after a restart. When a polled `decision` event is already kept for `key`,
   * the poll has already given the decision the job waits on, and a `status`
   * result may be older than that poll. So this holds nothing and returns false. Returns true when it holds `decision`.
   */
  setOpenDecision(key: JobKey, decision: PluginDecision): boolean {
    const events = this.kept.get(keyString(key))?.events ?? [];
    if (events.some((event) => event.kind === 'decision')) return false;
    this.recovered.set(keyString(key), decision);
    return true;
  }

  /**
   * Call before sending an `answer` or `cancel` for `key`. When the job's open
   * decision came from `setOpenDecision`, the poller has no seq for it, so this
   * reads the job's events once from seq 0 through the job pool and notes the
   * seq of the newest `decision` event with that decision's id. A user's press
   * starts this call, not a timer. The job still waits on the decision, so no
   * later round of it can be in this read. Does nothing for any other job, and
   * notes nothing when no such event is found.
   *
   * Returns the failed `events` result, or null. On a failure the caller
   * should send nothing, since a later poll could not tell the answered
   * decision from an open one.
   */
  async readAnsweredSeq(key: JobKey): Promise<RunFailure | null> {
    const id = keyString(key);
    const decision = this.recovered.get(id);
    const plugin = this.plugin(key.pluginPath);
    if (decision === undefined || plugin === null) return null;
    const { plugins, jobPool } = this.deps;
    const resolved = plugins.resolveDescribe(key.pluginPath);
    const result = await jobPool.submitJobCall(
      plugin,
      { verb: 'events', jobId: key.jobId, after: 0 },
      { store: plugins.getStore(), describe: resolved.ok ? resolved.describe : null },
    );
    if (!result.ok) return result;
    const match = result.value.findLast(
      (event) =>
        event.jobId === key.jobId && event.kind === 'decision' && (event.decision as PluginDecision | undefined)?.id === decision.id,
    );
    if (match === undefined) this.answered.delete(id);
    else this.answered.set(id, { decisionId: decision.id, seq: match.seq });
    return null;
  }

  /**
   * The decision `setOpenDecision` holds for `key`, else the decision of the
   * newest `decision` event kept for it. `null` when there is neither or a
   * `done` event came after the event. Whether the job still waits on it is
   * the record's `waiting` state, which the caller checks.
   */
  latestDecision(key: JobKey): PluginDecision | null {
    const recovered = this.recovered.get(keyString(key));
    if (recovered !== undefined) return recovered;
    const events = this.kept.get(keyString(key))?.events ?? [];
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]!;
      if (event.kind === 'done') return null;
      if (event.kind === 'decision') return event.decision as PluginDecision;
    }
    return null;
  }

  /**
   * The newest thread primitive for `key` in the events kept for it: a
   * top-level event field holding a `thread` whose id is the job id
   * (`protocol/SPEC.md` gives a job's thread the job's id). Returns `null`
   * when no kept event has one. No version 1 schema lets a verb's output hold
   * a thread primitive yet: an event carries single thread messages, and
   * `status` primitives are the seven version 0 ones. So for checked plugin
   * output this is always `null`.
   */
  latestThread(key: JobKey): { acceptsText: boolean } | null {
    const events = this.kept.get(keyString(key))?.events ?? [];
    for (let i = events.length - 1; i >= 0; i--) {
      for (const value of Object.values(events[i]!)) {
        if (typeof value !== 'object' || value === null) continue;
        const thread = value as { type?: unknown; id?: unknown; acceptsText?: unknown };
        if (thread.type === 'thread' && thread.id === key.jobId && typeof thread.acceptsText === 'boolean') {
          return { acceptsText: thread.acceptsText };
        }
      }
    }
    return null;
  }

  /** The stored plugin when it is enabled, approved and version 1, else null. */
  private plugin(pluginPath: string): PluginRecord | null {
    const record = this.deps.plugins.getStore().get().plugins.find((plugin) => plugin.path === pluginPath);
    if (record === undefined || !record.enabled || record.approvedHashes === null || record.protocolVersion !== 1) return null;
    return record;
  }

  private track(record: JobRecord): void {
    if (this.stopped || !isPolledState(record.state) || this.plugin(record.pluginPath) === null) return;
    const id = keyString(record);
    if (this.polled.has(id)) return;
    const entry: Polled = { key: { pluginPath: record.pluginPath, jobId: record.jobId }, timer: null, busy: false };
    this.polled.set(id, entry);
    this.schedule(entry);
  }

  private schedule(entry: Polled): void {
    if (entry.timer !== null) clearTimeout(entry.timer);
    const wait = this.visible.has(keyString(entry.key)) ? VISIBLE_POLL_MS : HIDDEN_POLL_MS;
    entry.timer = setTimeout(() => void this.tick(entry), wait);
  }

  private current(entry: Polled): boolean {
    return this.polled.get(keyString(entry.key)) === entry;
  }

  private drop(entry: Polled): void {
    if (this.current(entry)) this.polled.delete(keyString(entry.key));
  }

  private async tick(entry: Polled): Promise<void> {
    entry.timer = null;
    entry.busy = true;
    let again = false;
    try {
      again = await this.poll(entry);
    } catch {
      // A jobStore call or the job pool threw before any event was kept, so
      // the job is polled again at the next interval.
      again = true;
    } finally {
      entry.busy = false;
      if (again && this.current(entry)) this.schedule(entry);
      else this.drop(entry);
    }
  }

  /** One poll. Returns true when the job should be polled again. */
  private async poll(entry: Polled): Promise<boolean> {
    const { key } = entry;
    const { jobStore, jobPool, plugins, onUpdate } = this.deps;

    // Checked again before each spawn (ADR-0057 clause 16).
    const record = await jobStore.getJob(key);
    if (!this.current(entry) || record === 'STALE' || !isPolledState(record.state)) return false;
    const plugin = this.plugin(key.pluginPath);
    if (plugin === null) return false;

    const id = keyString(key);
    const kept = this.kept.get(id) ?? { lastSeq: 0, events: [], logCount: 0 };
    this.kept.set(id, kept);
    const after = kept.lastSeq;
    const resolved = plugins.resolveDescribe(key.pluginPath);
    let result: PluginRunResult<PluginJobEvent[]> = await jobPool.submitJobCall(
      plugin,
      { verb: 'events', jobId: key.jobId, after },
      { store: plugins.getStore(), describe: resolved.ok ? resolved.describe : null },
    );
    // Disabled, resumed afresh or stopped while the call ran. The seq is not
    // advanced, so a later poll asks for these events again.
    if (!this.current(entry)) return false;

    // Next steps or message list targets that fail the check make the whole
    // output invalid, as a schema failure would, so no event of it is
    // applied. With no describe, for example for a job resumed at launch, the
    // poller can't check them and must not run describe itself (ADR-0057
    // clause 7). It drops them, so the job can still end and no unchecked
    // target reaches the renderer.
    if (result.ok && !resolved.ok) {
      result = { ok: true, value: withoutTargets(result.value) };
    } else if (result.ok && resolved.ok) {
      const badStep = targetsError(result.value, resolved.describe, record.repo === null ? 'none' : 'repo');
      if (badStep !== null) result = { ok: false, kind: 'SCHEMA', message: badStep, stderr: '' };
    }
    if (!result.ok) {
      onUpdate({ type: 'error', key, error: result });
      // The runner found a plugin file changed, so the plugin needs a new review.
      if (result.kind === 'NEEDS_REVIEW') {
        this.onPluginDisabled(key.pluginPath);
        return false;
      }
      return true;
    }

    const fresh: PluginJobEvent[] = [];
    let lastSeq = after;
    for (const event of result.value) {
      if (event.jobId !== key.jobId || event.seq <= lastSeq) continue;
      lastSeq = event.seq;
      fresh.push(event);
    }
    const applied: PluginJobEvent[] = [];
    let stopAt: PluginJobEvent | undefined;
    // A poll from seq 0 may read the left-behind decision and earlier rounds of
    // it, all answered. The job may also ask the same id again after the
    // answer, with a higher seq, and that one may be open.
    const leftBehind = this.leftBehind.get(id);
    const answeredEarlier = (event: PluginJobEvent): boolean =>
      leftBehind !== undefined &&
      event.seq <= leftBehind.seq &&
      (event.decision as PluginDecision | undefined)?.id === leftBehind.decisionId;
    for (const [index, event] of fresh.entries()) {
      applied.push(event);
      if (event.kind === 'done') {
        // Events after `done` are dropped: the job has ended.
        stopAt = event;
        break;
      }
      if (event.kind !== 'decision' || answeredEarlier(event)) continue;
      // A decision with a later event in the batch was answered before this
      // poll, for example after a restart, when the poller reads from seq 0.
      // Only the last one can still be open.
      if (index === fresh.length - 1) stopAt = event;
    }

    // The call can take up to the runner's timeout, and a `cancel` may have
    // set the record to `cancelling` or pruning may have removed it meanwhile.
    const latest = await jobStore.getJob(key);
    if (latest === 'STALE' || !this.current(entry)) return false;
    let state: JobState = latest.state;
    // A poll from seq 0 replays every event, and after a restart or a
    // left-behind decision the stored History already holds the older ones.
    // The record keeps no seq, so the poller matches entries instead.
    const fromPlugin = pluginHistoryEntries(applied);
    let batch: EventBatch = { entries: after === 0 ? withoutStoredEntries(fromPlugin, latest.history.entries, latest.history.dropped) : fromPlugin };
    if (stopAt?.kind === 'decision') {
      state = 'waiting';
      batch = { ...batch, state };
    } else if (stopAt?.kind === 'done') {
      const { outcome, summary } = stopAt;
      // The schema allows only these values; a failed check here means a bug.
      if (!isFinishedState(outcome) || typeof summary !== 'string') return false;
      state = outcome;
      const end: JobHistoryEntry = { actor: 'app', at: (this.deps.now ?? Date.now)(), kind: 'end', data: { outcome } };
      batch = { state, outcome, summary, entries: [...batch.entries, end] };
    }
    // The batch's one write (ADR-0063 clause 5). A batch of progress events
    // only holds nothing to change, and jobStore then writes no file.
    if (applied.length > 0 && (await jobStore.applyEventBatch(key, batch)) === 'STALE') return false;
    // Kept only once the write is done, so a write that throws leaves the seq
    // where it was and the next poll fetches these events again.
    for (const event of applied) this.keep(id, kept, event);
    // Later polls ask only for events above `kept.lastSeq`.
    if (leftBehind !== undefined && (kept.lastSeq >= leftBehind.seq || stopAt?.kind === 'done')) this.leftBehind.delete(id);
    if (applied.length > 0) onUpdate({ type: 'events', key, events: applied, state });
    if (stopAt?.kind === 'done') {
      try {
        this.deps.onJobEnded?.({ key, repo: latest.repo });
      } catch (error) {
        // The job's state is stored and pushed; only the card refresh is lost.
        console.error('Could not run the card views of a finished job', error);
      }
    }
    return stopAt === undefined;
  }

  /** Adds `event` and drops the oldest log event past LOG_EVENTS_KEPT. */
  private keep(id: string, kept: Kept, event: PluginJobEvent): void {
    if (event.kind === 'decision' || event.kind === 'done') this.recovered.delete(id);
    kept.lastSeq = event.seq;
    kept.events.push(event);
    if (event.kind !== 'log') return;
    kept.logCount += 1;
    if (kept.logCount <= LOG_EVENTS_KEPT) return;
    kept.events.splice(
      kept.events.findIndex((candidate) => candidate.kind === 'log'),
      1,
    );
    kept.logCount -= 1;
  }
}
