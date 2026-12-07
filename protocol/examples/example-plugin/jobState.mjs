// Stores the example plugin's jobs, one JSON file per job, so that each job
// verb, which runs as its own short-lived process, sees what earlier calls did.
// It uses only the `fs`, `os` and `path` built-ins and starts no process.
//
// The folder is `EXAMPLE_PLUGIN_STATE_DIR` when that is set and not empty, and
// `<os.tmpdir()>/repo-dashboard-example-plugin` otherwise. On Linux that is a
// fixed name in the shared `/tmp`, so `openStateDir` refuses a folder that
// another user owns or that group or others can open.

import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A copy of the `jobId` pattern in `protocol/schemas/v1/run.schema.json`. A
 * plugin lives in its own folder, anywhere the user picks (ADR-0047 clause 3),
 * so a real plugin can't count on the protocol's schema files being on disk.
 * The example keeps its own copy, as such a plugin must.
 * `test/unit/examplePlugin.test.ts` checks that the plugin accepts exactly the
 * ids the schema accepts.
 */
const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** How long a verb waits for another verb to release a job before it gives up. */
const LOCK_WAIT_MS = 2000;

/** How long between tries for a job's lock. */
const LOCK_RETRY_MS = 10;

/**
 * A lock older than this was left by a process that died while it held the
 * lock, for example one the app killed at its timeout, so the next verb
 * removes it. A live verb holds its lock for a few milliseconds.
 */
const LOCK_STALE_MS = 10_000;

/** The job state can't be read or written. The plugin reports the message and exits 1. */
export class JobStateError extends Error {}

/** Thrown for a job id that doesn't match `JOB_ID_PATTERN`. The plugin exits 2. */
export class BadJobIdError extends JobStateError {}

/** Thrown when no state file exists for a well-formed job id. */
export class UnknownJobError extends JobStateError {}

export function stateDir() {
  const fromEnv = process.env.EXAMPLE_PLUGIN_STATE_DIR;
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : path.join(os.tmpdir(), 'repo-dashboard-example-plugin');
}

/**
 * Creates the state folder with mode 0700 if it is missing, and returns it.
 * Throws `JobStateError` unless the path is a real folder, not a symlink,
 * owned by this user and closed to group and others. Without the check,
 * another user could make the folder first and read or replace job files.
 * Where `process.getuid` is missing, as on Windows, only the folder check runs.
 */
function openStateDir() {
  const dir = stateDir();
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const info = lstatSync(dir);
  const refuse = (why) => new JobStateError(`refusing state folder ${JSON.stringify(dir)}: ${why}`);
  if (!info.isDirectory()) throw refuse('it is not a folder');
  if (typeof process.getuid === 'function') {
    if (info.uid !== process.getuid()) throw refuse('another user owns it');
    if ((info.mode & 0o077) !== 0) throw refuse('group or others have access');
  }
  return dir;
}

/** Throws `BadJobIdError` unless `id` is a string in the `run` schema's job id pattern. */
function assertJobId(id) {
  if (typeof id !== 'string' || !JOB_ID_PATTERN.test(id)) throw new BadJobIdError(`bad job id ${JSON.stringify(id)}`);
}

/**
 * A new job id: the time in base 36 and random letters. `createJob` refuses an
 * id that already has a file, so a clash fails the run instead of overwriting.
 */
export function newJobId() {
  return `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Writes `job` to a new state file. Throws when a file for `job.jobId` exists. */
export function createJob(job) {
  assertJobId(job.jobId);
  const file = path.join(openStateDir(), `${job.jobId}.json`);
  writeFileSync(file, `${JSON.stringify(job)}\n`, { flag: 'wx' });
}

/** Blocks the process for `ms` milliseconds without a timer. */
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Takes the lock of job `id` by creating `<id>.lock` with `wx`, which fails
 * when the file exists. Retries until `LOCK_WAIT_MS` has passed, then throws
 * `JobStateError`. Returns the lock file's path.
 */
function lock(dir, id) {
  const file = path.join(dir, `${id}.lock`);
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(file, 'wx', 0o600));
      return file;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    let age;
    try {
      age = Date.now() - statSync(file).mtimeMs;
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (age > LOCK_STALE_MS) {
      rmSync(file, { force: true });
      continue;
    }
    if (Date.now() >= deadline) throw new JobStateError(`job ${JSON.stringify(id)} is busy`);
    sleep(LOCK_RETRY_MS);
  }
}

/**
 * Loads job `id`, passes it to `change`, saves the job and returns what
 * `change` returned. It holds the job's lock from the load to the save, so two
 * verbs on one job run one after the other and neither loses the other's
 * change. `change` may edit the job in place. Throws `BadJobIdError`,
 * `UnknownJobError` or `JobStateError`; the job is not saved when `change`
 * throws.
 */
export function withJob(id, change) {
  assertJobId(id);
  const dir = openStateDir();
  const file = path.join(dir, `${id}.json`);
  const lockFile = lock(dir, id);
  try {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') throw new UnknownJobError(`unknown job ${JSON.stringify(id)}`);
      throw error;
    }
    const job = JSON.parse(text);
    const result = change(job);
    saveJob(file, job);
    return result;
  } finally {
    rmSync(lockFile, { force: true });
  }
}

/**
 * Replaces `file` with `job`. It writes a temp file and renames it over the
 * old one, so a reader sees the old or the new state, never half. The temp
 * file is opened with `wx`, so a file or symlink already at its path makes the
 * write fail rather than write through it. The failed save removes that file,
 * so a temp file left by a killed verb fails one save, not every later one.
 * Only the lock holder writes, so one temp name per job is enough.
 */
function saveJob(file, job) {
  const temp = `${file}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(job)}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
