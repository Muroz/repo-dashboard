// Holds `jobs.json`, the records of jobs the user started (ADR-0056). The file
// is a JSON array of `JobRecord`s, and this module is its only writer. Every
// change runs in one write queue, reads the file as the last write left it,
// prunes, and replaces the file with a temp-file-and-rename write. A refused or
// unchanged edit writes nothing, so the file exists only once a job started.
// Each record also keeps a capped History audit list and the time the user
// last opened the job page (ADR-0063).
//
// A record is keyed by plugin path plus job id (ADR-0056 clause 8). There is no
// way to delete or edit records by plugin: disabling a plugin leaves its jobs
// as they are (ADR-0056 clause 6). Records never follow a moved repo, so this
// module needs nothing from the scanner or the notes code (ADR-0056 clause 7).

import { mkdir } from 'node:fs/promises';
import type {
  JobHistory,
  JobHistoryDataByKind,
  JobHistoryEntry,
  JobHistoryKind,
  JobHistoryStamp,
  JobJsonValue,
  PluginJobKey,
  PluginJobRecord,
  PluginJobState,
} from '../../shared/types';
import { defaultJsonFs, quarantine, readJson, writeJsonAtomic, type JsonFs } from './atomicJson';
import { assertInsideUserData, jobsJsonPath, resolveStorePaths, type StoreDirs } from './paths';
import { createWriteQueue } from './writeQueue';

/** How many finished jobs a write keeps per repo, and for no-repo jobs (ADR-0056 clause 5). */
export const FINISHED_JOBS_KEPT = 20;

/**
 * How many History entries a job keeps (ADR-0063 clause 3). Past it, `log`
 * and `message` entries go oldest first; every other kind stays, so a job
 * with many questions may hold more.
 */
export const HISTORY_LIMIT = 200;

/** The longest text value a `plugin` History entry keeps, in UTF-16 code units (ADR-0063 clause 4). */
export const HISTORY_TEXT_LIMIT = 4000;

/** The `run` schema's job id pattern. A job id is never used to build a path (ADR-0056 clause 9). */
export const JOB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const ACTIVE_JOB_STATES = ['running', 'waiting', 'cancelling'] as const;
export const FINISHED_JOB_STATES = ['done', 'failed', 'cancelled'] as const;
export type FinishedJobState = (typeof FINISHED_JOB_STATES)[number];
export type JobState = PluginJobState;
const JOB_STATES: readonly JobState[] = [...ACTIVE_JOB_STATES, ...FINISHED_JOB_STATES];

// The renderer reads records over IPC, so their types live in the shared file.
export type JsonValue = JobJsonValue;
export type JobKey = PluginJobKey;
/** One record. Pruning orders records by `startedAt`. */
export type JobRecord = PluginJobRecord;

export interface StartJobRequest {
  pluginPath: string;
  actionId: string;
  repo: string | null;
  input: JsonValue;
}

/** Spawns `run` and resolves to the job id the plugin printed. */
export type SpawnRun = () => Promise<string>;

export type StartJobResult =
  | { kind: 'STARTED'; job: JobRecord }
  | { kind: 'DUPLICATE'; jobId: string }
  /**
   * Nothing was stored. `SPAWN_FAILED`: `spawnRun` threw. `INVALID_JOB_ID`:
   * the id fails `JOB_ID_RE`. `JOB_ID_IN_USE`: this plugin already has a
   * record with that id.
   */
  | { kind: 'ERROR'; code: 'SPAWN_FAILED' | 'INVALID_JOB_ID' | 'JOB_ID_IN_USE'; message: string };

/** `STALE`: no record has that key. `INVALID_STATE`: the state, or the `markOpened` time, is not allowed. */
export type JobUpdateResult = 'OK' | 'STALE' | 'INVALID_STATE';

export interface JobStore {
  readonly file: string;
  /**
   * Every stored record, read outside the write queue. A missing, unparsable
   * or non-array file gives `[]` and stays as it is.
   */
  listJobs(): Promise<JobRecord[]>;
  getJob(key: JobKey): Promise<JobRecord | 'STALE'>;
  /**
   * In the write queue: returns `DUPLICATE` without calling `spawnRun` when a
   * `running` or `waiting` record has the same plugin path, action id, repo
   * and input (ADR-0057 clause 10). Otherwise calls `spawnRun` and stores a
   * `running` record for the id it returns.
   */
  startJob(request: StartJobRequest, spawnRun: SpawnRun): Promise<StartJobResult>;
  /**
   * In the write queue: sets the state of the record with `key`. A move to
   * `running`, `waiting` or `cancelling` also drops any outcome and summary.
   */
  setState(key: JobKey, state: JobState): Promise<JobUpdateResult>;
  /**
   * In the write queue: sets the record with `key` to the active `state` only
   * while its stored state is still active. Returns `FINISHED`, and writes
   * nothing, when the record is already `done`, `failed` or `cancelled`.
   * `INVALID_STATE`: `state` is not `running`, `waiting` or `cancelling`.
   */
  setStateIfActive(key: JobKey, state: JobState): Promise<JobUpdateResult | 'FINISHED'>;
  /**
   * In the write queue: stores a `done` event's result. `state` must be
   * `done`, `failed` or `cancelled`.
   */
  setDone(key: JobKey, state: FinishedJobState, outcome: string, summary: string): Promise<JobUpdateResult>;
  /**
   * In the write queue: appends `entries` to the record's History in call
   * order, in one write, and changes nothing else. Use it to record a user
   * action that changes no job state, such as a message. Callers pass only entries from validated events or
   * successful user calls (ADR-0063 clause 5).
   */
  appendHistory(key: JobKey, entries: readonly JobHistoryEntry[]): Promise<JobUpdateResult>;
  /**
   * In the write queue: applies one `events` batch in one write. Sets each of
   * `state`, `outcome` and `summary` that is given, then appends `entries`.
   * A move to an active state drops any stored outcome and summary first, as
   * `setState` does. `INVALID_STATE`: `state` is not a job state.
   */
  applyEventBatch(key: JobKey, batch: EventBatch): Promise<JobUpdateResult>;
  /**
   * In the write queue: sets only the record's `lastOpenedAt` (ADR-0063
   * clause 6). `INVALID_STATE`, with no write: `at` is not a finite number.
   */
  markOpened(key: JobKey, at: number): Promise<JobUpdateResult>;
}

export interface EventBatch {
  state?: JobState;
  outcome?: string;
  summary?: string;
  entries: readonly JobHistoryEntry[];
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isJobState = (value: unknown): value is JobState => JOB_STATES.includes(value as JobState);

const isFinished = (state: JobState): boolean => (FINISHED_JOB_STATES as readonly string[]).includes(state);

const RECORD_KEYS = new Set([
  'pluginPath',
  'jobId',
  'actionId',
  'input',
  'repo',
  'startedAt',
  'state',
  'outcome',
  'summary',
  'history',
  'lastOpenedAt',
]);

const isString = (value: unknown): value is string => typeof value === 'string';

// Keeps a whole surrogate pair together, so a cut never leaves half a character.
const cutText = (text: string): string => {
  if (text.length <= HISTORY_TEXT_LIMIT) return text;
  const cut = text.slice(0, HISTORY_TEXT_LIMIT);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
};

type DataReader<K extends JobHistoryKind> = (
  data: Record<string, unknown>,
  text: (value: string) => string,
) => JobHistoryDataByKind[K] | null;

// Each reader rebuilds the data from the fields its kind has, so a `pid`, raw
// event JSON or any other extra field never reaches the file (ADR-0063 clause 2).
const DATA_READERS: { [K in JobHistoryKind]: DataReader<K> } = {
  start: ({ input }, text) => {
    if (!Array.isArray(input)) return null;
    const pairs: { label: string; value: string }[] = [];
    for (const pair of input) {
      if (!isPlainObject(pair) || !isString(pair.label) || !isString(pair.value)) return null;
      pairs.push({ label: text(pair.label), value: text(pair.value) });
    }
    return { input: pairs };
  },
  log: ({ text: value }, text) => (isString(value) ? { text: text(value) } : null),
  message: ({ text: value }, text) => (isString(value) ? { text: text(value) } : null),
  question: ({ decisionId, title, options, summary, detail }, text) => {
    if (!isString(decisionId) || !isString(title) || !isString(summary) || !isString(detail)) return null;
    if (!Array.isArray(options)) return null;
    const read: { id: string; label: string }[] = [];
    for (const option of options) {
      if (!isPlainObject(option) || !isString(option.id) || !isString(option.label)) return null;
      read.push({ id: text(option.id), label: text(option.label) });
    }
    return { decisionId: text(decisionId), title: text(title), options: read, summary: text(summary), detail: text(detail) };
  },
  answer: ({ decisionId, title, choice, notes }, text) =>
    isString(decisionId) && isString(title) && isString(choice) && isString(notes)
      ? { decisionId: text(decisionId), title: text(title), choice: text(choice), notes: text(notes) }
      : null,
  cancel: () => ({}),
  end: ({ outcome }, text) => (isString(outcome) ? { outcome: text(outcome) } : null),
};

const isHistoryKind = (value: unknown): value is JobHistoryKind =>
  isString(value) && Object.prototype.hasOwnProperty.call(DATA_READERS, value);

/**
 * Rebuilds an entry from the fields its actor and kind allow, or returns
 * `null` when a field has the wrong type. Text in a `plugin` entry is cut to
 * `HISTORY_TEXT_LIMIT`; `you` and `app` text is kept as given.
 */
export function sanitizeEntry(value: unknown): JobHistoryEntry | null {
  if (!isPlainObject(value) || !isHistoryKind(value.kind) || !isPlainObject(value.data)) return null;
  let stamp: JobHistoryStamp;
  if (value.actor === 'plugin' && isString(value.pluginTime)) {
    stamp = { actor: 'plugin', pluginTime: cutText(value.pluginTime) };
  } else if ((value.actor === 'you' || value.actor === 'app') && Number.isFinite(value.at)) {
    stamp = { actor: value.actor, at: value.at as number };
  } else {
    return null;
  }
  const text = stamp.actor === 'plugin' ? cutText : (same: string) => same;
  const data = DATA_READERS[value.kind](value.data, text);
  if (data === null) return null;
  return { ...stamp, kind: value.kind, data } as JobHistoryEntry;
}

const isDroppable = (entry: JobHistoryEntry): boolean => entry.kind === 'log' || entry.kind === 'message';

/**
 * Drops the oldest `log` and `message` entries until at most `HISTORY_LIMIT`
 * remain, or none of those kinds is left, and adds the number dropped to
 * `dropped`. The rest keep their order.
 */
export function capHistory({ entries, dropped }: JobHistory): JobHistory {
  let excess = entries.length - HISTORY_LIMIT;
  if (excess <= 0) return { entries, dropped };
  const kept = entries.filter((entry) => {
    if (excess > 0 && isDroppable(entry)) {
      excess -= 1;
      return false;
    }
    return true;
  });
  return { entries: kept, dropped: dropped + entries.length - kept.length };
}

// A record written before History existed gets an empty History. Entries that
// fail the check are left out and not added to `dropped`, which counts only
// entries the cap removed (ADR-0063 clause 1). A file edited by hand to hold
// more than `HISTORY_LIMIT` entries is capped here as on a write.
const readHistory = (value: unknown): JobHistory | null => {
  if (value === undefined) return { entries: [], dropped: 0 };
  if (!isPlainObject(value) || !Array.isArray(value.entries)) return null;
  const { dropped } = value;
  if (typeof dropped !== 'number' || !Number.isSafeInteger(dropped) || dropped < 0) return null;
  const entries = value.entries.map(sanitizeEntry).filter((entry) => entry !== null);
  return capHistory({ entries, dropped });
};

// Builds a new record from the allowed fields only, so the file never holds
// any other top-level field (ADR-0063 clause 1). A stored record with an
// unknown field is refused, as before History existed.
function toJobRecord(value: unknown): JobRecord | null {
  if (!isPlainObject(value) || !Object.keys(value).every((key) => RECORD_KEYS.has(key))) return null;
  const { pluginPath, jobId, actionId, input, repo, startedAt, state, outcome, summary, lastOpenedAt } = value;
  const history = readHistory(value.history);
  const valid =
    isString(pluginPath) &&
    isString(jobId) &&
    JOB_ID_RE.test(jobId) &&
    isString(actionId) &&
    'input' in value &&
    (repo === null || isString(repo)) &&
    isString(startedAt) &&
    // Pruning sorts by this time, and NaN would make that order undefined.
    Number.isFinite(Date.parse(startedAt)) &&
    isJobState(state) &&
    (outcome === undefined || isString(outcome)) &&
    (summary === undefined || isString(summary)) &&
    history !== null &&
    (lastOpenedAt === undefined || lastOpenedAt === null || Number.isFinite(lastOpenedAt));
  if (!valid) return null;
  return {
    pluginPath,
    jobId,
    actionId,
    input: input as JobJsonValue,
    repo,
    startedAt,
    state,
    ...(outcome === undefined ? {} : { outcome }),
    ...(summary === undefined ? {} : { summary }),
    history,
    // A record written before `lastOpenedAt` existed has never been opened.
    lastOpenedAt: (lastOpenedAt ?? null) as number | null,
  };
}

const appendEntries = (history: JobHistory, entries: readonly JobHistoryEntry[]): JobHistory => {
  const added = entries.map(sanitizeEntry).filter((entry) => entry !== null);
  return capHistory({ entries: [...history.entries, ...added], dropped: history.dropped });
};

const sameKey = (a: JobKey, b: JobKey): boolean => a.pluginPath === b.pluginPath && a.jobId === b.jobId;

const keyString = (key: JobKey): string => JSON.stringify([key.pluginPath, key.jobId]);

// Sorting keys makes `{a:1,b:2}` and `{b:2,a:1}` the same input. Object.fromEntries
// defines own properties, so a `__proto__` key stays a plain key.
const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys(value[key])]),
  );
};
const canonicalJson = (value: unknown): string => JSON.stringify(sortKeys(value));

/**
 * Keeps, per repo and once for all `null`-repo records, every active record
 * plus the `FINISHED_JOBS_KEPT` newest finished ones by `startedAt`. Kept
 * records stay in file order and are not changed.
 */
export function pruneJobs(records: readonly JobRecord[]): JobRecord[] {
  const finishedByRepo = new Map<string | null, { record: JobRecord; index: number }[]>();
  records.forEach((record, index) => {
    if (!isFinished(record.state)) return;
    const group = finishedByRepo.get(record.repo) ?? [];
    group.push({ record, index });
    finishedByRepo.set(record.repo, group);
  });
  const dropped = new Set<number>();
  for (const group of finishedByRepo.values()) {
    // Newest first; a later file position breaks a tie, since appends go last.
    group.sort((a, b) => Date.parse(b.record.startedAt) - Date.parse(a.record.startedAt) || b.index - a.index);
    for (const { index } of group.slice(FINISHED_JOBS_KEPT)) dropped.add(index);
  }
  return records.filter((_, index) => !dropped.has(index));
}

const copyRecord = (record: JobRecord): JobRecord => structuredClone(record);

export interface JobStoreOptions {
  fs?: JsonFs;
  now?: () => Date;
}

export function createJobStore(
  dirs: Pick<StoreDirs, 'userDataDir'>,
  { fs = defaultJsonFs, now = () => new Date() }: JobStoreOptions = {},
): JobStore {
  const { userDataDir } = resolveStorePaths(dirs);
  const file = jobsJsonPath(userDataDir);
  const enqueue = createWriteQueue();

  // Reads inside the queue move a file that does not parse, or is not an
  // array, aside, as the other stores do. Reads outside the queue only return
  // [] for it, so they never rename the file while a queued write runs.
  const readStored = async (moveBadFile: boolean): Promise<unknown[]> => {
    if (moveBadFile) {
      const result = await readJson(file, fs);
      if (result.kind !== 'ok') return [];
      if (Array.isArray(result.value)) return result.value;
      await quarantine(file, fs);
      return [];
    }
    let text: string;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    try {
      const value: unknown = JSON.parse(text);
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  };

  // A record that fails the shape check, or repeats a key, is left out, and
  // the next write removes it from the file.
  const read = async (moveBadFile = true): Promise<JobRecord[]> => {
    const seen = new Set<string>();
    const records: JobRecord[] = [];
    for (const value of await readStored(moveBadFile)) {
      const record = toJobRecord(value);
      if (record === null || seen.has(keyString(record))) continue;
      seen.add(keyString(record));
      records.push(record);
    }
    return records;
  };

  // Callers run this only inside the queue.
  const write = async (records: readonly JobRecord[]): Promise<void> => {
    assertInsideUserData(file, userDataDir);
    await mkdir(userDataDir, { recursive: true });
    await writeJsonAtomic(file, pruneJobs(records), fs);
  };

  const updateRecord = (key: JobKey, change: (record: JobRecord) => JobRecord): Promise<JobUpdateResult> =>
    enqueue(async () => {
      const records = await read();
      const index = records.findIndex((record) => sameKey(record, key));
      if (index === -1) return 'STALE';
      const next = change(copyRecord(records[index]!));
      if (JSON.stringify(next) === JSON.stringify(records[index])) return 'OK';
      await write(records.map((record, i) => (i === index ? next : record)));
      return 'OK';
    });

  return {
    file,

    async listJobs() {
      return (await read(false)).map(copyRecord);
    },

    async getJob(key) {
      const record = (await read(false)).find((candidate) => sameKey(candidate, key));
      return record === undefined ? 'STALE' : copyRecord(record);
    },

    startJob({ pluginPath, actionId, repo, input }, spawnRun) {
      // Copied now, so a caller that changes its object while the job waits in
      // the queue can't change what is compared or stored.
      const stored = structuredClone(input);
      const canonicalInput = canonicalJson(stored);
      return enqueue(async (): Promise<StartJobResult> => {
        const records = await read();
        const duplicate = records.find(
          (record) =>
            (record.state === 'running' || record.state === 'waiting') &&
            record.pluginPath === pluginPath &&
            record.actionId === actionId &&
            record.repo === repo &&
            canonicalJson(record.input) === canonicalInput,
        );
        if (duplicate !== undefined) return { kind: 'DUPLICATE', jobId: duplicate.jobId };

        let jobId: unknown;
        try {
          jobId = await spawnRun();
        } catch (error) {
          return { kind: 'ERROR', code: 'SPAWN_FAILED', message: error instanceof Error ? error.message : String(error) };
        }
        if (typeof jobId !== 'string' || !JOB_ID_RE.test(jobId)) {
          return { kind: 'ERROR', code: 'INVALID_JOB_ID', message: 'The plugin returned an invalid job id' };
        }
        if (records.some((record) => sameKey(record, { pluginPath, jobId }))) {
          return { kind: 'ERROR', code: 'JOB_ID_IN_USE', message: 'The plugin returned a job id it already used' };
        }
        const job: JobRecord = {
          pluginPath,
          jobId,
          actionId,
          input: stored,
          repo,
          startedAt: now().toISOString(),
          state: 'running',
          history: { entries: [], dropped: 0 },
          lastOpenedAt: null,
        };
        await write([...records, job]);
        return { kind: 'STARTED', job: copyRecord(job) };
      });
    },

    setState(key, state) {
      if (!isJobState(state)) return Promise.resolve('INVALID_STATE');
      return updateRecord(key, (record) => {
        if (isFinished(state)) return { ...record, state };
        // An active job has no done event yet, so an older one's result goes.
        const { outcome: _outcome, summary: _summary, ...rest } = record;
        return { ...rest, state };
      });
    },

    async setStateIfActive(key, state) {
      if (!(ACTIVE_JOB_STATES as readonly string[]).includes(state)) return 'INVALID_STATE';
      let finished = false;
      const result = await updateRecord(key, (record) => {
        finished = isFinished(record.state);
        if (finished) return record;
        const { outcome: _outcome, summary: _summary, ...rest } = record;
        return { ...rest, state };
      });
      return finished ? 'FINISHED' : result;
    },

    setDone(key, state, outcome, summary) {
      if (!(FINISHED_JOB_STATES as readonly string[]).includes(state)) return Promise.resolve('INVALID_STATE');
      return updateRecord(key, (record) => ({ ...record, state, outcome, summary }));
    },

    appendHistory(key, entries) {
      // Copied now, so a caller that changes its entries while the call waits
      // in the queue can't change what is stored.
      const added = structuredClone(entries);
      return updateRecord(key, (record) => ({ ...record, history: appendEntries(record.history, added) }));
    },

    applyEventBatch(key, { state, outcome, summary, entries }) {
      if (state !== undefined && !isJobState(state)) return Promise.resolve('INVALID_STATE');
      const added = structuredClone(entries);
      return updateRecord(key, (record) => {
        let next = record;
        if (state !== undefined) {
          const { outcome: _outcome, summary: _summary, ...rest } = record;
          next = isFinished(state) ? { ...record, state } : { ...rest, state };
        }
        return {
          ...next,
          ...(outcome === undefined ? {} : { outcome }),
          ...(summary === undefined ? {} : { summary }),
          history: appendEntries(next.history, added),
        };
      });
    },

    markOpened(key, at) {
      if (!Number.isFinite(at)) return Promise.resolve('INVALID_STATE');
      return updateRecord(key, (record) => ({ ...record, lastOpenedAt: at }));
    },
  };
}
