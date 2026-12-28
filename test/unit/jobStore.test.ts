import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { defaultJsonFs, type JsonFs } from '../../src/main/persistence/atomicJson';
import {
  FINISHED_JOBS_KEPT,
  HISTORY_LIMIT,
  HISTORY_TEXT_LIMIT,
  capHistory,
  createJobStore,
  pruneJobs,
  sanitizeEntry,
  type JobRecord,
  type JobState,
  type JobStore,
  type JobStoreOptions,
  type StartJobRequest,
} from '../../src/main/persistence/jobStore';
import { jobsJsonPath } from '../../src/main/persistence/paths';
import { createSettingsStore } from '../../src/main/persistence/settingsStore';
import type { JobHistoryEntry, JobRecord as SharedJobRecord } from '../../src/shared/types';

// The real queue, wrapped so a test can tell whether a file operation runs
// inside a queued task.
const queue = vi.hoisted(() => ({ depth: 0 }));
vi.mock('../../src/main/persistence/writeQueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/persistence/writeQueue')>();
  return {
    createWriteQueue: () => {
      const enqueue = actual.createWriteQueue();
      return <T>(task: () => Promise<T>) =>
        enqueue(async () => {
          queue.depth += 1;
          try {
            return await task();
          } finally {
            queue.depth -= 1;
          }
        });
    },
  };
});

let base: string;
let userDataDir: string;

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'job-store-'));
  userDataDir = path.join(base, 'userData');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const jobsFile = () => path.join(userDataDir, 'jobs.json');
const bytes = () => readFileSync(jobsFile());
const onDisk = (): JobRecord[] => JSON.parse(readFileSync(jobsFile(), 'utf8'));
const seed = (records: unknown) => {
  mkdirSync(userDataDir, { recursive: true });
  writeFileSync(jobsFile(), JSON.stringify(records));
};

// Counts renames, so a test can see whether a call wrote, and records the
// queue depth of each, so a test can see that it wrote inside the queue.
function trackedStore(options: JobStoreOptions = {}): { store: JobStore; renames: () => number; depths: number[] } {
  const depths: number[] = [];
  const fs: JsonFs = {
    ...defaultJsonFs,
    rename: async (from, to) => {
      depths.push(queue.depth);
      return defaultJsonFs.rename(from, to);
    },
  };
  return { store: createJobStore({ userDataDir }, { fs, ...options }), renames: () => depths.length, depths };
}

const PLUGIN = '/plugins/flow';
const REPO = '/repos/a';
const request = (overrides: Partial<StartJobRequest> = {}): StartJobRequest => ({
  pluginPath: PLUGIN,
  actionId: 'deliver',
  repo: REPO,
  input: { a: 1, b: 2 },
  ...overrides,
});

const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();

const record = (overrides: Partial<JobRecord> & { jobId: string }): JobRecord => ({
  pluginPath: PLUGIN,
  actionId: 'deliver',
  input: {},
  repo: REPO,
  startedAt: at(0),
  state: 'done',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
  ...overrides,
});

describe('jobs.json location and writes', () => {
  it('builds the path as userData/jobs.json and refuses a relative userData', () => {
    expect(jobsJsonPath(userDataDir)).toBe(jobsFile());
    expect(createJobStore({ userDataDir }).file).toBe(jobsFile());
    expect(() => jobsJsonPath('userData')).toThrow(/absolute/);
  });

  it('writes only inside the write queue, with a temp file renamed over jobs.json', async () => {
    const renames: { from: string; to: string; depth: number }[] = [];
    const fs: JsonFs = {
      ...defaultJsonFs,
      rename: async (from, to) => {
        renames.push({ from: String(from), to: String(to), depth: queue.depth });
        return defaultJsonFs.rename(from, to);
      },
    };
    const store = createJobStore({ userDataDir }, { fs });
    const started = await store.startJob(request(), async () => 'job-1');
    expect(started.kind).toBe('STARTED');
    await store.setState({ pluginPath: PLUGIN, jobId: 'job-1' }, 'waiting');
    await store.setDone({ pluginPath: PLUGIN, jobId: 'job-1' }, 'done', 'success', 'Shipped');
    expect(renames).toHaveLength(3);
    for (const rename of renames) {
      expect(rename.depth).toBe(1);
      expect(rename.to).toBe(jobsFile());
      expect(path.dirname(rename.from)).toBe(userDataDir);
      expect(path.basename(rename.from)).toMatch(/^jobs\.json\.tmp-/);
    }
  });

  it('leaves the earlier jobs.json bytes unchanged when the rename fails', async () => {
    await createJobStore({ userDataDir }).startJob(request(), async () => 'job-1');
    const before = bytes();
    const failing: JsonFs = { ...defaultJsonFs, rename: vi.fn().mockRejectedValue(new Error('EIO')) };
    const store = createJobStore({ userDataDir }, { fs: failing });
    await expect(store.setState({ pluginPath: PLUGIN, jobId: 'job-1' }, 'waiting')).rejects.toThrow('EIO');
    expect(bytes().equals(before)).toBe(true);
    expect(readdirSync(userDataDir)).toEqual(['jobs.json']);
  });

  it('returns [] for a missing file and does not create it', async () => {
    const store = createJobStore({ userDataDir });
    expect(await store.listJobs()).toEqual([]);
    expect(await store.getJob({ pluginPath: PLUGIN, jobId: 'job-1' })).toBe('STALE');
    expect(existsSync(jobsFile())).toBe(false);
  });

  it.each([
    ['a string', '"not an array"'],
    ['an object', '{"a":1}'],
    ['null', 'null'],
    ['text that does not parse', '{ broken'],
  ])('reads %s as empty, and moves it aside only from inside the queue', async (_name, text) => {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(jobsFile(), text);
    const renames: number[] = [];
    const fs: JsonFs = {
      ...defaultJsonFs,
      rename: async (from, to) => {
        renames.push(queue.depth);
        return defaultJsonFs.rename(from, to);
      },
    };
    const store = createJobStore({ userDataDir }, { fs });
    expect(await store.listJobs()).toEqual([]);
    expect(await store.getJob({ pluginPath: PLUGIN, jobId: 'job-1' })).toBe('STALE');
    expect(readFileSync(jobsFile(), 'utf8')).toBe(text);
    expect(renames).toEqual([]);

    expect(await store.setState({ pluginPath: PLUGIN, jobId: 'job-1' }, 'waiting')).toBe('STALE');
    expect(renames).toEqual([1]);
    expect(existsSync(jobsFile())).toBe(false);
    const backups = readdirSync(userDataDir).filter((name) => name.startsWith('jobs.json.corrupt-'));
    expect(backups).toHaveLength(1);
    expect(readFileSync(path.join(userDataDir, backups[0]!), 'utf8')).toBe(text);
  });

  it('rethrows a read error other than a missing file from outside the queue', async () => {
    const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const fs: JsonFs = { ...defaultJsonFs, readFile: vi.fn().mockRejectedValue(denied) };
    const store = createJobStore({ userDataDir }, { fs });
    await expect(store.listJobs()).rejects.toThrow('EACCES');
    await expect(store.getJob({ pluginPath: PLUGIN, jobId: 'job-1' })).rejects.toThrow('EACCES');
  });

  it('reads a valid file outside the queue without moving it', async () => {
    seed([record({ jobId: 'job-1' })]);
    const before = bytes();
    const { store, renames } = trackedStore();
    expect(await store.listJobs()).toEqual([record({ jobId: 'job-1' })]);
    expect(await store.getJob({ pluginPath: PLUGIN, jobId: 'job-1' })).toEqual(record({ jobId: 'job-1' }));
    expect(renames()).toBe(0);
    expect(bytes().equals(before)).toBe(true);
  });

  // Pruning sorts by startedAt, so a time Date.parse can't read would sort unpredictably.
  it.each<[string, boolean]>([
    ['', false],
    ['yesterday', false],
    ['2026-13-45T00:00:00.000Z', false],
    [at(1), true],
    ['2026-01-01', true],
  ])('keeps a record with startedAt %j: %s', async (startedAt, kept) => {
    const job = record({ jobId: 'job-1', startedAt });
    seed([job]);
    expect(await createJobStore({ userDataDir }).listJobs()).toEqual(kept ? [job] : []);
  });

  it('drops a stored record with a bad shape, an unknown key or a repeated key', async () => {
    const good = record({ jobId: 'good' });
    seed([
      good,
      { ...record({ jobId: 'good' }), state: 'failed' },
      record({ jobId: '../x' }),
      { ...record({ jobId: 'extra' }), pid: 123 },
      { ...record({ jobId: 'bad-state' }), state: 'paused' },
      { ...record({ jobId: 'bad-outcome' }), outcome: 3 },
      'text',
    ]);
    expect(await createJobStore({ userDataDir }).listJobs()).toEqual([good]);
  });
});

describe('record fields', () => {
  it('stores exactly the record keys, and adds outcome and summary only once the job is done', async () => {
    const store = createJobStore({ userDataDir }, { now: () => new Date(at(5)) });
    await store.startJob(request({ repo: null }), async () => 'job-1');
    const [stored] = onDisk();
    expect(Object.keys(stored!).sort()).toEqual(
      ['actionId', 'history', 'input', 'jobId', 'lastOpenedAt', 'pluginPath', 'repo', 'startedAt', 'state'].sort(),
    );
    expect(stored).toEqual({
      pluginPath: PLUGIN,
      jobId: 'job-1',
      actionId: 'deliver',
      input: { a: 1, b: 2 },
      repo: null,
      startedAt: at(5),
      state: 'running',
      history: { entries: [], dropped: 0 },
      lastOpenedAt: null,
    });
    expect(stored).not.toHaveProperty('outcome');
    expect(stored).not.toHaveProperty('summary');

    expect(await store.setDone({ pluginPath: PLUGIN, jobId: 'job-1' }, 'done', 'success', 'Merged')).toBe('OK');
    const [done] = onDisk();
    expect(Object.keys(done!).sort()).toEqual(
      [
        'actionId',
        'history',
        'input',
        'jobId',
        'lastOpenedAt',
        'outcome',
        'pluginPath',
        'repo',
        'startedAt',
        'state',
        'summary',
      ].sort(),
    );
    expect(done).toMatchObject({ state: 'done', outcome: 'success', summary: 'Merged' });
  });

  it('stores the input as it was at the call, not as the caller later changes it', async () => {
    const store = createJobStore({ userDataDir });
    const input = { a: 1 };
    const pending = store.startJob(request({ input }), async () => 'job-1');
    input.a = 2;
    await pending;
    expect(onDisk()[0]!.input).toEqual({ a: 1 });
  });
});

describe('setDone', () => {
  it.each(['done', 'failed', 'cancelled'] as const)('sets state %s with the outcome and summary', async (state) => {
    seed([record({ jobId: 'job-1', state: 'running' }), record({ jobId: 'job-2', state: 'running' })]);
    const store = createJobStore({ userDataDir });
    expect(await store.setDone({ pluginPath: PLUGIN, jobId: 'job-1' }, state, 'out', 'sum')).toBe('OK');
    const [first, second] = onDisk();
    expect(first).toMatchObject({ jobId: 'job-1', state, outcome: 'out', summary: 'sum' });
    expect(second).toEqual(record({ jobId: 'job-2', state: 'running' }));
  });

  it.each(['running', 'waiting', 'cancelling', 'unknown'])('refuses state %s and writes nothing', async (state) => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const before = bytes();
    const { store, renames } = trackedStore();
    const result = await store.setDone({ pluginPath: PLUGIN, jobId: 'job-1' }, state as 'done', 'out', 'sum');
    expect(result).toBe('INVALID_STATE');
    expect(renames()).toBe(0);
    expect(bytes().equals(before)).toBe(true);
  });

  it('returns STALE for an unstored key and writes nothing', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const before = bytes();
    const { store, renames } = trackedStore();
    expect(await store.setDone({ pluginPath: PLUGIN, jobId: 'job-9' }, 'done', 'out', 'sum')).toBe('STALE');
    expect(await store.setDone({ pluginPath: '/plugins/other', jobId: 'job-1' }, 'done', 'out', 'sum')).toBe('STALE');
    expect(renames()).toBe(0);
    expect(bytes().equals(before)).toBe(true);
  });

  it('creates no file for an unstored key when jobs.json is missing', async () => {
    const store = createJobStore({ userDataDir });
    expect(await store.setDone({ pluginPath: PLUGIN, jobId: 'job-1' }, 'done', 'out', 'sum')).toBe('STALE');
    expect(existsSync(jobsFile())).toBe(false);
  });
});

describe('setStateIfActive', () => {
  it.each<[JobState, JobState, string, JobState]>([
    ['running', 'running', 'OK', 'running'],
    ['waiting', 'running', 'OK', 'running'],
    ['running', 'cancelling', 'OK', 'cancelling'],
    ['waiting', 'cancelling', 'OK', 'cancelling'],
    ['cancelling', 'running', 'OK', 'running'],
    ['done', 'running', 'FINISHED', 'done'],
    ['failed', 'cancelling', 'FINISHED', 'failed'],
    ['cancelled', 'running', 'FINISHED', 'cancelled'],
  ])('moves a %s record to %s: returns %s and leaves it %s', async (from, to, result, stored) => {
    seed([record({ jobId: 'job-1', state: from })]);
    const before = bytes();
    const { store, renames } = trackedStore();
    expect(await store.setStateIfActive({ pluginPath: PLUGIN, jobId: 'job-1' }, to)).toBe(result);
    expect(onDisk()[0]?.state).toBe(stored);
    if (result === 'FINISHED') {
      expect(renames()).toBe(0);
      expect(bytes().equals(before)).toBe(true);
    }
  });

  it('drops an outcome and summary left on an active record', async () => {
    seed([record({ jobId: 'job-1', state: 'waiting', outcome: 'done', summary: 'old' })]);
    const store = createJobStore({ userDataDir });
    expect(await store.setStateIfActive({ pluginPath: PLUGIN, jobId: 'job-1' }, 'running')).toBe('OK');
    expect(onDisk()[0]).toEqual(record({ jobId: 'job-1', state: 'running' }));
  });

  it.each(['done', 'failed', 'cancelled', 'paused'])('refuses the target state %s and writes nothing', async (state) => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const before = bytes();
    const { store, renames } = trackedStore();
    expect(await store.setStateIfActive({ pluginPath: PLUGIN, jobId: 'job-1' }, state as JobState)).toBe('INVALID_STATE');
    expect(renames()).toBe(0);
    expect(bytes().equals(before)).toBe(true);
  });

  it('returns STALE for an unstored key and writes nothing', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const { store, renames } = trackedStore();
    expect(await store.setStateIfActive({ pluginPath: PLUGIN, jobId: 'job-9' }, 'running')).toBe('STALE');
    expect(renames()).toBe(0);
  });
});

describe('startJob', () => {
  it('finds {a:1,b:2} as a duplicate of a stored {b:2,a:1} without calling spawnRun', async () => {
    seed([record({ jobId: 'job-1', state: 'running', input: { b: 2, a: 1 } })]);
    const before = bytes();
    const spawnRun = vi.fn(async () => 'job-2');
    const result = await createJobStore({ userDataDir }).startJob(request({ input: { a: 1, b: 2 } }), spawnRun);
    expect(result).toEqual({ kind: 'DUPLICATE', jobId: 'job-1' });
    expect(spawnRun).not.toHaveBeenCalled();
    expect(bytes().equals(before)).toBe(true);
  });

  it('sorts keys at every depth', async () => {
    seed([record({ jobId: 'job-1', state: 'waiting', input: { x: { b: [1, { d: 1, c: 2 }], a: 0 } } })]);
    const spawnRun = vi.fn(async () => 'job-2');
    const result = await createJobStore({ userDataDir }).startJob(
      request({ input: { x: { a: 0, b: [1, { c: 2, d: 1 }] } } }),
      spawnRun,
    );
    expect(result).toEqual({ kind: 'DUPLICATE', jobId: 'job-1' });
    expect(spawnRun).not.toHaveBeenCalled();
  });

  it('calls spawnRun once for two calls started without awaiting the first', async () => {
    const store = createJobStore({ userDataDir });
    const spawnRun = vi.fn(async () => 'job-1');
    const [first, second] = await Promise.all([store.startJob(request(), spawnRun), store.startJob(request(), spawnRun)]);
    expect(spawnRun).toHaveBeenCalledTimes(1);
    expect(first.kind).toBe('STARTED');
    expect(second).toEqual({ kind: 'DUPLICATE', jobId: 'job-1' });
    expect(onDisk()).toHaveLength(1);
  });

  it('starts a second job alongside the first for a different input', async () => {
    const store = createJobStore({ userDataDir });
    await store.startJob(request({ input: { a: 1 } }), async () => 'job-1');
    const spawnRun = vi.fn(async () => 'job-2');
    const result = await store.startJob(request({ input: { a: 2 } }), spawnRun);
    expect(spawnRun).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe('STARTED');
    expect(onDisk().map((job) => [job.jobId, job.input])).toEqual([
      ['job-1', { a: 1 }],
      ['job-2', { a: 2 }],
    ]);
  });

  // Each row changes one term of the duplicate check, so dropping any term fails a row.
  it.each<[string, Partial<StartJobRequest>, JobState]>([
    ['another plugin', { pluginPath: '/plugins/other' }, 'running'],
    ['another action', { actionId: 'review' }, 'running'],
    ['another repo', { repo: '/repos/b' }, 'running'],
    ['no repo', { repo: null }, 'running'],
    ['another input', { input: { a: 1, b: 3 } }, 'running'],
    ['a cancelling record', {}, 'cancelling'],
    ['a done record', {}, 'done'],
    ['a failed record', {}, 'failed'],
    ['a cancelled record', {}, 'cancelled'],
  ])('is not a duplicate of %s', async (_name, overrides, storedState) => {
    seed([record({ jobId: 'job-1', state: storedState, input: { a: 1, b: 2 } })]);
    const spawnRun = vi.fn(async () => 'job-2');
    const result = await createJobStore({ userDataDir }).startJob(request(overrides), spawnRun);
    expect(spawnRun).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe('STARTED');
    expect(onDisk().map((job) => job.jobId)).toEqual(['job-1', 'job-2']);
  });

  it('is a duplicate of a waiting record', async () => {
    seed([record({ jobId: 'job-1', state: 'waiting', input: { a: 1, b: 2 } })]);
    const spawnRun = vi.fn(async () => 'job-2');
    expect(await createJobStore({ userDataDir }).startJob(request(), spawnRun)).toEqual({
      kind: 'DUPLICATE',
      jobId: 'job-1',
    });
    expect(spawnRun).not.toHaveBeenCalled();
  });

  it('writes nothing and returns an error when spawnRun throws', async () => {
    const store = createJobStore({ userDataDir });
    const result = await store.startJob(request(), async () => {
      throw new Error('run exited 1');
    });
    expect(result).toEqual({ kind: 'ERROR', code: 'SPAWN_FAILED', message: 'run exited 1' });
    expect(existsSync(jobsFile())).toBe(false);
  });

  it.each(['../x', '', '-x', 'a/b', 'a'.repeat(65), 'job 1'])('writes nothing for job id %j', async (jobId) => {
    seed([record({ jobId: 'job-1', state: 'running', input: { other: true } })]);
    const before = bytes();
    const { store, renames } = trackedStore();
    const result = await store.startJob(request(), async () => jobId);
    expect(result).toMatchObject({ kind: 'ERROR', code: 'INVALID_JOB_ID' });
    expect(renames()).toBe(0);
    expect(bytes().equals(before)).toBe(true);
  });

  it('accepts a 64-character job id with dots, dashes and underscores', async () => {
    const jobId = `A${'b._-'.repeat(15)}xyz`;
    expect(jobId).toHaveLength(64);
    const result = await createJobStore({ userDataDir }).startJob(request(), async () => jobId);
    expect(result.kind).toBe('STARTED');
  });

  it('writes nothing when the plugin returns a job id it already has a record for', async () => {
    seed([record({ jobId: 'job-1', state: 'done' })]);
    const before = bytes();
    const result = await createJobStore({ userDataDir }).startJob(request(), async () => 'job-1');
    expect(result).toMatchObject({ kind: 'ERROR', code: 'JOB_ID_IN_USE' });
    expect(bytes().equals(before)).toBe(true);
  });

  it('a failed start does not block the queue for the next call', async () => {
    const store = createJobStore({ userDataDir });
    const failing = store.startJob(request(), async () => {
      throw new Error('boom');
    });
    const next = store.startJob(request(), async () => 'job-1');
    expect((await failing).kind).toBe('ERROR');
    expect((await next).kind).toBe('STARTED');
  });
});

describe('pruning', () => {
  it(`keeps every active record plus the ${FINISHED_JOBS_KEPT} newest finished per repo and for no repo`, async () => {
    expect(FINISHED_JOBS_KEPT).toBe(20);
    const finishedStates = ['done', 'failed', 'cancelled'] as const;
    const aFinished = Array.from({ length: 25 }, (_, i) =>
      record({ jobId: `a-${i}`, repo: '/repos/a', startedAt: at(100 + i), state: finishedStates[i % 3]! }),
    );
    const aActive = [
      record({ jobId: 'a-run-1', repo: '/repos/a', startedAt: at(1), state: 'running' }),
      record({ jobId: 'a-run-2', repo: '/repos/a', startedAt: at(2), state: 'running' }),
      // Older than every finished record on its repo.
      record({ jobId: 'a-cancelling', repo: '/repos/a', startedAt: at(0), state: 'cancelling' }),
    ];
    const bFinished = Array.from({ length: 3 }, (_, i) =>
      record({ jobId: `b-${i}`, repo: '/repos/b', startedAt: at(200 + i) }),
    );
    const nullFinished = Array.from({ length: 22 }, (_, i) =>
      record({ jobId: `n-${i}`, repo: null, startedAt: at(300 + i), state: 'failed' }),
    );
    // Reversed file order, so the result depends on startedAt, not position.
    seed([...aFinished.reverse(), ...aActive, ...bFinished, ...nullFinished].reverse());

    // Any write prunes. This one only sets the outcome and summary of one record on repo B.
    const store = createJobStore({ userDataDir });
    expect(await store.setDone({ pluginPath: PLUGIN, jobId: 'b-0' }, 'done', 'ok', 'new summary')).toBe('OK');

    const jobs = onDisk();
    const ids = (repo: string | null) => jobs.filter((job) => job.repo === repo).map((job) => job.jobId);
    expect(ids('/repos/a')).toHaveLength(23);
    expect(ids('/repos/b')).toHaveLength(3);
    expect(ids(null)).toHaveLength(20);
    expect(new Set(ids('/repos/a'))).toEqual(
      new Set(['a-run-1', 'a-run-2', 'a-cancelling', ...Array.from({ length: 20 }, (_, i) => `a-${i + 5}`)]),
    );
    expect(new Set(ids(null))).toEqual(new Set(Array.from({ length: 20 }, (_, i) => `n-${i + 2}`)));
    expect(jobs.find((job) => job.jobId === 'a-cancelling')).toEqual(aActive[2]);
  });

  it('leaves a record whose repo is missing from the latest scan unchanged when another repo prunes', async () => {
    // The store never sees a scan, so a repo that is gone looks like any other.
    const gone = record({ jobId: 'gone-1', repo: '/repos/moved-away', startedAt: at(0), state: 'waiting' });
    const goneDone = record({ jobId: 'gone-2', repo: '/repos/moved-away', startedAt: at(1), outcome: 'x', summary: 'y' });
    const aFinished = Array.from({ length: 21 }, (_, i) => record({ jobId: `a-${i}`, startedAt: at(10 + i) }));
    seed([gone, goneDone, ...aFinished]);
    const store = createJobStore({ userDataDir });
    await store.setState({ pluginPath: PLUGIN, jobId: 'a-20' }, 'failed');
    const jobs = onDisk();
    expect(jobs.filter((job) => job.repo === REPO)).toHaveLength(20);
    expect(jobs.find((job) => job.jobId === 'a-0')).toBeUndefined();
    expect(jobs.filter((job) => job.repo === '/repos/moved-away')).toEqual([gone, goneDone]);
  });

  it('breaks a startedAt tie by keeping the record later in the file', () => {
    const records = Array.from({ length: 21 }, (_, i) => record({ jobId: `a-${i}`, startedAt: at(0) }));
    expect(pruneJobs(records).map((job) => job.jobId)).toEqual(records.slice(1).map((job) => job.jobId));
  });
});

describe('keys', () => {
  it('setState updates only the record with that plugin path and job id', async () => {
    seed([
      record({ jobId: 'job-1', state: 'running', pluginPath: '/plugins/one' }),
      record({ jobId: 'job-1', state: 'running', pluginPath: '/plugins/two' }),
      record({ jobId: 'job-2', state: 'running', pluginPath: '/plugins/one' }),
    ]);
    const store = createJobStore({ userDataDir });
    expect(await store.setState({ pluginPath: '/plugins/two', jobId: 'job-1' }, 'cancelling')).toBe('OK');
    expect(onDisk().map((job) => [job.pluginPath, job.jobId, job.state])).toEqual([
      ['/plugins/one', 'job-1', 'running'],
      ['/plugins/two', 'job-1', 'cancelling'],
      ['/plugins/one', 'job-2', 'running'],
    ]);
    expect(await store.getJob({ pluginPath: '/plugins/one', jobId: 'job-1' })).toMatchObject({ state: 'running' });
    expect(await store.getJob({ pluginPath: '/plugins/two', jobId: 'job-1' })).toMatchObject({ state: 'cancelling' });
  });

  it('getJob and setState return STALE and write nothing for an unstored key', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const before = bytes();
    const { store, renames } = trackedStore();
    expect(await store.getJob({ pluginPath: PLUGIN, jobId: 'job-2' })).toBe('STALE');
    expect(await store.getJob({ pluginPath: '/plugins/other', jobId: 'job-1' })).toBe('STALE');
    expect(await store.setState({ pluginPath: PLUGIN, jobId: 'job-2' }, 'waiting')).toBe('STALE');
    expect(await store.setState({ pluginPath: '/plugins/other', jobId: 'job-1' }, 'waiting')).toBe('STALE');
    expect(renames()).toBe(0);
    expect(bytes().equals(before)).toBe(true);
  });

  it('returns STALE for a key pruned since it was listed', async () => {
    const finished = Array.from({ length: 20 }, (_, i) => record({ jobId: `a-${i}`, startedAt: at(10 + i) }));
    seed([record({ jobId: 'old', startedAt: at(0), state: 'running' }), ...finished]);
    const store = createJobStore({ userDataDir });
    const listed = await store.listJobs();
    expect(listed.map((job) => job.jobId)).toContain('old');
    await store.setDone({ pluginPath: PLUGIN, jobId: 'old' }, 'failed', 'error', 'Crashed');
    const before = bytes();
    expect(await store.getJob({ pluginPath: PLUGIN, jobId: 'old' })).toBe('STALE');
    expect(await store.setState({ pluginPath: PLUGIN, jobId: 'old' }, 'running')).toBe('STALE');
    expect(bytes().equals(before)).toBe(true);
  });

  it('refuses an unknown state and writes nothing', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const before = bytes();
    const { store, renames } = trackedStore();
    expect(await store.setState({ pluginPath: PLUGIN, jobId: 'job-1' }, 'paused' as JobState)).toBe('INVALID_STATE');
    expect(renames()).toBe(0);
    expect(bytes().equals(before)).toBe(true);
  });

  it.each<[JobState, boolean]>([
    ['running', false],
    ['waiting', false],
    ['cancelling', false],
    ['done', true],
    ['failed', true],
    ['cancelled', true],
  ])('setState %s on a done record keeps its outcome and summary: %s', async (state, kept) => {
    const done = record({ jobId: 'job-1', state: 'done', outcome: 'success', summary: 'Merged' });
    seed([done]);
    const store = createJobStore({ userDataDir });
    expect(await store.setState({ pluginPath: PLUGIN, jobId: 'job-1' }, state)).toBe('OK');
    const { outcome: _outcome, summary: _summary, ...withoutResult } = done;
    expect(onDisk()).toEqual([kept ? { ...done, state } : { ...withoutResult, state }]);
  });

  it('writes nothing when the state is already the one asked for', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const { store, renames } = trackedStore();
    expect(await store.setState({ pluginPath: PLUGIN, jobId: 'job-1' }, 'running')).toBe('OK');
    expect(renames()).toBe(0);
  });

  it('getJob and listJobs return copies', async () => {
    seed([record({ jobId: 'job-1', state: 'running', input: { a: 1 } })]);
    const store = createJobStore({ userDataDir });
    const job = await store.getJob({ pluginPath: PLUGIN, jobId: 'job-1' });
    if (job === 'STALE') throw new Error('expected a record');
    (job.input as { a: number }).a = 2;
    expect((await store.listJobs())[0]!.input).toEqual({ a: 1 });
  });
});

describe('plugins and scans', () => {
  it('exports no function that deletes or edits records by plugin', () => {
    const store = createJobStore({ userDataDir });
    expect(Object.keys(store).sort()).toEqual([
      'appendHistory',
      'applyEventBatch',
      'file',
      'getJob',
      'listJobs',
      'markOpened',
      'setDone',
      'setState',
      'setStateIfActive',
      'startJob',
    ]);
  });

  it('leaves jobs.json bytes unchanged when the settings store disables the plugin', async () => {
    const settings = createSettingsStore({ userDataDir, homeDir: path.join(base, 'home') });
    await settings.load();
    expect(await settings.addPlugin({ path: PLUGIN, kind: 'executable' })).toEqual({ ok: true });
    expect(await settings.updatePlugin(PLUGIN, { approvedHashes: { command: 'abc' }, enabled: true })).toEqual({
      ok: true,
    });
    const store = createJobStore({ userDataDir });
    await store.startJob(request(), async () => 'job-1');
    const before = bytes();
    expect(await settings.updatePlugin(PLUGIN, { enabled: false })).toEqual({ ok: true });
    expect(settings.get().plugins[0]!.enabled).toBe(false);
    expect(bytes().equals(before)).toBe(true);
  });

  it('imports nothing from the notes or scan code', () => {
    const source = readFileSync(path.resolve('src/main/persistence/jobStore.ts'), 'utf8');
    const specifiers = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]/g)].map(
      (match) => match[1] ?? match[2]!,
    );
    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) {
      expect(specifier).not.toMatch(/(^|\/)(notes|scan)(\/|$)/);
    }
  });
});

// History entries, one per kind, as the callers build them.
const KEY = { pluginPath: PLUGIN, jobId: 'job-1' };
const startEntry: JobHistoryEntry = {
  actor: 'you',
  at: 1000,
  kind: 'start',
  data: {
    input: [
      { label: 'Branch', value: 'main' },
      { label: 'Dry run', value: 'yes' },
    ],
  },
};
const logEntry = (text: string): JobHistoryEntry => ({ actor: 'plugin', pluginTime: '10:00:01', kind: 'log', data: { text } });
const messageEntry = (text: string): JobHistoryEntry => ({ actor: 'you', at: 2000, kind: 'message', data: { text } });
const questionEntry: JobHistoryEntry = {
  actor: 'plugin',
  pluginTime: '10:00:02',
  kind: 'question',
  data: {
    decisionId: 'd-1',
    title: 'Merge now?',
    options: [
      { id: 'yes', label: 'Merge' },
      { id: 'no', label: 'Wait' },
    ],
    summary: 'Checks **passed**.',
    detail: 'Two files changed.',
  },
};
const answerEntry: JobHistoryEntry = {
  actor: 'you',
  at: 3000,
  kind: 'answer',
  data: { decisionId: 'd-1', title: 'Merge now?', choice: 'yes', notes: 'Go ahead' },
};
const cancelEntry: JobHistoryEntry = { actor: 'you', at: 4000, kind: 'cancel', data: {} };
const endEntry: JobHistoryEntry = { actor: 'app', at: 5000, kind: 'end', data: { outcome: 'success' } };
const ALL_KINDS: JobHistoryEntry[] = [
  startEntry,
  logEntry('Cloning'),
  messageEntry('Use the fast path'),
  questionEntry,
  answerEntry,
  cancelEntry,
  endEntry,
];

const RECORD_FIELDS = [
  'actionId',
  'history',
  'input',
  'jobId',
  'lastOpenedAt',
  'outcome',
  'pluginPath',
  'repo',
  'startedAt',
  'state',
  'summary',
];

describe('History types', () => {
  it('JobRecord adds only history and lastOpenedAt to the ADR-0056 fields', () => {
    expectTypeOf<SharedJobRecord>().toEqualTypeOf<JobRecord>();
    expectTypeOf<keyof SharedJobRecord>().toEqualTypeOf<
      | 'pluginPath'
      | 'jobId'
      | 'actionId'
      | 'input'
      | 'repo'
      | 'startedAt'
      | 'state'
      | 'outcome'
      | 'summary'
      | 'history'
      | 'lastOpenedAt'
    >();
    expectTypeOf<SharedJobRecord['history']>().toEqualTypeOf<{ entries: JobHistoryEntry[]; dropped: number }>();
    expectTypeOf<SharedJobRecord['lastOpenedAt']>().toEqualTypeOf<number | null>();
  });

  it('types the actor, kind and per-kind data of an entry', () => {
    type Of<K extends JobHistoryEntry['kind']> = Extract<JobHistoryEntry, { kind: K }>['data'];
    expectTypeOf<JobHistoryEntry['actor']>().toEqualTypeOf<'you' | 'plugin' | 'app'>();
    expectTypeOf<JobHistoryEntry['kind']>().toEqualTypeOf<
      'start' | 'log' | 'message' | 'question' | 'answer' | 'cancel' | 'end'
    >();
    expectTypeOf<Of<'start'>>().toEqualTypeOf<{ input: { label: string; value: string }[] }>();
    expectTypeOf<Of<'log'>>().toEqualTypeOf<{ text: string }>();
    expectTypeOf<Of<'message'>>().toEqualTypeOf<{ text: string }>();
    expectTypeOf<Of<'question'>>().toEqualTypeOf<{
      decisionId: string;
      title: string;
      options: { id: string; label: string }[];
      summary: string;
      detail: string;
    }>();
    expectTypeOf<Of<'answer'>>().toEqualTypeOf<{ decisionId: string; title: string; choice: string; notes: string }>();
    expectTypeOf<Of<'cancel'>>().toEqualTypeOf<Record<string, never>>();
    expectTypeOf<Of<'end'>>().toEqualTypeOf<{ outcome: string }>();
  });

  it('gives you and app entries an app-clock at, and plugin entries a pluginTime and no at', () => {
    type AppClock = Extract<JobHistoryEntry, { actor: 'you' | 'app' }>;
    type FromPlugin = Extract<JobHistoryEntry, { actor: 'plugin' }>;
    expectTypeOf<AppClock['actor']>().toEqualTypeOf<'you' | 'app'>();
    expectTypeOf<AppClock['at']>().toEqualTypeOf<number>();
    expectTypeOf<AppClock>().not.toHaveProperty('pluginTime');
    expectTypeOf<FromPlugin['pluginTime']>().toEqualTypeOf<string>();
    expectTypeOf<FromPlugin>().not.toHaveProperty('at');
  });
});

describe('History entries on disk', () => {
  it('stores one entry of each kind with its data, at and pluginTime as given', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const store = createJobStore({ userDataDir });
    expect(await store.appendHistory(KEY, ALL_KINDS)).toBe('OK');
    const [stored] = onDisk();
    expect(stored!.history).toEqual({ entries: ALL_KINDS, dropped: 0 });
    for (const entry of stored!.history.entries) {
      if (entry.actor === 'plugin') {
        expect(Object.keys(entry).sort()).toEqual(['actor', 'data', 'kind', 'pluginTime']);
      } else {
        expect(Object.keys(entry).sort()).toEqual(['actor', 'at', 'data', 'kind']);
      }
    }
  });

  it('drops fields the kind does not have, such as pid and raw, at the top and in data', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const { store } = trackedStore();
    const withExtras = [
      { ...logEntry('Cloning'), pid: 4242, raw: '{"type":"log"}', at: 7 },
      { ...answerEntry, pluginTime: '10:00', data: { ...answerEntry.data, pid: 4242, raw: { seq: 1 } } },
      { ...startEntry, data: { input: [{ label: 'Branch', value: 'main', raw: 'x' }] } },
      { ...questionEntry, data: { ...questionEntry.data, options: [{ id: 'yes', label: 'Merge', pid: 1 }], extra: 1 } },
      { ...cancelEntry, data: { pid: 4242 } },
    ] as unknown as JobHistoryEntry[];
    expect(await store.applyEventBatch(KEY, { entries: withExtras })).toBe('OK');
    expect(await store.appendHistory(KEY, [{ ...endEntry, raw: 'x' } as JobHistoryEntry])).toBe('OK');
    const text = readFileSync(jobsFile(), 'utf8');
    expect(text).not.toMatch(/pid|raw|extra/);
    expect(onDisk()[0]!.history.entries).toEqual([
      logEntry('Cloning'),
      answerEntry,
      { ...startEntry, data: { input: [{ label: 'Branch', value: 'main' }] } },
      { ...questionEntry, data: { ...questionEntry.data, options: [{ id: 'yes', label: 'Merge' }] } },
      cancelEntry,
      endEntry,
    ]);
  });

  it.each<[string, unknown]>([
    ['a string', 'log'],
    ['null', null],
    ['an unknown kind', { ...logEntry('x'), kind: 'decision' }],
    ['an inherited kind name', { ...logEntry('x'), kind: 'toString' }],
    ['data that is not an object', { ...logEntry('x'), data: 'x' }],
    ['an unknown actor', { ...logEntry('x'), actor: 'system' }],
    ['a plugin entry with no pluginTime', { actor: 'plugin', at: 1, kind: 'log', data: { text: 'x' } }],
    ['a you entry with no at', { actor: 'you', pluginTime: '10:00', kind: 'message', data: { text: 'x' } }],
    ['an app entry with a NaN at', { ...endEntry, at: Number.NaN }],
    ['a start entry whose input is not a list', { ...startEntry, data: { input: { Branch: 'main' } } }],
    ['a start entry with a number value', { ...startEntry, data: { input: [{ label: 'Count', value: 3 }] } }],
    ['a log entry with no text', { ...logEntry('x'), data: {} }],
    ['a message entry with a number text', { ...messageEntry('x'), data: { text: 1 } }],
    ['a question with no detail', { ...questionEntry, data: { ...questionEntry.data, detail: undefined } }],
    ['a question whose options are not a list', { ...questionEntry, data: { ...questionEntry.data, options: {} } }],
    ['a question with a bad option', { ...questionEntry, data: { ...questionEntry.data, options: [{ id: 'yes' }] } }],
    ['an answer with no notes', { ...answerEntry, data: { ...answerEntry.data, notes: null } }],
    ['an end entry with no outcome', { ...endEntry, data: {} }],
  ])('refuses %s', (_name, value) => {
    expect(sanitizeEntry(value)).toBeNull();
  });

  it('leaves an entry that fails the check out of the write and keeps the rest', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const store = createJobStore({ userDataDir });
    const bad = { ...endEntry, data: {} } as unknown as JobHistoryEntry;
    expect(await store.appendHistory(KEY, [logEntry('a'), bad, logEntry('b')])).toBe('OK');
    expect(onDisk()[0]!.history.entries).toEqual([logEntry('a'), logEntry('b')]);
  });

  it('stores the entries as they were at the call, not as the caller later changes them', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const store = createJobStore({ userDataDir });
    const entry = { actor: 'plugin' as const, pluginTime: '10:00', kind: 'log' as const, data: { text: 'before' } };
    const pending = store.appendHistory(KEY, [entry]);
    entry.data.text = 'after';
    await pending;
    expect(onDisk()[0]!.history.entries).toEqual([{ ...entry, data: { text: 'before' } }]);
  });

  it('stores the entries applyEventBatch got as they were at the call', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const store = createJobStore({ userDataDir });
    const entry = { actor: 'plugin' as const, pluginTime: '10:00', kind: 'log' as const, data: { text: 'before' } };
    const pending = store.applyEventBatch(KEY, { entries: [entry] });
    entry.data.text = 'after';
    await pending;
    expect(onDisk()[0]!.history.entries).toEqual([{ ...entry, data: { text: 'before' } }]);
  });
});

describe('History cap', () => {
  it(`keeps ${HISTORY_LIMIT} entries`, () => {
    expect(HISTORY_LIMIT).toBe(200);
  });

  it('drops the oldest log and message entries, keeps every other kind and counts the drop', async () => {
    const entries: JobHistoryEntry[] = [
      startEntry,
      ...Array.from({ length: 100 }, (_, i) => logEntry(`log-${i}`)),
      questionEntry,
      ...Array.from({ length: 50 }, (_, i) => messageEntry(`msg-${i}`)),
      answerEntry,
      ...Array.from({ length: 47 }, (_, i) => logEntry(`late-${i}`)),
    ];
    expect(entries).toHaveLength(HISTORY_LIMIT);
    seed([record({ jobId: 'job-1', state: 'running', history: { entries, dropped: 5 } })]);
    const store = createJobStore({ userDataDir });

    expect(await store.appendHistory(KEY, [logEntry('new'), cancelEntry])).toBe('OK');
    let history = onDisk()[0]!.history;
    expect(history.entries).toHaveLength(HISTORY_LIMIT);
    expect(history.dropped).toBe(7);
    expect(history.entries.slice(0, 2)).toEqual([startEntry, logEntry('log-2')]);
    expect(history.entries.slice(-2)).toEqual([logEntry('new'), cancelEntry]);

    // An events batch caps the same way, and messages go once the earlier logs are gone.
    const moreLogs = Array.from({ length: 99 }, (_, i) => logEntry(`more-${i}`));
    expect(await store.applyEventBatch(KEY, { state: 'done', entries: [...moreLogs, endEntry] })).toBe('OK');
    history = onDisk()[0]!.history;
    expect(history.entries).toHaveLength(HISTORY_LIMIT);
    expect(history.dropped).toBe(107);
    const kinds = history.entries.map((entry) => entry.kind);
    expect(kinds.filter((kind) => kind === 'log')).toHaveLength(147);
    expect(kinds.filter((kind) => kind === 'message')).toHaveLength(48);
    for (const kept of [startEntry, questionEntry, answerEntry, cancelEntry, endEntry]) {
      expect(history.entries).toContainEqual(kept);
    }
    expect(history.entries[0]).toEqual(startEntry);
    expect(history.entries[1]).toEqual(questionEntry);
    expect(history.entries[2]).toEqual(messageEntry('msg-2'));
  });

  it('leaves a History at the limit unchanged', () => {
    const entries = Array.from({ length: HISTORY_LIMIT }, (_, i) => logEntry(`log-${i}`));
    expect(capHistory({ entries, dropped: 3 })).toEqual({ entries, dropped: 3 });
  });

  it('drops only as many logs as it is over the limit', () => {
    const questions = Array.from({ length: HISTORY_LIMIT }, () => questionEntry);
    const history = capHistory({ entries: [logEntry('a'), ...questions, logEntry('b')], dropped: 0 });
    expect(history).toEqual({ entries: questions, dropped: 2 });
    const twoOver = capHistory({ entries: [logEntry('a'), logEntry('b'), logEntry('c'), ...questions.slice(1)], dropped: 0 });
    expect(twoOver).toEqual({ entries: [logEntry('c'), ...questions.slice(1)], dropped: 2 });
  });

  it('keeps every protected entry when too few log and message entries are left to drop', () => {
    const questions = Array.from({ length: HISTORY_LIMIT + 1 }, () => questionEntry);
    expect(capHistory({ entries: [...questions, logEntry('a')], dropped: 1 })).toEqual({ entries: questions, dropped: 2 });
    expect(capHistory({ entries: questions, dropped: 0 })).toEqual({ entries: questions, dropped: 0 });
  });
});

describe('History text limit', () => {
  const long = 'x'.repeat(HISTORY_TEXT_LIMIT + 10);
  const cut = 'x'.repeat(HISTORY_TEXT_LIMIT);

  it('cuts every text value in a plugin entry to the limit', () => {
    expect(HISTORY_TEXT_LIMIT).toBeGreaterThan(0);
    expect(sanitizeEntry(logEntry(long))).toEqual(logEntry(cut));
    expect(sanitizeEntry({ ...logEntry('x'), pluginTime: long })).toEqual({ ...logEntry('x'), pluginTime: cut });
    const question = {
      ...questionEntry,
      data: { decisionId: long, title: long, options: [{ id: long, label: long }], summary: long, detail: long },
    };
    expect(sanitizeEntry(question)).toEqual({
      ...questionEntry,
      data: { decisionId: cut, title: cut, options: [{ id: cut, label: cut }], summary: cut, detail: cut },
    });
    const pluginMessage = { actor: 'plugin', pluginTime: '10:00', kind: 'message', data: { text: long } };
    expect(sanitizeEntry(pluginMessage)).toEqual({ ...pluginMessage, data: { text: cut } });
    const pluginStart = { actor: 'plugin', pluginTime: '10:00', kind: 'start', data: { input: [{ label: long, value: long }] } };
    expect(sanitizeEntry(pluginStart)).toEqual({ ...pluginStart, data: { input: [{ label: cut, value: cut }] } });
    const pluginEnd = { actor: 'plugin', pluginTime: '10:00', kind: 'end', data: { outcome: long } };
    expect(sanitizeEntry(pluginEnd)).toEqual({ ...pluginEnd, data: { outcome: cut } });
    const pluginAnswer = { actor: 'plugin', pluginTime: '10:00', kind: 'answer', data: { decisionId: long, title: long, choice: long, notes: long } };
    expect(sanitizeEntry(pluginAnswer)).toEqual({
      ...pluginAnswer,
      data: { decisionId: cut, title: cut, choice: cut, notes: cut },
    });
  });

  it('keeps text at the limit, and never splits a surrogate pair', () => {
    expect(sanitizeEntry(logEntry(cut))).toEqual(logEntry(cut));
    const emoji = `${'x'.repeat(HISTORY_TEXT_LIMIT - 1)}\u{1F600}`;
    expect(sanitizeEntry(logEntry(emoji))).toEqual(logEntry('x'.repeat(HISTORY_TEXT_LIMIT - 1)));
  });

  it('stores you and app text as given', () => {
    expect(sanitizeEntry(messageEntry(long))).toEqual(messageEntry(long));
    const notes = { ...answerEntry, data: { ...answerEntry.data, notes: long } };
    expect(sanitizeEntry(notes)).toEqual(notes);
    const appEnd = { ...endEntry, data: { outcome: long } };
    expect(sanitizeEntry(appEnd)).toEqual(appEnd);
  });

  it('cuts plugin text on the way to the file', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const store = createJobStore({ userDataDir });
    expect(await store.applyEventBatch(KEY, { entries: [logEntry(long)] })).toBe('OK');
    expect(onDisk()[0]!.history.entries).toEqual([logEntry(cut)]);
  });
});

describe('appendHistory', () => {
  it('appends several entries in call order in one queued write and changes no state, outcome or summary', async () => {
    const before = record({ jobId: 'job-1', state: 'done', outcome: 'success', summary: 'Merged' });
    seed([before, record({ jobId: 'job-2', state: 'running' })]);
    const { store, depths } = trackedStore();
    expect(await store.appendHistory(KEY, [messageEntry('one'), messageEntry('two'), cancelEntry])).toBe('OK');
    expect(depths).toEqual([1]);
    const [first, second] = onDisk();
    expect(first).toEqual({
      ...before,
      history: { entries: [messageEntry('one'), messageEntry('two'), cancelEntry], dropped: 0 },
    });
    expect(second).toEqual(record({ jobId: 'job-2', state: 'running' }));

    expect(await store.appendHistory(KEY, [messageEntry('three')])).toBe('OK');
    expect(depths).toEqual([1, 1]);
    expect(onDisk()[0]!.history.entries.map((entry) => (entry.kind === 'message' ? entry.data.text : entry.kind))).toEqual([
      'one',
      'two',
      'cancel',
      'three',
    ]);
  });

  it('writes nothing for an empty list', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const { store, renames } = trackedStore();
    expect(await store.appendHistory(KEY, [])).toBe('OK');
    expect(renames()).toBe(0);
  });
});

describe('applyEventBatch', () => {
  it('sets waiting and adds a question entry in one queued write', async () => {
    seed([record({ jobId: 'job-1', state: 'running', history: { entries: [startEntry], dropped: 0 } })]);
    const { store, depths } = trackedStore();
    const batch = { state: 'waiting' as const, entries: [logEntry('Checks passed'), questionEntry] };
    expect(await store.applyEventBatch(KEY, batch)).toBe('OK');
    expect(depths).toEqual([1]);
    expect(onDisk()).toEqual([
      record({
        jobId: 'job-1',
        state: 'waiting',
        history: { entries: [startEntry, logEntry('Checks passed'), questionEntry], dropped: 0 },
      }),
    ]);
  });

  it('sets done with the outcome and summary and adds plugin entries and an app end entry in one queued write', async () => {
    seed([record({ jobId: 'job-1', state: 'running', history: { entries: [startEntry], dropped: 0 } })]);
    const { store, depths } = trackedStore();
    const entries = [logEntry('Pushing'), logEntry('Merged'), endEntry];
    expect(
      await store.applyEventBatch(KEY, { state: 'done', outcome: 'success', summary: 'Merged #12', entries }),
    ).toBe('OK');
    expect(depths).toEqual([1]);
    const [stored] = onDisk();
    expect(stored).toEqual(
      record({
        jobId: 'job-1',
        state: 'done',
        outcome: 'success',
        summary: 'Merged #12',
        history: { entries: [startEntry, ...entries], dropped: 0 },
      }),
    );
    expect(Object.keys(stored!).sort()).toEqual(RECORD_FIELDS);
  });

  it('sets only the fields given', async () => {
    seed([record({ jobId: 'job-1', state: 'done', outcome: 'success', summary: 'Merged' })]);
    const store = createJobStore({ userDataDir });
    expect(await store.applyEventBatch(KEY, { summary: 'Merged #12', entries: [] })).toBe('OK');
    expect(onDisk()[0]).toEqual(record({ jobId: 'job-1', state: 'done', outcome: 'success', summary: 'Merged #12' }));
    expect(await store.applyEventBatch(KEY, { outcome: 'partial', entries: [] })).toBe('OK');
    expect(onDisk()[0]).toEqual(record({ jobId: 'job-1', state: 'done', outcome: 'partial', summary: 'Merged #12' }));
    expect(await store.applyEventBatch(KEY, { state: 'failed', entries: [] })).toBe('OK');
    expect(onDisk()[0]).toEqual(record({ jobId: 'job-1', state: 'failed', outcome: 'partial', summary: 'Merged #12' }));
  });

  it('drops a stored outcome and summary on a move to an active state', async () => {
    seed([record({ jobId: 'job-1', state: 'done', outcome: 'success', summary: 'Merged' })]);
    const store = createJobStore({ userDataDir });
    expect(await store.applyEventBatch(KEY, { state: 'running', entries: [logEntry('again')] })).toBe('OK');
    expect(onDisk()[0]).toEqual(
      record({ jobId: 'job-1', state: 'running', history: { entries: [logEntry('again')], dropped: 0 } }),
    );
  });

  it('refuses an unknown state and writes nothing', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const before = bytes();
    const { store, renames } = trackedStore();
    expect(await store.applyEventBatch(KEY, { state: 'paused' as JobState, entries: [logEntry('x')] })).toBe(
      'INVALID_STATE',
    );
    expect(renames()).toBe(0);
    expect(bytes().equals(before)).toBe(true);
  });

  it('writes nothing for a batch that changes nothing', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const { store, renames } = trackedStore();
    expect(await store.applyEventBatch(KEY, { state: 'running', entries: [] })).toBe('OK');
    expect(renames()).toBe(0);
  });
});

describe('markOpened', () => {
  it('sets only lastOpenedAt in one queued write', async () => {
    const before = record({ jobId: 'job-1', state: 'done', outcome: 'success', summary: 'Merged' });
    seed([before]);
    const { store, depths } = trackedStore();
    expect(await store.markOpened(KEY, 1_767_225_600_000)).toBe('OK');
    expect(depths).toEqual([1]);
    expect(onDisk()).toEqual([{ ...before, lastOpenedAt: 1_767_225_600_000 }]);
    expect(await store.markOpened(KEY, 1_767_225_700_000)).toBe('OK');
    expect(onDisk()[0]!.lastOpenedAt).toBe(1_767_225_700_000);
  });

  it.each<[string, number, 'OK' | 'INVALID_STATE']>([
    ['NaN', Number.NaN, 'INVALID_STATE'],
    ['Infinity', Number.POSITIVE_INFINITY, 'INVALID_STATE'],
    ['-Infinity', Number.NEGATIVE_INFINITY, 'INVALID_STATE'],
    ['a string', '1000' as unknown as number, 'INVALID_STATE'],
    ['null', null as unknown as number, 'INVALID_STATE'],
    ['zero', 0, 'OK'],
    ['an ordinary time', 1_767_225_600_000, 'OK'],
  ])('given %s, returns %s and writes only a finite time', async (_name, at, result) => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const before = bytes();
    const { store, renames } = trackedStore();
    expect(await store.markOpened(KEY, at)).toBe(result);
    if (result === 'OK') {
      expect(onDisk()[0]!.lastOpenedAt).toBe(at);
    } else {
      expect(renames()).toBe(0);
      expect(bytes().equals(before)).toBe(true);
    }
  });
});

describe('History keys', () => {
  const calls: [string, (store: JobStore, key: typeof KEY) => Promise<unknown>][] = [
    ['appendHistory', (store, key) => store.appendHistory(key, [messageEntry('x')])],
    ['applyEventBatch', (store, key) => store.applyEventBatch(key, { state: 'done', entries: [endEntry] })],
    ['markOpened', (store, key) => store.markOpened(key, 1000)],
  ];

  it.each(calls)('%s returns STALE for an unstored key and writes nothing', async (_name, call) => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const before = bytes();
    const { store, renames } = trackedStore();
    expect(await call(store, { pluginPath: PLUGIN, jobId: 'job-9' })).toBe('STALE');
    expect(await call(store, { pluginPath: '/plugins/other', jobId: 'job-1' })).toBe('STALE');
    expect(renames()).toBe(0);
    expect(bytes().equals(before)).toBe(true);
  });

  it.each(calls)('%s returns STALE for a key pruned since it was listed', async (_name, call) => {
    const finished = Array.from({ length: FINISHED_JOBS_KEPT }, (_, i) => record({ jobId: `a-${i}`, startedAt: at(10 + i) }));
    seed([record({ jobId: 'old', startedAt: at(0), state: 'running' }), ...finished]);
    const store = createJobStore({ userDataDir });
    expect((await store.listJobs()).map((job) => job.jobId)).toContain('old');
    await store.setDone({ pluginPath: PLUGIN, jobId: 'old' }, 'failed', 'error', 'Crashed');
    const before = bytes();
    expect(await call(store, { pluginPath: PLUGIN, jobId: 'old' })).toBe('STALE');
    expect(bytes().equals(before)).toBe(true);
  });

  it.each(calls)('%s creates no file when jobs.json is missing', async (_name, call) => {
    const store = createJobStore({ userDataDir });
    expect(await call(store, KEY)).toBe('STALE');
    expect(existsSync(jobsFile())).toBe(false);
  });
});

describe('History in stored records', () => {
  it('loads a record written without history or lastOpenedAt with empty defaults', async () => {
    const { history: _history, lastOpenedAt: _lastOpenedAt, ...legacy } = record({ jobId: 'job-1', state: 'running' });
    seed([legacy]);
    const store = createJobStore({ userDataDir });
    expect(await store.listJobs()).toEqual([record({ jobId: 'job-1', state: 'running' })]);
    expect(await store.markOpened(KEY, 9)).toBe('OK');
    expect(onDisk()).toEqual([record({ jobId: 'job-1', state: 'running', lastOpenedAt: 9 })]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['history that is not an object', { history: [] }],
    ['entries that are not a list', { history: { entries: {}, dropped: 0 } }],
    ['a negative dropped count', { history: { entries: [], dropped: -1 } }],
    ['a fractional dropped count', { history: { entries: [], dropped: 1.5 } }],
    ['a missing dropped count', { history: { entries: [] } }],
    ['a text lastOpenedAt', { lastOpenedAt: 'yesterday' }],
  ])('drops a stored record with %s', async (_name, change) => {
    const good = record({ jobId: 'good' });
    seed([good, { ...record({ jobId: 'bad' }), ...change }]);
    expect(await createJobStore({ userDataDir }).listJobs()).toEqual([good]);
  });

  it('leaves a stored entry that fails the check out, and keeps the record', async () => {
    seed([{ ...record({ jobId: 'job-1' }), history: { entries: [logEntry('a'), { kind: 'pid' }, endEntry], dropped: 2 } }]);
    expect(await createJobStore({ userDataDir }).listJobs()).toEqual([
      record({ jobId: 'job-1', history: { entries: [logEntry('a'), endEntry], dropped: 2 } }),
    ]);
  });

  const logs = (count: number, from = 0): JobHistoryEntry[] =>
    Array.from({ length: count }, (_, i) => logEntry(`log-${from + i}`));
  it.each<[string, unknown[], number, { entries: JobHistoryEntry[]; dropped: number }]>([
    ['a History at the limit', logs(HISTORY_LIMIT), 1, { entries: logs(HISTORY_LIMIT), dropped: 1 }],
    ['a History one over the limit', logs(HISTORY_LIMIT + 1), 1, { entries: logs(HISTORY_LIMIT, 1), dropped: 2 }],
    [
      'a History over the limit with protected entries',
      [startEntry, ...logs(HISTORY_LIMIT + 2), endEntry],
      0,
      { entries: [startEntry, ...logs(HISTORY_LIMIT - 2, 4), endEntry], dropped: 4 },
    ],
    [
      'a History at the limit once a bad entry is left out',
      [...logs(HISTORY_LIMIT), { kind: 'pid' }],
      3,
      { entries: logs(HISTORY_LIMIT), dropped: 3 },
    ],
  ])('caps %s on load and counts only cap drops', async (_name, entries, dropped, expected) => {
    seed([{ ...record({ jobId: 'job-1' }), history: { entries, dropped } }]);
    const store = createJobStore({ userDataDir });
    expect(await store.listJobs()).toEqual([record({ jobId: 'job-1', history: expected })]);
    expect(await store.markOpened(KEY, 1)).toBe('OK');
    expect(onDisk()[0]!.history).toEqual(expected);
  });

  it('writes no top-level field beyond the record fields', async () => {
    seed([record({ jobId: 'job-1', state: 'running' })]);
    const store = createJobStore({ userDataDir });
    await store.appendHistory(KEY, [messageEntry('x')]);
    await store.applyEventBatch(KEY, { state: 'done', outcome: 'success', summary: 'ok', entries: [endEntry] });
    await store.markOpened(KEY, 5);
    expect(Object.keys(onDisk()[0]!).sort()).toEqual(RECORD_FIELDS);
  });

  it('removes a pruned record with its history and keeps the newest 20 finished per repo', async () => {
    const finished = Array.from({ length: FINISHED_JOBS_KEPT + 1 }, (_, i) =>
      record({
        jobId: `a-${i}`,
        startedAt: at(10 + i),
        history: { entries: [logEntry(`history of a-${i}`)], dropped: 0 },
      }),
    );
    seed(finished);
    const store = createJobStore({ userDataDir });
    expect(await store.markOpened({ pluginPath: PLUGIN, jobId: 'a-20' }, 1)).toBe('OK');
    const jobs = onDisk();
    expect(jobs).toHaveLength(FINISHED_JOBS_KEPT);
    expect(jobs.map((job) => job.jobId)).not.toContain('a-0');
    expect(readFileSync(jobsFile(), 'utf8')).not.toContain('history of a-0"');
    expect(jobs[0]!.history.entries).toEqual([logEntry('history of a-1')]);
  });
});
