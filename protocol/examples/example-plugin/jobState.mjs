// Stores the example plugin's jobs, so that each job verb, which runs as its
// own short-lived process, sees what earlier calls did. It uses only the `fs`,
// `os` and `path` built-ins and starts no process.
//
// No file is ever rewritten. `run` writes the job file `<jobId>.json` once.
// Each later `answer`, `cancel` or `message` writes one new action file
// `<jobId>.<seq>.json`, with seq 1, 2, 3 and so on, opened with `wx` so that
// two verbs can't both write the same seq. A reader works out the job's state
// from the job file and its action files in seq order. Two verbs on one job
// therefore need no lock, and a verb killed part way leaves nothing to clean up.
//
// The folder is `EXAMPLE_PLUGIN_STATE_DIR` when that is set and not empty, and
// `<home>/.repo-dashboard-example-plugin` otherwise.

import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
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

/**
 * How long a reader waits for an action file that exists but holds no complete
 * JSON yet. `wx` creates the file empty, and its writer fills it a moment later.
 */
const ACTION_WAIT_MS = 1000;

/** How long between reads of an action file that isn't complete yet. */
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

/** Returns the parsed contents of `file`, `null` when it is missing, or `undefined` when it isn't complete JSON. */
function readJson(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Reads job `id` and its actions in seq order, stopping at the first seq with
 * no file. An action file that isn't complete JSON is still being written, so
 * the reader waits for it up to `ACTION_WAIT_MS`, then throws `JobStateError`.
 */
function readJob(dir, id) {
  const job = readJson(path.join(dir, `${id}.json`));
  if (job === null) throw new UnknownJobError(`unknown job ${JSON.stringify(id)}`);
  if (job === undefined || job.jobId !== id) throw new JobStateError(`job ${JSON.stringify(id)} has an unreadable job file`);
  const actions = [];
  for (let seq = 1; ; seq += 1) {
    const deadline = Date.now() + ACTION_WAIT_MS;
    let action = readJson(path.join(dir, `${id}.${seq}.json`));
    while (action === undefined) {
      if (Date.now() >= deadline) throw new JobStateError(`job ${JSON.stringify(id)} is busy`);
      sleep(ACTION_RETRY_MS);
      action = readJson(path.join(dir, `${id}.${seq}.json`));
    }
    if (action === null) return { job, actions };
    actions.push(action);
  }
}

/**
 * Returns job `id` and its actions. Throws `BadJobIdError`, `UnknownJobError`
 * or `JobStateError`. An action file this call doesn't find was created after
 * the call looked for it, and `addAction` reads the clock for its `at` after
 * that. So a caller that reads the clock before this call has every action
 * whose `at` is at or before that time.
 */
export function loadJob(id) {
  assertJobId(id);
  return readJob(openStateDir(), id);
}

/**
 * Adds `action` to job `id` as its next action file, with `at` set to the time
 * the file was created, and never earlier than the previous action's `at`.
 * Returns the job and every action up to and including the new one. When
 * another verb takes the same seq first, `wx` fails with EEXIST and this reads
 * again and takes the next seq. Each retry follows another verb's new file, so
 * the loop ends.
 */
export function addAction(id, action) {
  assertJobId(id);
  const dir = openStateDir();
  for (;;) {
    const { job, actions } = readJob(dir, id);
    let fd;
    try {
      fd = openSync(path.join(dir, `${id}.${actions.length + 1}.json`), 'wx', 0o600);
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    try {
      // The clock is read after the file exists, so a reader that found no file here read its own clock earlier.
      const at = Math.max(Date.now(), actions.at(-1)?.at ?? 0);
      const record = { ...action, at };
      writeFileSync(fd, `${JSON.stringify(record)}\n`);
      return { job, actions: [...actions, record] };
    } finally {
      closeSync(fd);
    }
  }
}
