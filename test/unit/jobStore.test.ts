import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultJsonFs, type JsonFs } from '../../src/main/persistence/atomicJson';
import {
  FINISHED_JOBS_KEPT,
  createJobStore,
  pruneJobs,
  type JobRecord,
  type JobState,
  type JobStore,
  type JobStoreOptions,
  type StartJobRequest,
} from '../../src/main/persistence/jobStore';
import { jobsJsonPath } from '../../src/main/persistence/paths';
import { createSettingsStore } from '../../src/main/persistence/settingsStore';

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

// Counts renames, so a test can see whether a call wrote.
function trackedStore(options: JobStoreOptions = {}): { store: JobStore; renames: () => number } {
  let count = 0;
  const fs: JsonFs = {
    ...defaultJsonFs,
    rename: async (from, to) => {
      count += 1;
      return defaultJsonFs.rename(from, to);
    },
  };
  return { store: createJobStore({ userDataDir }, { fs, ...options }), renames: () => count };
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
      ['actionId', 'input', 'jobId', 'pluginPath', 'repo', 'startedAt', 'state'].sort(),
    );
    expect(stored).toEqual({
      pluginPath: PLUGIN,
      jobId: 'job-1',
      actionId: 'deliver',
      input: { a: 1, b: 2 },
      repo: null,
      startedAt: at(5),
      state: 'running',
    });
    expect(stored).not.toHaveProperty('outcome');
    expect(stored).not.toHaveProperty('summary');

    expect(await store.setDone({ pluginPath: PLUGIN, jobId: 'job-1' }, 'done', 'success', 'Merged')).toBe('OK');
    const [done] = onDisk();
    expect(Object.keys(done!).sort()).toEqual(
      ['actionId', 'input', 'jobId', 'outcome', 'pluginPath', 'repo', 'startedAt', 'state', 'summary'].sort(),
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
    expect(Object.keys(store).sort()).toEqual(['file', 'getJob', 'listJobs', 'setDone', 'setState', 'setStateIfActive', 'startJob']);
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
