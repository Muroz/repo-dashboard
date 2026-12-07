// Holds `jobs.json`, the records of jobs the user started (ADR-0056). The file
// is a JSON array of `JobRecord`s, and this module is its only writer. Every
// change runs in one write queue, reads the file as the last write left it,
// prunes, and replaces the file with a temp-file-and-rename write. A refused or
// unchanged edit writes nothing, so the file exists only once a job started.
//
// A record is keyed by plugin path plus job id (ADR-0056 clause 8). There is no
// way to delete or edit records by plugin: disabling a plugin leaves its jobs
// as they are (ADR-0056 clause 6). Records never follow a moved repo, so this
// module needs nothing from the scanner or the notes code (ADR-0056 clause 7).

import { mkdir } from 'node:fs/promises';
import type { JobJsonValue, PluginJobKey, PluginJobRecord, PluginJobState } from '../../shared/types';
import { defaultJsonFs, quarantine, readJson, writeJsonAtomic, type JsonFs } from './atomicJson';
import { assertInsideUserData, jobsJsonPath, resolveStorePaths, type StoreDirs } from './paths';
import { createWriteQueue } from './writeQueue';

/** How many finished jobs a write keeps per repo, and for no-repo jobs (ADR-0056 clause 5). */
export const FINISHED_JOBS_KEPT = 20;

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

/** `STALE`: no record has that key. `INVALID_STATE`: the state is not allowed here. */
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
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isJobState = (value: unknown): value is JobState => JOB_STATES.includes(value as JobState);

const isFinished = (state: JobState): boolean => (FINISHED_JOB_STATES as readonly string[]).includes(state);

const RECORD_KEYS = new Set(['pluginPath', 'jobId', 'actionId', 'input', 'repo', 'startedAt', 'state', 'outcome', 'summary']);

function isJobRecord(value: unknown): value is JobRecord {
  if (!isPlainObject(value)) return false;
  return (
    Object.keys(value).every((key) => RECORD_KEYS.has(key)) &&
    typeof value.pluginPath === 'string' &&
    typeof value.jobId === 'string' &&
    JOB_ID_RE.test(value.jobId) &&
    typeof value.actionId === 'string' &&
    'input' in value &&
    (value.repo === null || typeof value.repo === 'string') &&
    typeof value.startedAt === 'string' &&
    // Pruning sorts by this time, and NaN would make that order undefined.
    Number.isFinite(Date.parse(value.startedAt)) &&
    isJobState(value.state) &&
    (value.outcome === undefined || typeof value.outcome === 'string') &&
    (value.summary === undefined || typeof value.summary === 'string')
  );
}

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
      if (!isJobRecord(value) || seen.has(keyString(value))) continue;
      seen.add(keyString(value));
      records.push(value);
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
  };
}
