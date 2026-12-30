// Wires the `plugins:*` channels to the plugin registry. A new path enters the
// registry only from main's own picker, never from the renderer (ADR-0047
// clause 1). The channels that take a path from the renderer, which is
// untrusted, act only when that path is a stored plugin (ADR-0047 clause 8).
// `plugins:openLink` takes a URL instead, and `openPluginLink.ts` checks it
// (ADR-0049 clause 6). `plugins:openPage` also checks the page id, the repo
// (ADR-0049 clause 14) and any page input (ADR-0066 clause 8), and
// `plugins:cachedPage` runs the same checks before it reads the in-memory
// results of pages opened with input (ADR-0069). A successful `plugins:approve` also runs the plugin's
// `repo.card` views once for the last finished scan (ADR-0059), and a job the
// poller sees end runs its plugin's `repo.card` views once for the job's repo
// (ADR-0060). This file takes its Electron objects as arguments so a
// test can drive it without Electron, except that `openPluginLink.ts` imports
// Electron itself. `registerPluginJobIpc` wires the `plugin:*` job channels,
// which start, answer, cancel, reply to, open and list a version 1 plugin's
// jobs, and `jobs:markOpened`, which stores when the user opened a job page.

import { readdir } from 'node:fs/promises';
import { actionTargetErrors, checkPageInput, type ActionPlace, type DescribeForChecks } from '../../../protocol/validate.mjs';
import { fitsSettingField } from '../../shared/pluginSettings';
import type { PageInput } from '../../shared/pluginViews';
import {
  IPC_CHANNELS,
  type JobCallReply,
  type JobHistoryEntry,
  type OpenJobResult,
  type PageInputCacheEntry,
  type PluginAction,
  type PluginCachedPageResult,
  type PluginApprovedHashes,
  type PluginChangeResult,
  type PluginContributions,
  type PluginDescribe,
  type PluginJobFailure,
  type PluginJobKey,
  type PluginJobRecord,
  type PluginJobState,
  type PluginJobUpdate,
  type PluginOpenLinkResult,
  type PluginPickResult,
  type PluginRecord,
  type PluginReview,
  type PluginRunResult,
  type PluginSettingValue,
  type PluginStatus,
  type PluginSummary,
  type ProtocolVersion,
  type RunActionResult,
} from '../../shared/types';
import type { OpenDialogOptions, SettingsHandlersDeps, SettingsHandlersIpcMain } from '../ipc/settingsHandlers';
import type { JobStore, JobUpdateResult } from '../persistence/jobStore';
import { pluginProtocolVersion, SETTINGS_LIST_CAP, SettingsListCapError, type SettingsStore } from '../persistence/settingsStore';
import type { FinishedScan } from '../scan/ipc';
import { refreshCardViews, runCardViewsForPlugin, type ScanPlugins } from '../scan/orchestrator';
import type { Pool } from '../scan/pool';
import type { ScannedRepos } from '../scannedRepos';
import type { JobPoller } from './jobPoller';
import { applyOpenDecisions, type OpenDecisionTargets } from './jobDecisionRecovery';
import type { JobCall, JobPool } from './jobPool';
import { openPluginLink } from './openPluginLink';
import * as pageInputCache from './pageInputCache';
import type { PluginRegistry } from './registry';
import { createPluginRunner, type PluginRunner, type PluginRunnerDeps } from './runner';
import { ensureShellEnv } from './shellEnv';
import * as statusCache from './statusCache';

/**
 * What scans need to call plugins: the stored plugin list, one runner and the
 * shared login shell environment. Only this file, the orchestrator and the
 * registry may import the runner (ADR-0047 clause 9), so the scan wiring gets
 * it from here. Pass the same `runner` to `registerPluginIpc`, so a page opens
 * against the `describe` that launch or Refresh got.
 */
export function createScanPlugins(deps: PluginRunnerDeps): ScanPlugins & { runner: PluginRunner } {
  return {
    listPlugins: () => deps.getStore().get().plugins,
    runner: createPluginRunner(deps),
    ensureShellEnv,
  };
}

export interface OpenPageDeps {
  /** The plugins stored in `settings.json`. */
  listPlugins(): readonly PluginRecord[];
  runner: Pick<PluginRunner, 'runPlugin' | 'latestDescribe'>;
  /** The current or last finished scan. */
  scannedRepos: Pick<ScannedRepos, 'get'>;
  statusCache: Pick<typeof statusCache, 'set'>;
  /**
   * Where the open decisions of a version 1 `status` result go, through
   * `applyOpenDecisions`. Leave out to read no `openDecisions`.
   */
  openDecisions?: OpenDecisionTargets;
}

type PageResult = PluginRunResult<PluginStatus>;

const stalePage = (message: string): PageResult => ({ ok: false, kind: 'STALE', message, stderr: '' });

// The runner returns its failures as results. This covers a bug that makes it
// reject, so the page or card still gets an error result.
const callFailed = (error: unknown): PageResult => ({
  ok: false,
  kind: 'SPAWN',
  message: `The plugin call failed: ${error instanceof Error ? error.message : String(error)}`,
  stderr: '',
});

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * The page input to pass to the runner: a fresh copy of `input` when it passes
 * `checkPageInput` for page `pageId` of `describe` at `place`, `null` for no
 * input, or `'STALE'`. `undefined` and `{}` are no input. Anything other than
 * a plain object is `STALE`, and so is any non-empty input for a version 0
 * plugin. A declared key that `input` leaves out is never a refusal (ADR-0066
 * clauses 7 and 8).
 */
export function acceptedPageInput(
  describe: PluginDescribe,
  pageId: string,
  input: unknown,
  place: ActionPlace,
  version: ProtocolVersion,
): PageInput | null | 'STALE' {
  if (input === undefined) return null;
  if (!isPlainRecord(input)) return 'STALE';
  // Copied before the check, so the checked object is the one sent.
  const copy: Record<string, unknown> = Object.fromEntries(Object.entries(input));
  if (Object.keys(copy).length === 0) return null;
  if (version !== 1) return 'STALE';
  // The describe schema has already checked the page `inputs` this reads.
  if (!checkPageInput(describe as DescribeForChecks, pageId, copy, place).ok) return 'STALE';
  return copy as PageInput;
}

/** A page request that passed every `checkPageRequest` check, with what the checks read. */
export interface CheckedPageRequest {
  ok: true;
  pluginPath: string;
  record: PluginRecord & { approvedHashes: PluginApprovedHashes };
  describe: PluginDescribe;
  page: PluginDescribe['contributions'][number] & { view: string };
  /** The repo realpath for a `repo.page`, or `null` for a `nav.page`. */
  repo: string | null;
  /** The checked copy of the input, or `null` for no input. */
  input: PageInput | null;
}

/**
 * A refused page request and the `STALE` result to return. `notEnabled` holds
 * the path when the plugin is not stored, enabled and approved. `inputRefused`
 * is set when only the input failed, with the plugin, view and repo it named.
 */
export interface RefusedPageRequest {
  ok: false;
  result: PageResult;
  notEnabled?: string;
  inputRefused?: { record: PluginRecord & { approvedHashes: PluginApprovedHashes }; viewId: string; repo: string | null; declaredInputs: string[] };
}

/** The input keys a page entry of a validated `describe` declares. */
export function declaredPageInputs(page: PluginDescribe['contributions'][number]): string[] {
  const { inputs } = page as { inputs?: unknown };
  return Array.isArray(inputs) ? inputs.filter((key): key is string => typeof key === 'string') : [];
}

/**
 * The checks `openPage` and `plugins:cachedPage` run before they act. The
 * arguments come from the renderer, which is untrusted, so this refuses with
 * `STALE` when an argument has the wrong type, when the path is not a stored,
 * enabled, approved plugin, when this session has no `describe` for it or its
 * latest one declares no `repo.page` or `nav.page` with that id and a view, or
 * when the repo doesn't fit the page: a `repo.page` needs a realpath from the
 * latest scan and a `nav.page` takes none (ADR-0047 clause 8, ADR-0049 clause
 * 14). It also refuses when `acceptedPageInput` refuses `input` (ADR-0066
 * clause 8). It calls no `runPlugin`.
 */
export function checkPageRequest(
  deps: Pick<OpenPageDeps, 'listPlugins' | 'runner' | 'scannedRepos'>,
  pluginPath: unknown,
  pageId: unknown,
  repoRealpath?: unknown,
  input?: unknown,
): CheckedPageRequest | RefusedPageRequest {
  const refused = (message: string, extra: Omit<RefusedPageRequest, 'ok' | 'result'> = {}): RefusedPageRequest => ({
    ok: false,
    result: stalePage(message),
    ...extra,
  });
  if (typeof pluginPath !== 'string' || typeof pageId !== 'string') return refused('The request names no plugin page.');
  if (repoRealpath !== undefined && typeof repoRealpath !== 'string') return refused('The request names no repo.');

  const record = deps.listPlugins().find((plugin) => plugin.path === pluginPath);
  if (record === undefined || !record.enabled || record.approvedHashes === null) {
    return refused('The plugin is not stored or not enabled.', { notEnabled: pluginPath });
  }
  const approved = record as PluginRecord & { approvedHashes: PluginApprovedHashes };
  const describe = deps.runner.latestDescribe(pluginPath);
  const page = describe?.contributions.find(
    (contribution) => (contribution.kind === 'repo.page' || contribution.kind === 'nav.page') && contribution.id === pageId,
  );
  if (describe === null || page === undefined || page.view === undefined) {
    return refused("The plugin's latest describe declares no such page.");
  }

  let repo: string | null;
  let place: ActionPlace;
  if (page.kind === 'nav.page') {
    if (repoRealpath !== undefined) return refused('A nav.page takes no repo.');
    repo = null;
    place = 'none';
  } else {
    if (repoRealpath === undefined || deps.scannedRepos.get(repoRealpath) === undefined) {
      return refused('The repo is not in the latest scan.');
    }
    repo = repoRealpath;
    place = 'repo';
  }
  const accepted = acceptedPageInput(describe, page.id, input, place, pluginProtocolVersion(record));
  if (accepted === 'STALE') {
    return refused("The page input no longer fits the page's declared inputs.", {
      inputRefused: { record: approved, viewId: page.view, repo, declaredInputs: declaredPageInputs(page) },
    });
  }
  return { ok: true, pluginPath, record: approved, describe, page: { ...page, view: page.view }, repo, input: accepted };
}

/**
 * Runs the view of the page `pageId` from the plugin at `pluginPath`. It
 * returns the `STALE` result of `checkPageRequest` before any `runPlugin` call
 * when that refuses the request, and otherwise passes only the checked copy of
 * the input to the page's `status` call (ADR-0066 clause 8). `runPlugin` then
 * checks the hashes again.
 *
 * An `ok` page result for a page opened with non-empty input goes into
 * `pageInputCache`, with the time, the plugin's stored hashes and the input
 * keys, while the plugin is still stored and enabled at those hashes
 * (ADR-0069 clause 5). Errors, `STALE` and `NEEDS_REVIEW` never do.
 *
 * Page calls skip the scan pool (ADR-0047 clause 14). Opening a `repo.page`
 * also runs each of the plugin's `repo.card` views marked `statusOnRefresh:
 * false` for that repo, with no input, and stores every result, errors too, in `statusCache`.
 * It resolves after those card calls end, so the cache is fresh by then; a
 * card call that fails never changes the page result. With `openDecisions`
 * set, each result, page or card, also goes to `applyOpenDecisions` with the
 * call's repo, or `null` for a `nav.page`, which reads only a successful
 * version 1 result.
 */
export async function openPage(
  deps: OpenPageDeps,
  pluginPath: unknown,
  pageId: unknown,
  repoRealpath?: unknown,
  input?: unknown,
): Promise<PageResult> {
  const checked = checkPageRequest(deps, pluginPath, pageId, repoRealpath, input);
  if (!checked.ok) return checked.result;
  const { record, describe, page } = checked;
  const pageInput = checked.input === null ? {} : { input: checked.input };

  const cacheResult = (result: PageResult): PageResult => {
    if (!result.ok || checked.input === null) return result;
    // A disable, remove or new approval may land while the call runs.
    const now = deps.listPlugins().find((plugin) => plugin.path === checked.pluginPath);
    if (now === undefined || !now.enabled || now.approvedHashes === null || !sameHashes(now.approvedHashes, record.approvedHashes)) {
      return result;
    }
    pageInputCache.putCachedPageResult(checked.pluginPath, page.view, checked.repo, checked.input, {
      result: result as PageInputCacheEntry['result'],
      cachedAt: Date.now(),
      hashes: record.approvedHashes,
      inputKeys: Object.keys(checked.input),
    });
    return result;
  };

  // The version is the stored approved one, never the newest (ADR-0055 clause
  // 6). Only an `ok` result is read, so STALE, NEEDS_REVIEW and errors are not.
  const recoverDecisions = async (repo: string | null, result: PageResult): Promise<PageResult> => {
    if (deps.openDecisions === undefined) return result;
    try {
      await applyOpenDecisions({
        ...deps.openDecisions,
        pluginPath: checked.pluginPath,
        protocolVersion: pluginProtocolVersion(record),
        repoRealpath: repo,
        result,
      });
    } catch (error) {
      // An unreadable `jobs.json` only leaves the decision unrecovered.
      console.error('Could not recover open job decisions from a page result', error);
    }
    return result;
  };

  const { pluginPath: path, repo } = checked;
  if (repo === null) {
    return deps.runner
      .runPlugin({ pluginPath: path, verb: 'status', viewId: page.view, ...pageInput })
      .then((result) => result as PageResult, callFailed)
      .then(cacheResult)
      .then((result) => recoverDecisions(null, result));
  }

  const runView = (viewId: string, viewInput: { input?: PageInput } = {}): Promise<PageResult> =>
    deps.runner
      .runPlugin({ pluginPath: path, verb: 'status', viewId, repoRealpath: repo, ...viewInput })
      .then((result) => result as PageResult, callFailed);

  const cardViews = new Set(
    describe.contributions
      .filter((contribution) => contribution.kind === 'repo.card' && contribution.statusOnRefresh === false)
      .flatMap((contribution) => (contribution.view === undefined ? [] : [contribution.view])),
  );
  const cards = Promise.allSettled(
    [...cardViews].map(async (viewId) => {
      const result = await runView(viewId).then((card) => recoverDecisions(repo, card));
      deps.statusCache.set({ pluginPath: path, viewId, repoRealpath: repo }, result);
    }),
  );
  const pageCall = runView(page.view, pageInput)
    .then(cacheResult)
    .then((result) => recoverDecisions(repo, result));
  const [result] = await Promise.all([pageCall, cards]);
  return result;
}

const isTextRecord = (value: unknown): value is PageInput =>
  isPlainRecord(value) && Object.values(value).every((item) => typeof item === 'string');

/**
 * The answer to `plugins:cachedPage`: the result `pageInputCache` holds for a
 * page opened with this input, after the same `checkPageRequest` checks as
 * `openPage`. It runs no plugin. It answers `{ entry: null }` when the request
 * is not an object, when a check fails, when the input is empty, or when the
 * cache holds nothing that still fits. When the plugin is not stored, enabled
 * and approved, it drops that path's entries. When only the input fails and
 * every input value is text, it asks the cache anyway, so an entry with a key
 * the page no longer declares is dropped (ADR-0069 clause 9).
 */
export function cachedPage(deps: Pick<OpenPageDeps, 'listPlugins' | 'runner' | 'scannedRepos'>, request: unknown): PluginCachedPageResult {
  const none: PluginCachedPageResult = { entry: null };
  if (!isPlainRecord(request)) return none;
  const { pluginPath, pageId, repoRealpath, input } = request;
  const checked = checkPageRequest(deps, pluginPath, pageId, repoRealpath, input);
  if (!checked.ok) {
    if (checked.notEnabled !== undefined) pageInputCache.clearPluginPageInputs(checked.notEnabled);
    const refused = checked.inputRefused;
    if (refused !== undefined && typeof pluginPath === 'string' && isTextRecord(input)) {
      pageInputCache.getCachedPageResult(
        { pluginPath, viewId: refused.viewId, repoRealpath: refused.repo, input },
        { hashes: refused.record.approvedHashes, enabled: refused.record.enabled, declaredInputs: refused.declaredInputs },
      );
    }
    return none;
  }
  if (checked.input === null) return none;
  const entry = pageInputCache.getCachedPageResult(
    { pluginPath: checked.pluginPath, viewId: checked.page.view, repoRealpath: checked.repo, input: checked.input },
    { hashes: checked.record.approvedHashes, enabled: checked.record.enabled, declaredInputs: declaredPageInputs(checked.page) },
  );
  return { entry: entry ?? null };
}

export const PLUGIN_PICKER_OPTIONS: OpenDialogOptions = { properties: ['openFile', 'openDirectory'] };

const STALE_MESSAGE = 'No plugin is stored at that path.';

export interface PluginIpcDeps {
  ipcMain: SettingsHandlersIpcMain;
  /** `dialog.showOpenDialog`, given the IPC event so the picker opens on the asking window. */
  showOpenDialog: SettingsHandlersDeps['showOpenDialog'];
  registry: PluginRegistry;
  /** The plugins stored in `settings.json`. */
  listPlugins(): PluginRecord[];
  /** The runner `createScanPlugins` made, which holds the latest `describe` of each plugin. */
  runner: OpenPageDeps['runner'] & Pick<PluginRunner, 'nextDescribe'>;
  scannedRepos: OpenPageDeps['scannedRepos'];
  /** The running scan, which settles when it ends, or `null` when no scan runs. */
  runningScan(): Promise<unknown> | null;
  /**
   * Told when the user disables, removes or approves a plugin, so polling of
   * its jobs stops or starts again (ADR-0057 clause 12).
   */
  jobPoller?: Pick<JobPoller, 'onPluginDisabled' | 'onPluginEnabled'>;
  openDecisions?: OpenPageDeps['openDecisions'];
  /** The pool every scan uses, which approval card calls share (ADR-0059). */
  pool: Pool;
  /** The last scan that returned a result, or `null` before the first. */
  lastFinishedScan(): FinishedScan | null;
  /** Lists a repo's top folder when a job ends. Leave out for `fs.promises.readdir`. */
  readdir?: JobEndCardViewsDeps['readdir'];
}

export interface ApprovalCardViewsDeps {
  listPlugins(): readonly PluginRecord[];
  resolveDescribe: PluginRegistry['resolveDescribe'];
  runner: Pick<PluginRunner, 'runPlugin'>;
  pool: Pool;
  runningScan(): Promise<unknown> | null;
  lastFinishedScan(): FinishedScan | null;
  openDecisions?: OpenDecisionTargets;
}

const sameHashes = (a: PluginApprovedHashes, b: PluginApprovedHashes): boolean =>
  a.command === b.command && a.manifest === b.manifest;

/**
 * Runs the `repo.card` views of a plugin the user just approved, once, for the
 * repos of the last finished scan, and sends each result to the window that
 * started that scan (ADR-0059). Call it only after `registry.approve` returns
 * `ok: true`. It reads the describe `resolveDescribe` gives and the hashes
 * stored now. If a scan is running, it waits for that scan to end and uses its
 * repos and id. It returns without a call when the stored plugin is not
 * enabled and approved, when `resolveDescribe` gives no describe, when no scan
 * has finished, or when the plugin is no longer enabled at the hashes it had
 * at the start. It starts no scan and runs no walk, no `readdir` and no git.
 * A result that ends after the plugin was removed, disabled or approved at
 * other hashes is dropped.
 */
export async function runCardViewsOnApproval(deps: ApprovalCardViewsDeps, pluginPath: string): Promise<void> {
  const stored = (): PluginRecord | undefined => deps.listPlugins().find((plugin) => plugin.path === pluginPath);
  const record = stored();
  if (record === undefined || !record.enabled || record.approvedHashes === null) return;
  const approved = record.approvedHashes;
  const resolved = deps.resolveDescribe(pluginPath);
  if (!resolved.ok) return;
  const stillApproved = (): boolean => {
    const now = stored();
    return now !== undefined && now.enabled && now.approvedHashes !== null && sameHashes(now.approvedHashes, approved);
  };

  // A running scan may have read the plugin list before the approval and so
  // call nothing for this plugin. Its repos will be the newest, so wait.
  await deps.runningScan()?.catch(() => undefined);
  const scan = deps.lastFinishedScan();
  if (scan === null || !stillApproved()) return;
  await runCardViewsForPlugin(pluginPath, resolved.describe, scan.repos, deps.pool, scan.scanId, {
    runner: deps.runner,
    protocolVersion: pluginProtocolVersion(record),
    send: scan.sendCardResult,
    keepResult: stillApproved,
    ...(deps.openDecisions === undefined ? {} : { openDecisions: deps.openDecisions }),
  });
}

export interface JobEndCardViewsDeps {
  listPlugins(): readonly PluginRecord[];
  resolveDescribe: PluginRegistry['resolveDescribe'];
  runner: Pick<PluginRunner, 'runPlugin'>;
  pool: Pool;
  lastFinishedScan(): FinishedScan | null;
  /** Lists the entry names of one folder, as `fs.promises.readdir` does. */
  readdir(folder: string): Promise<string[]>;
  openDecisions?: OpenDecisionTargets;
}

/**
 * Runs the `repo.card` views of the plugin whose job just ended, once, for
 * the job's repo only, and sends each result to the window that started the
 * last finished scan, tagged with that scan's id (ADR-0060). It does nothing
 * for a job with no repo, a repo missing from the last finished scan, no
 * finished scan, a plugin no longer enabled and approved, a plugin with no
 * describe, or a plugin with no card view a launch or Refresh would call. The
 * job may have changed the repo's files, so `when` rules match against the
 * names of one fresh `readdir` of the repo's top folder; a failed `readdir`
 * calls nothing. It runs no git command and starts no scan. A result that ends
 * after the plugin was removed, disabled or approved at other hashes is
 * dropped.
 */
export async function runCardViewsOnJobEnd(
  deps: JobEndCardViewsDeps,
  job: { key: { pluginPath: string }; repo: string | null },
): Promise<void> {
  if (job.repo === null) return;
  const scan = deps.lastFinishedScan();
  const repo = scan?.repos.find((candidate) => candidate.realpath === job.repo);
  if (scan === null || repo === undefined) return;
  const { pluginPath } = job.key;
  const stored = (): PluginRecord | undefined => deps.listPlugins().find((plugin) => plugin.path === pluginPath);
  const record = stored();
  if (record === undefined || !record.enabled || record.approvedHashes === null) return;
  const approved = record.approvedHashes;
  const resolved = deps.resolveDescribe(pluginPath);
  if (!resolved.ok || refreshCardViews(resolved.describe).size === 0) return;
  const stillApproved = (): boolean => {
    const now = stored();
    return now !== undefined && now.enabled && now.approvedHashes !== null && sameHashes(now.approvedHashes, approved);
  };

  let topLevelNames: string[];
  try {
    topLevelNames = await deps.readdir(repo.realpath);
  } catch {
    return;
  }
  if (!stillApproved()) return;
  await runCardViewsForPlugin(pluginPath, resolved.describe, [{ realpath: repo.realpath, topLevelNames }], deps.pool, scan.scanId, {
    runner: deps.runner,
    protocolVersion: pluginProtocolVersion(record),
    send: scan.sendCardResult,
    keepResult: stillApproved,
    ...(deps.openDecisions === undefined ? {} : { openDecisions: deps.openDecisions }),
  });
}

export interface ContributionsDeps {
  listPlugins(): readonly PluginRecord[];
  runner: Pick<PluginRunner, 'nextDescribe'>;
  registry: Pick<PluginRegistry, 'resolveDescribe'>;
  runningScan(): Promise<unknown> | null;
}

/**
 * The contributions, and any version 1 actions, of each stored plugin that is enabled and approved, in
 * stored order, from a `describe` main validated (ADR-0047 clause 18). For each
 * plugin it takes the describe `registry.resolveDescribe` gives, the same one
 * the job handlers check actions against. Failing that, while a scan runs, it waits for
 * a valid `describe` of that plugin, for every running one to fail, or for the
 * scan to end, because
 * at launch the scan runs `describe` only once it finds a repo. It never
 * starts a `describe` or any other plugin call (ADR-0047 clause 13). A plugin
 * with no `describe`, or whose `describe` failed, is left out.
 */
export async function pluginContributions(deps: ContributionsDeps): Promise<PluginContributions[]> {
  const plugins = deps
    .listPlugins()
    .filter((record) => record.enabled && record.approvedHashes !== null)
    .map((record) => record.path);
  const resolved = (pluginPath: string): PluginDescribe | null => {
    const result = deps.registry.resolveDescribe(pluginPath);
    return result.ok ? result.describe : null;
  };
  const entry = (pluginPath: string, describe: PluginDescribe): PluginContributions => {
    const actions = declaredActions(describe);
    return actions.length === 0
      ? { path: pluginPath, contributions: describe.contributions }
      : { path: pluginPath, contributions: describe.contributions, actions };
  };
  const found = await Promise.all(
    plugins.map(async (pluginPath): Promise<PluginContributions | null> => {
      const known = resolved(pluginPath);
      if (known !== null) return entry(pluginPath, known);
      const scan = deps.runningScan();
      if (scan === null) return null;
      const wait = deps.runner.nextDescribe(pluginPath);
      const scanEnded = scan.then(
        () => resolved(pluginPath),
        () => resolved(pluginPath),
      );
      try {
        const describe = await Promise.race([wait.settled, scanEnded]);
        return describe === null ? null : entry(pluginPath, describe);
      } finally {
        wait.cancel();
      }
    }),
  );
  return found.filter((entry): entry is PluginContributions => entry !== null);
}

export interface PluginIpc {
  /** Resolves once every approval card call started so far has ended. */
  approvalCardsIdle(): Promise<void>;
  /**
   * Starts `runCardViewsOnJobEnd` for a job the poller saw end, without
   * waiting for it, and logs a failure. The job poller's `onJobEnded`.
   */
  onJobEnded(job: { key: { pluginPath: string }; repo: string | null }): void;
  /** Resolves once every card call `onJobEnded` started so far has ended. */
  jobEndCardsIdle(): Promise<void>;
}

export function registerPluginIpc(deps: PluginIpcDeps): PluginIpc {
  const { ipcMain, registry } = deps;
  const approvalDeps: ApprovalCardViewsDeps = {
    listPlugins: deps.listPlugins,
    resolveDescribe: (pluginPath) => registry.resolveDescribe(pluginPath),
    runner: deps.runner,
    pool: deps.pool,
    runningScan: deps.runningScan,
    lastFinishedScan: deps.lastFinishedScan,
    ...(deps.openDecisions === undefined ? {} : { openDecisions: deps.openDecisions }),
  };
  const approvalCalls = new Set<Promise<void>>();

  // Strict equality with a stored path also refuses every non-string value.
  const storedPath = (value: unknown): string | null =>
    deps.listPlugins().find((plugin) => plugin.path === value)?.path ?? null;

  const staleReview = (value: unknown): PluginReview => ({
    stage: 'refused',
    path: typeof value === 'string' ? value : '',
    error: 'STALE',
    message: STALE_MESSAGE,
  });
  const staleChange: PluginChangeResult = { ok: false, error: 'STALE', message: STALE_MESSAGE };

  // Settings values go to the renderer only through `settings:getPluginSections`,
  // which leaves out the ones the plugin no longer declares.
  ipcMain.handle(IPC_CHANNELS.pluginsList, () => deps.listPlugins().map(({ settings: _settings, ...record }) => record));

  ipcMain.handle(IPC_CHANNELS.pluginsSummaries, (): Promise<PluginSummary[]> => registry.listSummaries());

  ipcMain.handle(IPC_CHANNELS.pluginsPick, async (event): Promise<PluginPickResult> => {
    const picked = await deps.showOpenDialog(event, PLUGIN_PICKER_OPTIONS);
    const pluginPath = picked.filePaths[0];
    if (picked.canceled || pluginPath === undefined) return { canceled: true };
    let added;
    try {
      added = await registry.addPickedPlugin(pluginPath);
    } catch (error) {
      if (error instanceof SettingsListCapError) {
        return { ok: false, message: `You can add at most ${SETTINGS_LIST_CAP} plugins.` };
      }
      throw error;
    }
    if (!added.ok) return added;
    // A remove may land between the add and this read.
    const plugin = deps.listPlugins().find((record) => record.path === pluginPath);
    return plugin === undefined ? { ok: false, message: STALE_MESSAGE } : { ok: true, plugin };
  });

  ipcMain.handle(IPC_CHANNELS.pluginsReview, async (_event, value): Promise<PluginReview> => {
    const pluginPath = storedPath(value);
    return pluginPath === null ? staleReview(value) : registry.getReview(pluginPath);
  });

  ipcMain.handle(IPC_CHANNELS.pluginsConfirmWarning, async (_event, value): Promise<PluginReview> => {
    const pluginPath = storedPath(value);
    return pluginPath === null ? staleReview(value) : registry.confirmWarning(pluginPath);
  });

  // The registry checks the shape of `hashes` itself.
  ipcMain.handle(IPC_CHANNELS.pluginsApprove, async (_event, value, hashes): Promise<PluginChangeResult> => {
    const pluginPath = storedPath(value);
    if (pluginPath === null) return staleChange;
    const result = await registry.approve(pluginPath, hashes);
    if (!result.ok) return result;
    // Not awaited, so the reply doesn't wait on the plugin. The renderer holds
    // results that arrive before it reloads the plugin's contributions.
    const cards = runCardViewsOnApproval(approvalDeps, pluginPath).catch((error: unknown) => {
      console.error('Could not run the card views of an approved plugin', error);
    });
    approvalCalls.add(cards);
    void cards.finally(() => approvalCalls.delete(cards));
    // The plugin is approved even when `jobs.json` can't be read; its jobs
    // then wait for the next launch.
    await deps.jobPoller?.onPluginEnabled(pluginPath).catch((error: unknown) => {
      console.error('Could not resume polling the jobs of an approved plugin', error);
    });
    return result;
  });

  ipcMain.handle(IPC_CHANNELS.pluginsDisable, async (_event, value): Promise<PluginChangeResult> => {
    const pluginPath = storedPath(value);
    if (pluginPath === null) return staleChange;
    const result = await registry.disable(pluginPath);
    if (result.ok) {
      pageInputCache.clearPluginPageInputs(pluginPath);
      deps.jobPoller?.onPluginDisabled(pluginPath);
    }
    return result;
  });

  ipcMain.handle(IPC_CHANNELS.pluginsRemove, async (_event, value): Promise<PluginChangeResult> => {
    const pluginPath = storedPath(value);
    if (pluginPath === null) return staleChange;
    const result = await registry.remove(pluginPath);
    if (result.ok) {
      pageInputCache.clearPluginPageInputs(pluginPath);
      deps.jobPoller?.onPluginDisabled(pluginPath);
    }
    return result;
  });

  ipcMain.handle(IPC_CHANNELS.pluginsContributions, (): Promise<PluginContributions[]> =>
    pluginContributions({ listPlugins: deps.listPlugins, runner: deps.runner, registry, runningScan: deps.runningScan }),
  );

  ipcMain.handle(IPC_CHANNELS.pluginsOpenLink, (_event, url): Promise<PluginOpenLinkResult> => openPluginLink(url));

  const pageDeps: OpenPageDeps = {
    listPlugins: deps.listPlugins,
    runner: deps.runner,
    scannedRepos: deps.scannedRepos,
    statusCache,
    ...(deps.openDecisions === undefined ? {} : { openDecisions: deps.openDecisions }),
  };
  ipcMain.handle(
    IPC_CHANNELS.pluginsOpenPage,
    (_event, pluginPath, pageId, repoRealpath, input): Promise<PluginRunResult<PluginStatus>> =>
      openPage(pageDeps, pluginPath, pageId, repoRealpath, input),
  );
  ipcMain.handle(IPC_CHANNELS.pluginsCachedPage, (_event, request): PluginCachedPageResult => cachedPage(pageDeps, request));

  const jobEndDeps: JobEndCardViewsDeps = {
    listPlugins: deps.listPlugins,
    resolveDescribe: (pluginPath) => registry.resolveDescribe(pluginPath),
    runner: deps.runner,
    pool: deps.pool,
    lastFinishedScan: deps.lastFinishedScan,
    readdir: deps.readdir ?? ((folder) => readdir(folder)),
    ...(deps.openDecisions === undefined ? {} : { openDecisions: deps.openDecisions }),
  };
  const jobEndCalls = new Set<Promise<void>>();

  return {
    approvalCardsIdle: async () => {
      await Promise.all(approvalCalls);
    },
    onJobEnded: (job) => {
      const cards = runCardViewsOnJobEnd(jobEndDeps, job).catch((error: unknown) => {
        console.error('Could not run the card views of a finished job', error);
      });
      jobEndCalls.add(cards);
      void cards.finally(() => jobEndCalls.delete(cards));
    },
    jobEndCardsIdle: async () => {
      await Promise.all(jobEndCalls);
    },
  };
}

export interface PluginJobIpcDeps {
  ipcMain: SettingsHandlersIpcMain;
  /** Where the stored plugins come from, and where the runner stores `enabled: false` on a hash mismatch. */
  getStore(): Pick<SettingsStore, 'get' | 'updatePlugin'>;
  /** The registry's `resolveDescribe`, which gives the describe that actions are checked against. */
  resolveDescribe: PluginRegistry['resolveDescribe'];
  /** The current or last finished scan. */
  scannedRepos: Pick<ScannedRepos, 'get'>;
  jobStore: Pick<JobStore, 'listJobs' | 'getJob' | 'startJob' | 'setStateIfActive' | 'appendHistory' | 'markOpened'>;
  jobPool: Pick<JobPool, 'submitJobCall'>;
  jobPoller: Pick<JobPoller, 'resume' | 'setVisibleJobs' | 'getEvents' | 'latestDecision' | 'latestThread' | 'readAnsweredSeq'>;
  /** Pushes an update on `plugin:jobUpdate`. */
  sendJobUpdate(update: PluginJobUpdate): void;
  /** The app clock in milliseconds, for `you` History entries and `lastOpenedAt`. Leave out for `Date.now`. */
  now?(): number;
}

/**
 * The input pairs of a `start` History entry: one per declared input of
 * `action`, in declared order, holding the field's label and the value sent as
 * text. A `select` field's options are plain strings, so each option is its
 * own label and the sent value is shown as it is.
 */
export function startEntryInput(action: PluginAction, values: Record<string, PluginSettingValue>): { label: string; value: string }[] {
  return (action.inputs ?? []).map((field) => ({ label: field.label, value: String(values[field.id]) }));
}

type RunFailure = Extract<PluginRunResult, { ok: false }>;

/** A job request that passed every check, with what the checks read. */
interface CurrentJob {
  ok: true;
  key: PluginJobKey;
  plugin: PluginRecord;
  job: PluginJobRecord;
  action: PluginAction;
  describe: PluginDescribe;
}

const refuse = (kind: 'STALE' | 'NEEDS_REVIEW' | 'REFUSED', message: string): PluginJobFailure => ({ ok: false, kind, message });
const NEEDS_REVIEW = refuse('NEEDS_REVIEW', 'The plugin is not stored, not enabled or not approved for protocol version 1.');
const failed = (error: RunFailure): PluginJobFailure => ({ ok: false, kind: 'FAILED', error });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';
const keyString = (key: PluginJobKey): string => JSON.stringify([key.pluginPath, key.jobId]);
const FINISHED_STATES: readonly PluginJobState[] = ['done', 'failed', 'cancelled'];

/** The actions of a version 1 `describe`, which the runner has checked against the schema. */
function declaredActions(describe: PluginDescribe | null): PluginAction[] {
  return describe !== null && Array.isArray(describe.actions) ? (describe.actions as PluginAction[]) : [];
}

/**
 * Whether `input` holds exactly the action's declared input ids, each with a
 * value of its field's type. The schema keeps input ids unique, so matching
 * the count and finding every id rules out extra keys.
 */
export function inputFitsAction(action: PluginAction, input: Record<string, unknown>): boolean {
  const fields = action.inputs ?? [];
  return (
    Object.keys(input).length === fields.length &&
    fields.every((field) => Object.hasOwn(input, field.id) && fitsSettingField(field, input[field.id]))
  );
}

/** Whether every key of `input` is a declared input id of the action, with a value of its field's type. */
function inputKeysFit(action: PluginAction, input: Record<string, unknown>): boolean {
  const fields = new Map((action.inputs ?? []).map((field) => [field.id, field]));
  return Object.entries(input).every(([key, value]) => {
    const field = fields.get(key);
    return field !== undefined && fitsSettingField(field, value);
  });
}

/**
 * Why `presetInput` no longer fits action `actionId` in `describe`, or `null`
 * when it fits. It runs the same `actionTargetErrors` check the runner runs when
 * it reads the plugin output that printed this target (ADR-0046 clause 4, ADR-0061 clause 5),
 * so an undeclared field, a value of another type and a `select` value outside
 * its options all fail.
 */
function presetInputError(
  describe: PluginDescribe,
  actionId: string,
  presetInput: Record<string, unknown>,
  place: ActionPlace,
): string | null {
  // `PluginDescribe` leaves `actions` untyped; the describe schema has already
  // checked the shape. `actionTargetErrors` checks each value's type itself.
  const target = { run: actionId, input: presetInput as Record<string, string | number | boolean> };
  const [first] = actionTargetErrors(describe as DescribeForChecks, [{ target }], place);
  return first ?? null;
}

/** Builds the `plugin:jobUpdate` sender for the windows `targets` returns, skipping any already closed. */
export function jobUpdateSender(
  targets: () => readonly { send(channel: string, update: PluginJobUpdate): void; isDestroyed(): boolean }[],
): (update: PluginJobUpdate) => void {
  return (update) => {
    for (const target of targets()) if (!target.isDestroyed()) target.send(IPC_CHANNELS.pluginJobUpdate, update);
  };
}

/**
 * Wires the job channels. Every value comes from the renderer, which is
 * untrusted. Before any job pool call, `runAction`, `answer`, `cancel` and
 * `message` need the plugin stored, enabled, approved and protocol version 1,
 * or return `NEEDS_REVIEW`. They return `STALE` when the job key is not in
 * `jobs.json`, the action is not in the describe `resolveDescribe` gives, or
 * the repo is not in the latest scan (ADR-0047 clause 8, ADR-0056 clause 8,
 * ADR-0057 clause 16). With no such describe they return its `STALE` or
 * `NEEDS_REVIEW`. `runAction` also returns `STALE` when its `presetInput` no
 * longer fits the action in that describe, or when the form values merged with
 * the preset input do not hold exactly the action's declared inputs.
 * `openJob` checks only `jobs.json`, and `setVisibleJobs` drops keys not
 * in it. `run`,
 * `answer`, `cancel` and `message` go out only from these handlers, which a
 * user's press starts (ADR-0057 clause 6). Once one of them succeeds, it adds
 * one `you` History entry to the job's record; a refused or failed call adds
 * none (ADR-0063 clause 5). The file starts no timer; polling is the poller's
 * (ADR-0057 clause 8).
 */
export function registerPluginJobIpc(deps: PluginJobIpcDeps): void {
  const { ipcMain, jobStore, jobPool, jobPoller } = deps;

  const approvedPlugin = (pluginPath: string): PluginRecord | null => {
    const record = deps.getStore().get().plugins.find((plugin) => plugin.path === pluginPath);
    if (record === undefined || !record.enabled || record.approvedHashes === null || record.protocolVersion !== 1) return null;
    return record;
  };

  const context = (describe: PluginDescribe) => ({ store: deps.getStore(), describe });
  const now = deps.now ?? Date.now;

  // Runs only after the user's call succeeded (ADR-0063 clause 5). The plugin
  // already acted on the call, so a failed write is logged and the reply stays
  // a success.
  const addYouEntry = async (key: PluginJobKey, entry: JobHistoryEntry): Promise<void> => {
    try {
      await jobStore.appendHistory(key, [entry]);
    } catch (error) {
      console.error('Could not add a History entry for a job call', error);
    }
  };

  const currentJob = async (pluginPath: unknown, jobId: unknown): Promise<CurrentJob | PluginJobFailure> => {
    if (!isText(pluginPath) || !isText(jobId)) return refuse('STALE', 'The request names no job.');
    const plugin = approvedPlugin(pluginPath);
    if (plugin === null) return NEEDS_REVIEW;
    const key = { pluginPath, jobId };
    const job = await jobStore.getJob(key);
    if (job === 'STALE') return refuse('STALE', 'No job with that key is in jobs.json.');
    const resolved = deps.resolveDescribe(pluginPath);
    if (!resolved.ok) return refuse(resolved.kind, resolved.message);
    const { describe } = resolved;
    const action = declaredActions(describe).find((candidate) => candidate.id === job.actionId);
    if (action === undefined) return refuse('STALE', "The plugin's latest describe declares no such action.");
    if (job.repo !== null && deps.scannedRepos.get(job.repo) === undefined) {
      return refuse('STALE', 'The repo is not in the latest scan.');
    }
    return { ok: true, key, plugin, job, action, describe };
  };

  // Runs after a successful `answer` or `cancel`: the record first, then the
  // renderer, then polling, so the next poll sees the new state.
  const setStateAndResume = async (key: PluginJobKey, state: PluginJobState): Promise<JobCallReply> => {
    const updated = await jobStore.setStateIfActive(key, state);
    // The poller stored a finished state while the call ran. That state stands,
    // and the poller has already pushed it.
    if (updated === 'FINISHED') return { ok: true };
    if (updated !== 'OK') return refuse('STALE', 'The job left jobs.json while the call ran.');
    deps.sendJobUpdate({ type: 'state', key, state });
    await jobPoller.resume(key);
    return { ok: true };
  };

  // Keys with an `answer` or `cancel` under way. Each handler checks the
  // record's state before its call and sets it only after, so without this two
  // quick presses could both reach the plugin. The key is taken before the
  // record and decision are read, so a press never acts on a state that
  // another press changes while it waits.
  const pending = new Set<string>();
  const onePerJob = async (
    pluginPath: unknown,
    jobId: unknown,
    call: (current: CurrentJob) => Promise<JobCallReply>,
  ): Promise<JobCallReply> => {
    if (!isText(pluginPath) || !isText(jobId)) return refuse('STALE', 'The request names no job.');
    const id = keyString({ pluginPath, jobId });
    if (pending.has(id)) return refuse('STALE', 'Another answer or cancel for this job is still running.');
    pending.add(id);
    try {
      const current = await currentJob(pluginPath, jobId);
      return current.ok ? await call(current) : current;
    } finally {
      pending.delete(id);
    }
  };

  ipcMain.handle(IPC_CHANNELS.pluginRunAction, async (_event, request): Promise<RunActionResult> => {
    if (!isObject(request)) return refuse('STALE', 'The request is malformed.');
    const { pluginPath, actionId, repo, input, presetInput } = request;
    if (
      !isText(pluginPath) ||
      !isText(actionId) ||
      !(repo === null || isText(repo)) ||
      !isObject(input) ||
      !(presetInput === undefined || isObject(presetInput))
    ) {
      return refuse('STALE', 'The request is malformed.');
    }
    const plugin = approvedPlugin(pluginPath);
    if (plugin === null) return NEEDS_REVIEW;
    const resolved = deps.resolveDescribe(pluginPath);
    if (!resolved.ok) return refuse(resolved.kind, resolved.message);
    const { describe } = resolved;
    const action = declaredActions(describe).find((candidate) => candidate.id === actionId);
    if (action === undefined) return refuse('STALE', "The plugin's latest describe declares no such action.");
    if (action.scope === 'repo' && repo === null) return refuse('STALE', 'This action runs on a repo, and the request names none.');
    if (action.scope === 'none' && repo !== null) return refuse('STALE', 'This action runs on no repo, and the request names one.');
    if (repo !== null && deps.scannedRepos.get(repo) === undefined) return refuse('STALE', 'The repo is not in the latest scan.');
    // The preset input passed the plugin's describe when the plugin printed it,
    // but the describe may have changed since (ADR-0061 clause 8).
    if (presetInput !== undefined && presetInputError(describe, actionId, presetInput, repo === null ? 'none' : 'repo') !== null) {
      return refuse('STALE', "The preset input no longer fits the action's declared inputs.");
    }
    // Only a checked preset input is merged, and its values win (ADR-0061 clause 9).
    const merged = { ...input, ...presetInput };
    if (!inputKeysFit(action, merged)) return refuse('STALE', "The input does not match the action's declared inputs.");
    if (!inputFitsAction(action, merged)) return refuse('STALE', 'The input does not fill every declared input of the action.');

    const values = merged as Record<string, PluginSettingValue>;
    const call = { verb: 'run' as const, actionId, ...(repo === null ? {} : { repoRealpath: repo }), input: values };
    const runFailure: { error?: RunFailure } = {};
    // startJob runs the duplicate check and stores the record in its write
    // queue, so two quick presses can't both start a job (ADR-0057 clause 10).
    const started = await jobStore.startJob({ pluginPath, actionId, repo, input: values }, async () => {
      const result = await jobPool.submitJobCall(plugin, call, context(describe));
      if (!result.ok) {
        runFailure.error = result;
        throw new Error(result.message);
      }
      return result.value.jobId;
    });
    if (started.kind === 'DUPLICATE') {
      return { ok: false, kind: 'DUPLICATE', jobId: started.jobId, message: 'A job with the same input is already running.' };
    }
    if (started.kind === 'ERROR') {
      return failed(runFailure.error ?? { ok: false, kind: started.code === 'SPAWN_FAILED' ? 'SPAWN' : 'SCHEMA', message: started.message, stderr: '' });
    }
    const key = { pluginPath: started.job.pluginPath, jobId: started.job.jobId };
    await addYouEntry(key, { actor: 'you', at: now(), kind: 'start', data: { input: startEntryInput(action, values) } });
    // Read again so the reply holds the start entry. A record pruned or
    // unreadable meanwhile leaves the one `startJob` stored.
    const reread = await jobStore.getJob(key).catch(() => 'STALE' as const);
    const job = reread === 'STALE' ? started.job : reread;
    await jobPoller.resume(key);
    return { ok: true, jobId: job.jobId, job };
  });

  ipcMain.handle(IPC_CHANNELS.pluginAnswer, async (_event, request): Promise<JobCallReply> => {
    if (!isObject(request)) return refuse('STALE', 'The request is malformed.');
    const { decisionId, choice, notes } = request;
    if (!isText(decisionId) || !isText(choice) || !(notes === undefined || isText(notes))) {
      return refuse('STALE', 'The request is malformed.');
    }
    return onePerJob(request.pluginPath, request.jobId, async (current) => {
      const decision = current.job.state === 'waiting' ? jobPoller.latestDecision(current.key) : null;
      if (decision === null || decision.id !== decisionId) return refuse('STALE', "That is not the job's latest open decision.");
      if (!decision.options.some((option) => option.id === choice)) return refuse('STALE', "That choice is not one of the decision's options.");
      if ((decision.requiresNotes ?? []).includes(choice) && (notes ?? '').trim() === '') {
        return refuse('REFUSED', 'This choice needs notes.');
      }
      const read = await jobPoller.readAnsweredSeq(current.key);
      if (read !== null) return failed(read);
      const answer: JobCall = { verb: 'answer', jobId: current.key.jobId, decisionId, choice, ...(notes === undefined ? {} : { notes }) };
      const result = await jobPool.submitJobCall(current.plugin, answer, context(current.describe));
      if (!result.ok) return failed(result);
      await addYouEntry(current.key, {
        actor: 'you',
        at: now(),
        kind: 'answer',
        data: { decisionId, title: decision.title, choice, notes: notes ?? '' },
      });
      return setStateAndResume(current.key, 'running');
    });
  });

  ipcMain.handle(IPC_CHANNELS.pluginCancel, async (_event, request): Promise<JobCallReply> => {
    if (!isObject(request)) return refuse('STALE', 'The request is malformed.');
    return onePerJob(request.pluginPath, request.jobId, async (current) => {
      if (current.action.cancellable !== true) return refuse('REFUSED', 'This action is not declared cancellable.');
      if (FINISHED_STATES.includes(current.job.state)) return refuse('STALE', 'The job has already finished.');
      const read = await jobPoller.readAnsweredSeq(current.key);
      if (read !== null) return failed(read);
      const result = await jobPool.submitJobCall(current.plugin, { verb: 'cancel', jobId: current.key.jobId }, context(current.describe));
      if (!result.ok) return failed(result);
      await addYouEntry(current.key, { actor: 'you', at: now(), kind: 'cancel', data: {} });
      return setStateAndResume(current.key, 'cancelling');
    });
  });

  ipcMain.handle(IPC_CHANNELS.pluginMessage, async (_event, request): Promise<JobCallReply> => {
    if (!isObject(request) || !isText(request.text)) return refuse('STALE', 'The request is malformed.');
    const { text } = request;
    if (text.trim() === '') return refuse('REFUSED', 'The reply is empty.');
    const current = await currentJob(request.pluginPath, request.jobId);
    if (!current.ok) return current;
    // Only the job's own thread decides, never a flag on the action.
    const thread = jobPoller.latestThread(current.key);
    if (thread === null) return refuse('REFUSED', 'The app holds no thread for this job.');
    if (!thread.acceptsText) return refuse('REFUSED', "The job's thread takes no text.");
    const result = await jobPool.submitJobCall(current.plugin, { verb: 'message', jobId: current.key.jobId, text }, context(current.describe));
    if (!result.ok) return failed(result);
    await addYouEntry(current.key, { actor: 'you', at: now(), kind: 'message', data: { text } });
    await jobPoller.resume(current.key);
    return { ok: true };
  });

  // A disabled plugin's jobs stay readable, so this checks only `jobs.json`.
  ipcMain.handle(IPC_CHANNELS.pluginOpenJob, async (_event, request): Promise<OpenJobResult> => {
    if (!isObject(request) || !isText(request.pluginPath) || !isText(request.jobId)) return refuse('STALE', 'The request names no job.');
    const key = { pluginPath: request.pluginPath, jobId: request.jobId };
    const job = await jobStore.getJob(key);
    if (job === 'STALE') return refuse('STALE', 'No job with that key is in jobs.json.');
    return { ok: true, job, events: jobPoller.getEvents(key) };
  });

  // Sent when the job page opens. It checks only `jobs.json`, never whether a
  // plugin is enabled, so a version 0 setup can still mark a record it holds
  // (ADR-0063 clauses 6 and 9). A key not in the file gets `STALE` and no
  // write, and the store never creates the file here (ADR-0063 clause 10).
  ipcMain.handle(IPC_CHANNELS.jobsMarkOpened, async (_event, pluginPath, jobId): Promise<JobUpdateResult> => {
    if (!isText(pluginPath) || !isText(jobId)) return 'STALE';
    return jobStore.markOpened({ pluginPath, jobId }, now());
  });

  ipcMain.handle(IPC_CHANNELS.pluginListJobs, (): Promise<PluginJobRecord[]> => jobStore.listJobs());

  ipcMain.handle(IPC_CHANNELS.pluginSetVisibleJobs, async (_event, request): Promise<void> => {
    if (!isObject(request) || !Array.isArray(request.keys)) return;
    const stored = new Set((await jobStore.listJobs()).map(keyString));
    const keys = request.keys.flatMap((key: unknown) =>
      isObject(key) && isText(key.pluginPath) && isText(key.jobId) && stored.has(keyString({ pluginPath: key.pluginPath, jobId: key.jobId }))
        ? [{ pluginPath: key.pluginPath, jobId: key.jobId }]
        : [],
    );
    await jobPoller.setVisibleJobs(keys);
  });
}
