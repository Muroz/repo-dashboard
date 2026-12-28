// The only code that starts a plugin process (ADR-0047 clause 9). Before each
// `runPlugin` spawn it checks that the plugin is stored and enabled, and that
// its files still match the hashes the user approved. `describeForReview`
// skips those checks for a plugin not yet approved. After each run it validates stdout with
// `protocol/validate.mjs`, the checker plugin authors run too (ADR-0046
// clause 4), against the schemas of the protocol version stored at approval
// only (ADR-0055 clauses 6 and 11). It also runs that file's checks against
// the describe: `describeErrors` on each describe and `actionTargetErrors` on
// each status's actions (ADR-0061). Every failure becomes a `PluginRunResult` error, and no part of an
// output that fails reaches the caller (ADR-0047 clauses 7, 8, 10 and 11).
//
// Plugin stdout and stderr are hostile: they may echo repo content (ADR-0047
// clause 18).

import { spawn } from 'node:child_process';
import path from 'node:path';
import {
  PLUGIN_STDERR_CAP_CHARS,
  type PluginAckOutput,
  type PluginCancelOutput,
  type PluginDescribe,
  type PluginJobEvent,
  type PluginRunOutput,
  type PluginRecord,
  type PluginRunErrorKind,
  type PluginRunResult,
  type PluginStatus,
  type ProtocolVersion,
} from '../../shared/types';
import { recordSpawn } from '../e2eLog';
import { pluginProtocolVersion, type SettingsStore } from '../persistence/settingsStore';
import type { ScannedRepos } from '../scannedRepos';
import { declaredSettingFields, declaredSettingValues } from '../../shared/pluginSettings';
import { describeErrors, type DescribeForChecks } from '../../../protocol/validate.mjs';
import { actionTargetError, contributionPlace } from './actionTargets';
import { hashesMatch, hashPluginFiles } from './pluginHash';
import { declaredProtocolVersion, validateProtocol, validationErrorText } from './protocolSchemas';
import { getLoadedShellEnv } from './shellEnv';

export const PLUGIN_TIMEOUT_MS = 10000;
/** Limit on a run's stdout and stderr together. */
export const PLUGIN_OUTPUT_CAP_BYTES = 1048576;

// A UTF-8 character takes at most 4 bytes, so this many bytes always hold
// PLUGIN_STDERR_CAP_CHARS characters.
const STDERR_KEEP_BYTES = PLUGIN_STDERR_CAP_CHARS * 4;

export type { PluginDescribe, PluginStatus };

export type RunPluginRequest =
  | { pluginPath: string; verb: 'describe' }
  | { pluginPath: string; verb: 'status'; viewId: string; repoRealpath?: string };

export interface PluginRunnerDeps {
  getStore(): Pick<SettingsStore, 'get' | 'updatePlugin'>;
  scannedRepos: Pick<ScannedRepos, 'get'>;
}

export interface PluginRunner {
  /**
   * Runs one verb of a stored, enabled plugin whose files match its approved
   * hashes. A `status` call needs `viewId` to be a view in the plugin's latest
   * valid `describe`, and `repoRealpath`, when given, to be a repo that
   * `scannedRepos` holds from the current or last finished scan. Without a
   * `describe` from this session at the current approved hashes, it runs
   * `describe` first.
   */
  runPlugin(request: RunPluginRequest): Promise<PluginRunResult<PluginDescribe | PluginStatus>>;
  /**
   * The valid `describe` this session last got from the plugin at its stored
   * approved hashes, or `null` when there is none. Never spawns and never
   * hashes the files; `runPlugin` still checks them before each run.
   */
  latestDescribe(pluginPath: string): PluginDescribe | null;
  /**
   * Waits for a `describe` of `pluginPath` that a `runPlugin` call runs,
   * including one already running. `settled` resolves with the first valid
   * output, or with `null` once every running `describe` of that path has
   * failed. Never spawns and never starts a `describe`. Call `cancel` once you
   * stop waiting, so the waiter is dropped.
   */
  nextDescribe(pluginPath: string): DescribeWait;
}

export interface DescribeWait {
  settled: Promise<PluginDescribe | null>;
  cancel(): void;
}

type Failure = Extract<PluginRunResult, { ok: false }>;

const fail = (kind: PluginRunErrorKind, message: string, stderr = ''): Failure => ({ ok: false, kind, message, stderr });

// Stores `enabled: false`, so the plugin runs nothing more until the user
// reviews it again. `why` starts the returned message.
async function disablePlugin(store: Pick<SettingsStore, 'updatePlugin'>, record: PluginRecord, why: string): Promise<Failure> {
  try {
    await store.updatePlugin(record.path, { enabled: false });
  } catch {
    return fail('NEEDS_REVIEW', `${why}, and the app could not save the plugin as disabled.`);
  }
  return fail('NEEDS_REVIEW', `${why}, so the app disabled the plugin.`);
}

const hashKey = (record: PluginRecord): string =>
  `${pluginProtocolVersion(record)}:${record.approvedHashes?.command ?? ''}:${record.approvedHashes?.manifest ?? ''}`;

export function createPluginRunner(deps: PluginRunnerDeps): PluginRunner {
  // The latest valid describe per plugin path, kept for this session only.
  // `key` holds the approved protocol version and hashes it ran under, so a
  // re-approval at a new version or new hashes runs describe again.
  const describes = new Map<string, { key: string; value: PluginDescribe }>();

  const cachedDescribe = (record: PluginRecord): PluginDescribe | null => {
    const cached = describes.get(record.path);
    return cached !== undefined && cached.key === hashKey(record) ? cached.value : null;
  };

  // Callers of `nextDescribe` still waiting, per plugin path.
  const waiters = new Map<string, Set<(describe: PluginDescribe | null) => void>>();
  const describeSettled = (pluginPath: string, describe: PluginDescribe | null): void => {
    const waiting = waiters.get(pluginPath);
    waiters.delete(pluginPath);
    for (const resolve of waiting ?? []) resolve(describe);
  };

  // The number of `describe` runs of each path not yet settled. A failed one
  // tells waiters `null` only when no other run of that path could still
  // succeed; a valid one tells them its output at once.
  const describesRunning = new Map<string, number>();
  const trackDescribe = async (
    pluginPath: string,
    start: () => Promise<PluginRunResult<PluginDescribe>>,
  ): Promise<PluginRunResult<PluginDescribe>> => {
    describesRunning.set(pluginPath, (describesRunning.get(pluginPath) ?? 0) + 1);
    let result: PluginRunResult<PluginDescribe> | undefined;
    try {
      result = await start();
      return result;
    } finally {
      const left = (describesRunning.get(pluginPath) ?? 1) - 1;
      if (left === 0) describesRunning.delete(pluginPath);
      else describesRunning.set(pluginPath, left);
      // `result` is undefined when `start` threw.
      if (result?.ok === true) describeSettled(pluginPath, result.value);
      else if (left === 0) describeSettled(pluginPath, null);
    }
  };

  const disableForReview = (record: PluginRecord, why: string): Promise<Failure> =>
    disablePlugin(deps.getStore(), record, why);

  const runDescribe = async (record: PluginRecord, commandPath: string): Promise<PluginRunResult<PluginDescribe>> => {
    const env = pluginSettingsEnv(cachedDescribe(record), record);
    const approved = pluginProtocolVersion(record);
    const output = await spawnJson(commandPath, ['describe'], env);
    if (!output.ok) return output;
    // A plugin approved as one version never gets another version's
    // behaviour without a new review (ADR-0055 clause 11). Output without a
    // version fails the schema check below instead.
    const declared = declaredProtocolVersion(output.value);
    if (declared.ok ? declared.version !== approved : declared.reason === 'unsupported') {
      const now = declared.ok
        ? `declares protocol version ${declared.version}, but you approved it as version ${approved}`
        : declared.message;
      return disableForReview(record, `The plugin now ${now}`);
    }
    const result = validated<PluginDescribe>(output, 'describe.schema.json', approved);
    if (result.ok) describes.set(record.path, { key: hashKey(record), value: result.value });
    return result;
  };

  const run = async (request: RunPluginRequest): Promise<PluginRunResult<PluginDescribe | PluginStatus>> => {
    const record = deps.getStore().get().plugins.find((plugin) => plugin.path === request.pluginPath);
    if (record === undefined || !record.enabled || record.approvedHashes === null) {
      return fail('STALE', 'The plugin is not stored or not enabled.');
    }

    const hashes = await hashPluginFiles(record);
    if (hashes.commandPath === null || !hashesMatch(record, hashes, record.approvedHashes)) {
      return disableForReview(record, 'A plugin file is missing or changed since approval');
    }
    const { commandPath } = hashes;

    if (request.verb === 'describe') return runDescribe(record, commandPath);
    if (request.verb !== 'status') return fail('STALE', 'Unknown verb.');

    const { viewId, repoRealpath } = request;
    // A request that arrives over IPC may break its type. A missing viewId
    // would otherwise match a contribution that declares no view.
    if (typeof viewId !== 'string') return fail('STALE', 'The request names no view.');
    if (repoRealpath !== undefined && deps.scannedRepos.get(repoRealpath) === undefined) {
      return fail('STALE', 'The repo is not in the latest scan.');
    }

    const cached = cachedDescribe(record);
    let describe: PluginDescribe;
    if (cached !== null) {
      describe = cached;
    } else {
      const result = await trackDescribe(record.path, () => runDescribe(record, commandPath));
      if (!result.ok) return result;
      describe = result.value;
    }
    if (!describe.contributions.some((contribution) => contribution.view === viewId)) {
      return fail('STALE', "The plugin's latest describe declares no such view.");
    }

    // `--repo` and the realpath stay two argv elements, so no part of the
    // path can be read as another option.
    const args = ['status', '--view', viewId, ...(repoRealpath === undefined ? [] : ['--repo', repoRealpath])];
    const env = pluginSettingsEnv(describe, record);
    const output = await spawnJson(commandPath, args, env);
    if (!output.ok) return output;
    const version = pluginProtocolVersion(record);
    const kinds = new Set(describe.contributions.filter((contribution) => contribution.view === viewId).map((c) => c.kind));
    const result = validated<PluginStatus>(output, statusSchemaName(version, kinds), version);
    if (!result.ok) return result;
    // One view may back contributions in both places, so its actions must fit
    // each. A version 1 view with no place, such as one only a
    // settings.section names, may return no actions at all: the runner
    // refuses page and run targets alike with SCHEMA. Version 0 allows only
    // page targets, which fit either place, so such a view still gets the
    // page check.
    const actions = result.value.actions ?? [];
    const places = new Set([...kinds].map(contributionPlace).filter((place) => place !== null));
    if (places.size === 0 && version === 0) places.add('repo');
    if (places.size === 0 && actions.length > 0) {
      return fail('SCHEMA', '/actions: the view backs no repo.card, repo.page or nav.page, so it can have no actions', output.stderr);
    }
    for (const place of places) {
      const badTarget = actionTargetError(describe, actions, place, '/actions');
      if (badTarget !== null) return fail('SCHEMA', badTarget, output.stderr);
    }
    return result;
  };

  return {
    latestDescribe(pluginPath) {
      const record = deps.getStore().get().plugins.find((plugin) => plugin.path === pluginPath);
      return record === undefined ? null : cachedDescribe(record);
    },

    nextDescribe(pluginPath) {
      let resolve!: (describe: PluginDescribe | null) => void;
      const settled = new Promise<PluginDescribe | null>((done) => {
        resolve = done;
      });
      const waiting = waiters.get(pluginPath) ?? new Set();
      waiting.add(resolve);
      waiters.set(pluginPath, waiting);
      return {
        settled,
        cancel() {
          waiting.delete(resolve);
          if (waiting.size === 0 && waiters.get(pluginPath) === waiting) waiters.delete(pluginPath);
        },
      };
    },

    runPlugin(request) {
      // Tracked from the start, so a `describe` that fails before it spawns,
      // for example on a hash mismatch, also settles its waiters.
      if (request.verb !== 'describe') return run(request);
      // With the verb `describe`, `run` returns a failure or a describe.
      return trackDescribe(request.pluginPath, () => run(request) as Promise<PluginRunResult<PluginDescribe>>);
    },
  };
}

/**
 * Runs `describe` for a plugin the user is reviewing, under the same limits and
 * validation as `runPlugin` but without the stored, enabled and hash checks.
 * Call it only after the user confirms the full-rights warning (ADR-0047
 * clause 5).
 *
 * `version` picks the schemas. With `'declared'`, the output's own
 * `protocolVersion` picks them: a version `protocol/version.json` doesn't list
 * gives `REFUSED`, and output with no version gives `SCHEMA`.
 */
export async function describeForReview(
  absPath: string,
  version: ProtocolVersion | 'declared' = 0,
): Promise<PluginRunResult<PluginDescribe>> {
  if (typeof absPath !== 'string' || !path.isAbsolute(absPath)) return fail('SPAWN', 'The plugin path is not absolute.');
  const output = await spawnJson(absPath, ['describe'], EMPTY_SETTINGS_ENV);
  if (!output.ok) return output;
  if (version !== 'declared') return validated<PluginDescribe>(output, 'describe.schema.json', version);
  const declared = declaredProtocolVersion(output.value);
  if (declared.ok) return validated<PluginDescribe>(output, 'describe.schema.json', declared.version);
  return declared.reason === 'unsupported'
    ? fail('REFUSED', `The plugin ${declared.message}.`, output.stderr)
    : fail('SCHEMA', declared.message, output.stderr);
}

/**
 * One call of a job verb, the five verbs a version 1 plugin answers to start
 * and follow jobs (`protocol/SPEC.md`, "Job verbs").
 */
export type JobCall =
  | {
      verb: 'run';
      actionId: string;
      repoRealpath?: string;
      /** The user's form values, keyed by input id. Sent as `--input` with their `JSON.stringify`. */
      input?: Record<string, unknown>;
    }
  | { verb: 'events'; jobId: string; after: number }
  | { verb: 'cancel'; jobId: string }
  | { verb: 'answer'; jobId: string; decisionId: string; choice: string; notes?: string }
  | { verb: 'message'; jobId: string; text: string };

export type JobVerb = JobCall['verb'];

/** What a successful call of each job verb returns. */
export interface JobCallValues {
  run: PluginRunOutput;
  events: PluginJobEvent[];
  cancel: PluginCancelOutput;
  answer: PluginAckOutput;
  message: PluginAckOutput;
}

export type JobCallResult<V extends JobVerb = JobVerb> = PluginRunResult<JobCallValues[V]>;

export interface JobCallContext {
  /** Where a hash mismatch stores `enabled: false`. */
  store: Pick<SettingsStore, 'updatePlugin'>;
  /** The `describe` the registry's `resolveDescribe` gave, which picks the settings values sent. */
  describe: PluginDescribe | null;
}

/**
 * Runs one job verb of `record` (ADR-0057 clause 1). Outside tests, only
 * `jobPool.ts` calls it, under the job pool's own limit (ADR-0057 clause 2).
 *
 * It spawns nothing and returns an error when the record's approved protocol
 * version is not 1, when the record is not enabled, when a request field is
 * malformed, when an action, decision or choice id is empty or starts with a
 * dash, when a job id breaks the `run` schema's pattern, or when a plugin
 * file no longer matches its approved hash. That last case also stores
 * `enabled: false` and returns `NEEDS_REVIEW`. Every value the call passes,
 * notes and reply text included, is one argv element. The run has the same
 * timeout and output cap as `runPlugin`, and its output is checked against the
 * version 1 schemas only. For `events`, each non-empty stdout line is one event,
 * and one bad line fails the whole call.
 *
 * It does not check the job, action or repo against `jobs.json`, the latest
 * `describe` or the latest scan. The caller must (ADR-0057 clause 16).
 */
export async function runJobCall<C extends JobCall>(
  record: PluginRecord,
  call: C,
  context: JobCallContext,
): Promise<JobCallResult<C['verb']>> {
  return (await jobCall(record, call, context)) as JobCallResult<C['verb']>;
}

async function jobCall(record: PluginRecord, call: JobCall, context: JobCallContext): Promise<JobCallResult> {
  // A version 0 plugin never gets a job verb (ADR-0055 clause 7).
  if (record.protocolVersion !== 1) {
    return fail('STALE', 'The plugin was approved for protocol version 0, which has no job verbs.');
  }
  if (!record.enabled || record.approvedHashes === null) return fail('STALE', 'The plugin is not enabled.');
  const args = jobCallArgs(call);
  if (typeof args === 'string') return fail('STALE', args);

  const hashes = await hashPluginFiles(record);
  if (hashes.commandPath === null || !hashesMatch(record, hashes, record.approvedHashes)) {
    return disablePlugin(context.store, record, 'A plugin file is missing or changed since approval');
  }

  const run = await spawnPlugin(hashes.commandPath, args, pluginSettingsEnv(context.describe, record));
  if (!run.ok) return run;
  if (call.verb === 'events') return eventLines(run.stdout, run.stderr);
  let value: unknown;
  try {
    value = JSON.parse(run.stdout);
  } catch {
    return fail('NOT_JSON', 'The plugin printed stdout that is not JSON.', run.stderr);
  }
  return validated<JobCallValues[JobVerb]>({ ok: true, value, stderr: run.stderr }, `${call.verb}.schema.json`, 1);
}

/**
 * The argv for `call`, in the forms `protocol/SPEC.md` gives, or why the call
 * is malformed. A request that came over IPC may break its type, so each field
 * is checked here.
 */
function jobCallArgs(call: JobCall): string[] | string {
  const isText = (value: unknown): value is string => typeof value === 'string';
  // An id the plugin's argument parser could read as an option. Notes and reply
  // text are the user's own words, so a leading dash there is allowed.
  const isId = (value: unknown): value is string => isText(value) && value !== '' && !value.startsWith('-');
  if (call.verb === 'run') {
    const { actionId, repoRealpath, input } = call;
    if (!isId(actionId)) return 'The action id is empty or starts with a dash.';
    if (repoRealpath !== undefined && !(isText(repoRealpath) && path.isAbsolute(repoRealpath))) {
      return 'The repo path is not absolute.';
    }
    if (input !== undefined && (typeof input !== 'object' || input === null || Array.isArray(input))) {
      return 'The input is not an object.';
    }
    return [
      'run',
      actionId,
      ...(repoRealpath === undefined ? [] : ['--repo', repoRealpath]),
      ...(input === undefined ? [] : ['--input', JSON.stringify(input)]),
    ];
  }

  // Checked against the `run` schema itself, which holds the only copy of the
  // job id pattern (ADR-0056 clause 9).
  const { jobId } = call as { jobId: unknown };
  if (!validateProtocol('run.schema.json', { protocolVersion: 1, jobId }, 1).ok) {
    return 'The job id does not match the run schema.';
  }
  const job = jobId as string;
  switch (call.verb) {
    case 'events':
      if (!Number.isSafeInteger(call.after) || call.after < 0) return 'The event number is not a whole number of 0 or more.';
      return ['events', '--job', job, '--after', String(call.after)];
    case 'cancel':
      return ['cancel', '--job', job];
    case 'answer': {
      const { decisionId, choice, notes } = call;
      if (!isId(decisionId) || !isId(choice)) return 'The decision or choice id is empty or starts with a dash.';
      if (notes !== undefined && !isText(notes)) return 'The notes are not text.';
      const withNotes = notes === undefined || notes === '' ? [] : ['--notes', notes];
      return ['answer', '--job', job, '--decision', decisionId, '--choice', choice, ...withNotes];
    }
    case 'message':
      if (!isText(call.text)) return 'The reply is not text.';
      return ['message', '--thread', job, '--text', call.text];
    default:
      return 'Unknown job verb.';
  }
}

/** Parses and checks each non-empty line of `events` stdout, or fails on the first bad one. */
function eventLines(stdout: string, stderr: string): PluginRunResult<PluginJobEvent[]> {
  const events: PluginJobEvent[] = [];
  const lines = stdout.split('\n');
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return fail('NOT_JSON', `Line ${index + 1} of the plugin's events output is not JSON.`, stderr);
    }
    const outcome = validateProtocol('events.schema.json', value, 1);
    if (!outcome.ok) return fail('SCHEMA', `Line ${index + 1}: ${validationErrorText(outcome)}`, stderr);
    events.push(value as PluginJobEvent);
  }
  return { ok: true, value: events };
}

/** The variable that carries a plugin's settings values, documented in `protocol/SPEC.md`. */
export const PLUGIN_SETTINGS_ENV = 'DASHBOARD_PLUGIN_SETTINGS';

type SettingsEnv = Record<typeof PLUGIN_SETTINGS_ENV, string>;

const EMPTY_SETTINGS_ENV: SettingsEnv = { [PLUGIN_SETTINGS_ENV]: '{}' };

/**
 * The stored values of the fields `describe` declares in its
 * `settings.section`, as JSON. With no `describe`, or no such section, it is
 * `{}`. A stored id the `describe` doesn't declare stays out, as does a value
 * that no longer fits its field.
 */
export function pluginSettingsEnv(describe: PluginDescribe | null, record: PluginRecord): SettingsEnv {
  const values = declaredSettingValues(declaredSettingFields(describe), record.settings);
  return { [PLUGIN_SETTINGS_ENV]: JSON.stringify(values) };
}

interface JsonOutput {
  ok: true;
  /** Parsed stdout, not yet validated. */
  value: unknown;
  stderr: string;
}

/** Runs the plugin and parses its stdout as JSON. */
async function spawnJson(commandPath: string, args: string[], settingsEnv: SettingsEnv): Promise<JsonOutput | Failure> {
  const run = await spawnPlugin(commandPath, args, settingsEnv);
  if (!run.ok) return run;
  try {
    return { ok: true, value: JSON.parse(run.stdout), stderr: run.stderr };
  } catch {
    return fail('NOT_JSON', 'The plugin printed stdout that is not JSON.', run.stderr);
  }
}

/**
 * The schema for a `status` of a view that backs contributions of `kinds`.
 * Version 0 has one status schema for every view (ADR-0055 clause 2). In
 * version 1 a page view takes the page schema, which allows more actions, but
 * a view that also backs a `repo.card` takes the card schema, so its output
 * fits the card slot too.
 */
function statusSchemaName(version: ProtocolVersion, kinds: ReadonlySet<string>): string {
  if (version === 0 || kinds.has('repo.card')) return 'status.schema.json';
  return kinds.has('repo.page') || kinds.has('nav.page') ? 'page-status.schema.json' : 'status.schema.json';
}

/**
 * Checks `output` against the `schemaName` schema of protocol `version` only.
 * A `describe` must also pass `describeErrors`, which checks what the schema
 * can't (ADR-0061 clause 6).
 */
function validated<T>(output: JsonOutput, schemaName: string, version: ProtocolVersion): PluginRunResult<T> {
  const outcome = validateProtocol(schemaName, output.value, version);
  if (!outcome.ok) return fail('SCHEMA', validationErrorText(outcome), output.stderr);
  if (schemaName === 'describe.schema.json') {
    const [first] = describeErrors(output.value as DescribeForChecks);
    if (first !== undefined) return fail('SCHEMA', first, output.stderr);
  }
  return { ok: true, value: output.value as T };
}

/** Starts the plugin and collects its output, or returns why the run failed. */
function spawnPlugin(
  commandPath: string,
  args: string[],
  settingsEnv: SettingsEnv,
): Promise<{ ok: true; stdout: string; stderr: string } | Failure> {
  return new Promise((resolve) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stderrBytes = 0;
    let bytes = 0;
    let settled = false;

    const stderrText = (): string => [...Buffer.concat(stderr).toString('utf8')].slice(0, PLUGIN_STDERR_CAP_CHARS).join('');
    const finish = (result: { ok: true; stdout: string; stderr: string } | Failure): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let child: ReturnType<typeof spawn>;
    try {
      recordSpawn({ kind: 'plugin', path: commandPath });
      child = spawn(commandPath, args, {
        shell: false,
        // Set last, so an inherited variable of the same name never reaches the plugin.
        env: { ...(getLoadedShellEnv() ?? process.env), ...settingsEnv },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve(fail('SPAWN', `The plugin could not start: ${(error as Error).message}`));
      return;
    }

    // Signals only the child this call spawned, so any process the plugin
    // started keeps running (ADR-0057 clause 4). Such a process may hold the
    // pipes open, so destroying them stops the runner reading its output.
    const kill = (kind: PluginRunErrorKind, message: string): void => {
      child.kill('SIGKILL');
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(fail(kind, message, stderrText()));
    };
    const timer = setTimeout(() => kill('TIMEOUT', `The plugin ran longer than ${PLUGIN_TIMEOUT_MS} ms.`), PLUGIN_TIMEOUT_MS);

    const count = (chunk: Buffer): boolean => {
      bytes += chunk.length;
      if (bytes <= PLUGIN_OUTPUT_CAP_BYTES) return true;
      kill('OUTPUT_CAP', `The plugin printed more than ${PLUGIN_OUTPUT_CAP_BYTES} bytes.`);
      return false;
    };
    child.stdout?.on('data', (chunk: Buffer) => {
      if (count(chunk)) stdout.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (!count(chunk) || stderrBytes >= STDERR_KEEP_BYTES) return;
      stderr.push(chunk);
      stderrBytes += chunk.length;
    });
    child.on('error', (error) => finish(fail('SPAWN', `The plugin could not start: ${error.message}`, stderrText())));
    child.on('close', (code, signal) => {
      if (code === 0) {
        finish({ ok: true, stdout: Buffer.concat(stdout).toString('utf8'), stderr: stderrText() });
      } else {
        const how = code === null ? `was killed by ${signal}` : `exited with code ${code}`;
        finish(fail('EXIT', `The plugin ${how}.`, stderrText()));
      }
    });
  });
}
