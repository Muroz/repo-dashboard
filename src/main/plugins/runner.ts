// The only code that starts a plugin process (ADR-0047 clause 9). Before each
// `runPlugin` spawn it checks that the plugin is stored and enabled, and that
// its files still match the hashes the user approved. `describeForReview`
// skips those checks for a plugin not yet approved. After each run it validates stdout with
// `protocol/validate.mjs`, the checker plugin authors run too (ADR-0046
// clause 4). Every failure becomes a `PluginRunResult` error, and no part of an
// output that fails reaches the caller (ADR-0047 clauses 7, 8, 10 and 11).
//
// Plugin stdout and stderr are hostile: they may echo repo content (ADR-0047
// clause 18).

import { spawn } from 'node:child_process';
import path from 'node:path';
import { createValidator } from '../../../protocol/validate.mjs';
import {
  PLUGIN_STDERR_CAP_CHARS,
  type PluginDescribe,
  type PluginRecord,
  type PluginRunErrorKind,
  type PluginRunResult,
  type PluginStatus,
} from '../../shared/types';
import { recordSpawn } from '../e2eLog';
import type { SettingsStore } from '../persistence/settingsStore';
import type { ScannedRepos } from '../scannedRepos';
import { declaredSettingFields, declaredSettingValues } from '../../shared/pluginSettings';
import { hashesMatch, hashPluginFiles } from './pluginHash';
import { PROTOCOL_SCHEMAS } from './protocolSchemas';
import { getLoadedShellEnv } from './shellEnv';

export const PLUGIN_TIMEOUT_MS = 10000;
/** Limit on a run's stdout and stderr together. */
export const PLUGIN_OUTPUT_CAP_BYTES = 1048576;

// A UTF-8 character takes at most 4 bytes, so this many bytes always hold
// PLUGIN_STDERR_CAP_CHARS characters.
const STDERR_KEEP_BYTES = PLUGIN_STDERR_CAP_CHARS * 4;

const PAGE_KINDS = new Set(['repo.page', 'nav.page']);

const validate = createValidator(PROTOCOL_SCHEMAS);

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

const hashKey = (record: PluginRecord): string =>
  `${record.approvedHashes?.command ?? ''}:${record.approvedHashes?.manifest ?? ''}`;

export function createPluginRunner(deps: PluginRunnerDeps): PluginRunner {
  // The latest valid describe per plugin path, kept for this session only.
  // `key` holds the approved hashes it ran under, so a re-approval at new
  // hashes runs describe again.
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

  const runDescribe = async (record: PluginRecord, commandPath: string): Promise<PluginRunResult<PluginDescribe>> => {
    const env = pluginSettingsEnv(cachedDescribe(record), record);
    const result = await spawnAndValidate<PluginDescribe>(commandPath, ['describe'], 'describe.schema.json', env);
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
      try {
        await deps.getStore().updatePlugin(record.path, { enabled: false });
      } catch {
        return fail('NEEDS_REVIEW', 'A plugin file is missing or changed since approval, and the app could not save the plugin as disabled.');
      }
      return fail('NEEDS_REVIEW', 'A plugin file is missing or changed since approval, so the app disabled the plugin.');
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
    const result = await spawnAndValidate<PluginStatus>(commandPath, args, 'status.schema.json', env);
    if (!result.ok) return result;

    const pages = new Set(
      describe.contributions.filter((contribution) => PAGE_KINDS.has(contribution.kind)).map((contribution) => contribution.id),
    );
    const badAction = (result.value.actions ?? []).findIndex((action) => !pages.has(action.target.page));
    if (badAction !== -1) {
      return fail('SCHEMA', `/actions/${badAction}/target/page names no repo.page or nav.page in the latest describe`);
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
 */
export function describeForReview(absPath: string): Promise<PluginRunResult<PluginDescribe>> {
  if (typeof absPath !== 'string' || !path.isAbsolute(absPath)) {
    return Promise.resolve(fail('SPAWN', 'The plugin path is not absolute.'));
  }
  return spawnAndValidate<PluginDescribe>(absPath, ['describe'], 'describe.schema.json', EMPTY_SETTINGS_ENV);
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

async function spawnAndValidate<T>(
  commandPath: string,
  args: string[],
  schemaName: string,
  settingsEnv: SettingsEnv,
): Promise<PluginRunResult<T>> {
  const run = await spawnPlugin(commandPath, args, settingsEnv);
  if (!run.ok) return run;
  let value: unknown;
  try {
    value = JSON.parse(run.stdout);
  } catch {
    return fail('NOT_JSON', 'The plugin printed stdout that is not JSON.', run.stderr);
  }
  const [first] = validate(schemaName, value);
  if (first !== undefined) return fail('SCHEMA', `${first.path || '(root)'} ${first.message}`, run.stderr);
  return { ok: true, value: value as T };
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
        // Its own process group, so the kill below also reaches any process
        // the plugin started that still holds its stdout open.
        detached: true,
      });
    } catch (error) {
      resolve(fail('SPAWN', `The plugin could not start: ${(error as Error).message}`));
      return;
    }

    const kill = (kind: PluginRunErrorKind, message: string): void => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // ESRCH when the group has already exited.
        }
      }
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
