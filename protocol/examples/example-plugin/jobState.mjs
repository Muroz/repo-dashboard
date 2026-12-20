// Stores the example plugin's jobs, so that each job verb, which runs as its
// own short-lived process, sees what earlier calls did. It uses only the `fs`,
// `os` and `path` built-ins and starts no process.
//
// No file is ever rewritten. `run` writes the job file `<jobId>.json` once.
// Each later `answer`, `cancel` or `message` adds one action file
// `<jobId>.<seq>.json`, with seq 1, 2, 3 and so on. The verb writes the action
// to its own temp file `<jobId>.<seq>.json.<pid>.tmp`, then hard-links that to
// the action file name, which fails when another verb took the seq first. So an
// action file is complete from the moment it appears. A reader works out the
// job's state from the job file and its action files in seq order. Two verbs on
// one job therefore need no lock. A verb killed part way leaves at most its
// temp file, which readers skip once its process has ended.
//
// The folder is `EXAMPLE_PLUGIN_STATE_DIR` when that is set and not empty, and
// `<home>/.repo-dashboard-example-plugin` otherwise.

import { closeSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

/** How long a reader waits for a live verb that is still writing the next action file. */
const ACTION_WAIT_MS = 1000;

/** How long between looks for that action file. */
const ACTION_RETRY_MS = 5;

/** The job state can't be read or written. The plugin reports the message and exits 1. */
export class JobStateError extends Error {}

/** Thrown for a job id that doesn't match `JOB_ID_PATTERN`. The plugin exits 2. */
export class BadJobIdError extends JobStateError {}

/** Thrown when no job file exists for a well-formed job id. */
export class UnknownJobError extends JobStateError {}

export function stateDir() {
  const fromEnv = process.env.EXAMPLE_PLUGIN_STATE_DIR;
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : path.join(os.homedir(), '.repo-dashboard-example-plugin');
}

/**
 * Creates the state folder with mode 0700 if it is missing, and returns it.
 * Throws `JobStateError` unless the path is a real folder, not a symlink, and,
 * where the platform has POSIX modes, closed to group and others.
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
  if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) throw refuse('group or others have access');
  return dir;
}

/** Throws `BadJobIdError` unless `id` is a string in the `run` schema's job id pattern. */
function assertJobId(id) {
  if (typeof id !== 'string' || !JOB_ID_PATTERN.test(id)) throw new BadJobIdError(`bad job id ${JSON.stringify(id)}`);
}

/**
 * A new job id: the time in base 36 and random letters. It holds no dot, so
 * the action file name `<jobId>.<seq>.json` never names another job's file.
 * `createJob` refuses an id that already has a file, so a clash fails the run
 * instead of overwriting.
 */
export function newJobId() {
  return `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Writes `job` to a new job file. Throws when a file for `job.jobId` exists. */
export function createJob(job) {
  assertJobId(job.jobId);
  const file = path.join(openStateDir(), `${job.jobId}.json`);
  writeFileSync(file, `${JSON.stringify(job)}\n`, { flag: 'wx', mode: 0o600 });
}

/** Blocks the process for `ms` milliseconds without a timer. */
function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Returns the JSON object in `file`, or `null` when nothing exists at that
 * path. Throws `unreadable()` when something there doesn't read as a JSON
 * object, such as a dangling symlink, a folder, text that isn't JSON, or JSON
 * that isn't an object.
 */
function readRecord(file, unreadable) {
  try {
    lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let value;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw unreadable();
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw unreadable();
  return value;
}

/** Whether `pid` names a running process, whoever owns it. */
function processRuns(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** Whether a running process holds a temp file for action `seq` of job `id`, so it may still link that action file. */
function writerPending(dir, id, seq) {
  const prefix = `${id}.${seq}.json.`;
  return readdirSync(dir).some((name) => {
    if (!name.startsWith(prefix) || !name.endsWith('.tmp')) return false;
    const pid = name.slice(prefix.length, -'.tmp'.length);
    return /^[1-9][0-9]*$/.test(pid) && processRuns(Number(pid));
  });
}

/**
 * Reads job `id` and its actions in seq order, stopping at the first seq with
 * no action file and no running writer. While a running process holds a temp
 * file for that seq, the reader waits for it to link the action file, up to
 * `ACTION_WAIT_MS`, then throws `JobStateError`. It skips a temp file whose
 * process has ended, because nothing can link that file any more.
 */
function readJob(dir, id) {
  const unreadable = (what) => () => new JobStateError(`job ${JSON.stringify(id)} has an unreadable ${what}`);
  const job = readRecord(path.join(dir, `${id}.json`), unreadable('job file'));
  if (job === null) throw new UnknownJobError(`unknown job ${JSON.stringify(id)}`);
  if (job.jobId !== id) throw unreadable('job file')();
  const actions = [];
  for (let seq = 1; ; seq += 1) {
    const file = path.join(dir, `${id}.${seq}.json`);
    const deadline = Date.now() + ACTION_WAIT_MS;
    let action = readRecord(file, unreadable('action file'));
    while (action === null) {
      const pending = writerPending(dir, id, seq);
      // Look again after the listing: a writer may have linked the file and removed its temp file in between.
      action = readRecord(file, unreadable('action file'));
      if (action !== null || !pending) break;
      if (Date.now() >= deadline) throw new JobStateError(`job ${JSON.stringify(id)} is busy`);
      sleep(ACTION_RETRY_MS);
    }
    if (action === null) return { job, actions };
    actions.push(action);
  }
}

/**
 * Returns job `id` and its actions. Throws `BadJobIdError`, `UnknownJobError`
 * or `JobStateError`. An action this call doesn't return belongs to a verb that
 * created its temp file after this call last looked for one, and `addAction`
 * reads the clock for `at` after creating that file. So a caller that reads the
 * clock before this call has every action whose `at` is at or before that time.
 */
export function loadJob(id) {
  assertJobId(id);
  return readJob(openStateDir(), id);
}

/**
 * Returns every stored job with its actions, as `loadJob` does, skipping any
 * job that can't be read. Returns an empty list, and creates nothing, when the
 * state folder is missing or fails the checks `openStateDir` makes. Only ids
 * with no dot are read, as `newJobId` makes, so an action file is never taken
 * for a job file.
 */
export function listJobs() {
  const dir = stateDir();
  let names;
  try {
    const info = lstatSync(dir);
    if (!info.isDirectory() || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) return [];
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const jobs = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -'.json'.length);
    if (id.includes('.') || !JOB_ID_PATTERN.test(id)) continue;
    try {
      jobs.push(readJob(dir, id));
    } catch {
      // A job file that vanished or can't be read is left out.
    }
  }
  return jobs;
}

/**
 * Adds `action` to job `id` as its next action file, with `at` set to the time
 * the file was created, and never earlier than the previous action's `at`.
 * Returns the job and every action up to and including the new one. When
 * something already holds the action file name, `linkSync` fails with EEXIST
 * and this reads again. The new read either counts that file or throws
 * `JobStateError` for it, so each retry takes a higher seq and the loop ends.
 */
export function addAction(id, action) {
  assertJobId(id);
  const dir = openStateDir();
  for (;;) {
    const { job, actions } = readJob(dir, id);
    const file = path.join(dir, `${id}.${actions.length + 1}.json`);
    const temp = `${file}.${process.pid}.tmp`;
    // A temp file with this name was left by an ended process that had this pid.
    rmSync(temp, { force: true });
    const fd = openSync(temp, 'wx', 0o600);
    let record;
    try {
      // The clock is read after the temp file exists, so a reader that saw neither file read its own clock earlier.
      record = { ...action, at: Math.max(Date.now(), actions.at(-1)?.at ?? 0) };
      writeFileSync(fd, `${JSON.stringify(record)}\n`);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temp, file);
      return { job, actions: [...actions, record] };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
