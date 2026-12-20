// Joins the walker and the git readers into one scan (ADR-0003 clauses 5 and
// 6). It decides order and concurrency only: every git detail comes from the
// readers in `src/main/git`, which run git through `runGit` (ADR-0001,
// ADR-0006). It caches nothing across scans, so each scan re-runs every reader
// (ADR-0005 clauses 1 and 7), and its result holds only the repos this scan
// found. With Fetch on refresh on, it fetches each repo first (ADR-0008). With
// a plugin enabled, it also calls that plugin's `repo.card` views for each repo
// through the runner (ADR-0047 clause 14). `runCardViewsForPlugin` makes those
// calls, for a scan and for an approval (ADR-0059).

import os from 'node:os';
import path from 'node:path';
import { canFastForward } from '../../shared/canFastForward';
import {
  worktreeState,
  type HostCountsMessage,
  type HostCountsResult,
  type PluginCardResult,
  type PluginDescribe,
  type PluginRecord,
  type PluginRunResult,
  type PluginStatus,
  type ProjectType,
  type ProtocolVersion,
  type RepoDetails,
  type ScanEvent,
  type WorktreeInfo,
} from '../../shared/types';
import { fetchRemote } from '../git/fetch';
import { getRemote } from '../git/remote';
import { normalizeRemoteUrl, toWebPageUrl } from '../git/remoteUrl';
import { getRepoDetails, getStatusFacts, unwrapGit as unwrap } from '../git/repoDetails';
import { GitNotFoundError, findFilterNames, locateGit, runGit } from '../git/runGit';
import { checkWorktreePath, findLinkedWorktree, getWorktrees } from '../git/worktrees';
import { pluginProtocolVersion } from '../persistence/settingsStore';
import { contributionApplies } from '../plugins/contributionApplies';
import { applyOpenDecisions, type OpenDecisionTargets } from '../plugins/jobDecisionRecovery';
import { detectProjectTypes } from '../project/detectProjectTypes';
import { createPool, DEFAULT_CONCURRENCY, type Pool } from './pool';
import { walkRoots, type FoundRepo, type WalkOptions } from './walker';

export interface ScanRequest extends WalkOptions {
  roots: readonly string[];
  /** The Fetch on refresh setting (ADR-0008). Leave out for no fetch. */
  fetchOnRefresh?: boolean;
}

export interface ScanDeps {
  walk?: typeof walkRoots;
  /**
   * The pool every git and plugin job of the scan runs in. `scan/ipc.ts`
   * passes its one pool to every scan, and `pluginIpc.ts` runs approval card
   * calls in the same pool, so together they stay under its limit (ADR-0054
   * clause 4, ADR-0059). Leave out for a new pool of `concurrency`.
   */
  pool?: Pool;
  concurrency?: number;
  homeDir?: string;
  /** Finds the git binary before any job is queued. */
  locateGit?: () => string | null;
  /**
   * Requests each repo's issue and pull request counts and sends the results
   * (ADR-0043). Leave out for no counts. `appIpc.ts` passes the real
   * `getHostCounts`, because its module imports Electron and this one doesn't.
   */
  hostCounts?: {
    getHostCounts: GetHostCounts;
    send(message: HostCountsMessage): void;
  };
  /**
   * Calls each enabled plugin's `repo.card` views that apply to each repo,
   * except `statusOnRefresh: false` ones, and sends each result as it ends
   * (ADR-0047 clauses 13 and 14). Leave out for no plugin calls.
   */
  plugins?: ScanPlugins & { send(message: PluginCardResult): void };
  /**
   * Told, when the scan returns, its id and the realpath and top-folder names
   * of each repo in `ScanResult.repos`. Not called when the scan throws.
   */
  onCardRepos?(scan: { scanId: number; repos: CardRepo[] }): void;
}

/** A repo a card view may be called for, with the names a `when` rule matches against (ADR-0049 clause 13). */
export interface CardRepo {
  realpath: string;
  topLevelNames: readonly string[];
}

/** What a scan needs to call plugins. `pluginIpc.ts` builds the real one. */
export interface ScanPlugins {
  /** The stored plugins. A scan reads them once, when it starts. */
  listPlugins(): readonly PluginRecord[];
  /**
   * The parts of the runner in `src/main/plugins/runner.ts` that a scan uses,
   * spelled out so this module's imports never reach the runner's.
   */
  runner: {
    runPlugin(
      request:
        | { pluginPath: string; verb: 'describe' }
        | { pluginPath: string; verb: 'status'; viewId: string; repoRealpath: string },
    ): Promise<PluginRunResult<PluginDescribe | PluginStatus>>;
    latestDescribe(pluginPath: string): PluginDescribe | null;
  };
  /** `ensureShellEnv` in `src/main/plugins/shellEnv.ts`. */
  ensureShellEnv(): Promise<unknown>;
  /**
   * Where the open decisions of a version 1 card result go, through
   * `applyOpenDecisions`. Leave out to read no `openDecisions`.
   */
  openDecisions?: OpenDecisionTargets;
}

/** `getHostCounts` in `src/main/hosts/hostCounts.ts`. */
export type GetHostCounts = (remote: string | null) => Promise<HostCountsResult>;

export interface ScannedRepo {
  id: string;
  name: string;
  path: string;
  realpath: string;
  /**
   * The origin URL from `repoDetails`, with credentials removed; `null` when
   * the repo has no remote, `undefined` when its git calls failed.
   */
  remoteUrl: string | null | undefined;
}

export interface ScanResult {
  /** The roots this scan walked, as configured. */
  roots: string[];
  /**
   * Every repo this scan found. A linked worktree whose main repo this scan
   * also found is left out, because it appears in that repo's `worktrees`.
   */
  repos: ScannedRepo[];
  /** Realpaths of the linked worktrees left out of `repos`. */
  grouped: string[];
  /** Roots that ended with a `rootError`, as configured. */
  rootErrors: string[];
  /** Folders below a root that the walk could not read or skipped. */
  dirErrors: string[];
}

export function toDisplayPath(p: string, homeDir: string): string {
  if (p === homeDir) return '~';
  const prefix = homeDir.endsWith(path.sep) ? homeDir : homeDir + path.sep;
  return p.startsWith(prefix) ? `~${path.sep}${p.slice(prefix.length)}` : p;
}

/**
 * Fetches the remote the card shows, when the repo has one. Resolves to the
 * failure fields to put on the card, empty when there is nothing to show. A
 * failed fetch never stops the details read (ADR-0008 clause 5), except a
 * missing git, which stops the scan.
 */
async function fetchFirst(
  repoPath: string,
  remote: string | null,
): Promise<Pick<RepoDetails, 'fetchError' | 'fetchSshKeyFailure'>> {
  if (remote === null) return {};
  const result = await fetchRemote(repoPath, remote);
  if (result.ok) return {};
  if (result.error?.kind === 'not_found') throw new GitNotFoundError();
  if (result.kind === 'SSH_KEY') return { fetchSshKeyFailure: { kind: 'SSH_KEY', stderrLines: result.stderrLines } };
  return { fetchError: result.message };
}

/**
 * Reads one repo's details again, with no fetch, for example after an update
 * (ADR-0009 clause 7). Only a scan's walk lists the top folder, so the caller
 * passes the project types that scan detected.
 */
export function readRepoDetails(repoPath: string, projectTypes: readonly ProjectType[]): Promise<RepoDetails> {
  return readDetails(repoPath, false, projectTypes);
}

/**
 * Reads one repo's details. With `fetch`, it first fetches, before
 * `git status` (ADR-0008 clause 2). The git calls run one after another, so
 * each pool slot holds at most one git process. `worktreeList` is the
 * `worktree list --porcelain` output the same scan's grouping step read for
 * this repo, or `null`; when it is a string, no second `worktree list` runs.
 */
async function readDetails(
  repoPath: string,
  fetch: boolean,
  projectTypes: readonly ProjectType[],
  worktreeList: string | null = null,
): Promise<RepoDetails> {
  // The fetch needs the remote's name, so read it first and reuse it below.
  let fetched: { url: string | null } | null = null;
  let fetchFailure: Pick<RepoDetails, 'fetchError' | 'fetchSshKeyFailure'> = {};
  if (fetch) {
    const remote = unwrap(await getRemote(repoPath));
    fetched = remote;
    fetchFailure = await fetchFirst(repoPath, remote.name);
  }
  const { lastCommit, ...facts } = await getRepoDetails(repoPath);
  const { url } = fetched ?? unwrap(await getRemote(repoPath));
  const { worktrees } = unwrap(await getWorktrees(repoPath, worktreeList));
  // Only a branch that could be fast-forwarded needs the filter check, so
  // most repos cost no extra git call. A failed check leaves it unknown rather
  // than failing the card: the update handler checks again and refuses then.
  const filters = canFastForward(facts, false)
    ? await findFilterNames(repoPath, (args) => runGit(repoPath, args))
    : undefined;
  const definesFilters = filters?.ok ? filters.names.length > 0 : undefined;

  return {
    ...fetchFailure,
    ...(definesFilters === undefined ? {} : { definesFilters }),
    ...facts,
    lastCommit,
    remoteUrl: url,
    webPageUrl: url === null ? null : toWebPageUrl(url),
    normalizedRemoteUrl: url === null ? null : normalizeRemoteUrl(url),
    worktrees: worktrees.map(({ path: p, branch, prunable, missing }) => ({ path: p, branch, prunable, missing })),
    projectTypes: [...projectTypes],
  };
}

/** The `worktreeSummary` error for a worktree whose folder went away after `worktree list`. */
export const WORKTREE_GONE_MESSAGE = 'The worktree folder is gone or is not a plain local folder.';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type CardContribution = PluginDescribe['contributions'][number];

/**
 * The `repo.card` views that launch and Refresh call, each with the
 * contributions that show it. A view marked `statusOnRefresh: false` is left
 * out (ADR-0047 clause 14).
 */
export function refreshCardViews(describe: PluginDescribe): Map<string, CardContribution[]> {
  const views = new Map<string, CardContribution[]>();
  for (const contribution of describe.contributions) {
    const { kind, view, statusOnRefresh } = contribution;
    if (kind !== 'repo.card' || view === undefined || statusOnRefresh === false) continue;
    views.set(view, [...(views.get(view) ?? []), contribution]);
  }
  return views;
}

// The runner returns its failures as results. This covers a bug that makes it
// reject, so the card still gets an error and the scan still ends.
const callFailed = (error: unknown): PluginRunResult<never> => ({
  ok: false,
  kind: 'SPAWN',
  message: `The plugin call failed: ${errorMessage(error)}`,
  stderr: '',
});

/** What `runCardViewsForPlugin` calls and where its results go. */
export interface CardViewCalls {
  runner: Pick<ScanPlugins['runner'], 'runPlugin'>;
  /** The plugin's approved protocol version, from its stored record (ADR-0055 clause 6). */
  protocolVersion: ProtocolVersion;
  send(message: PluginCardResult): void;
  /** Where the open decisions of a version 1 result go. Leave out to read no `openDecisions`. */
  openDecisions?: OpenDecisionTargets;
  /**
   * Asked after each call ends. When it returns false, the result is neither
   * sent nor read for open decisions. Leave out to keep every result.
   */
  keepResult?(): boolean;
}

/**
 * Calls each `repo.card` view of `describe` that `refreshCardViews` keeps, for
 * each repo one of the view's contributions applies to, through `pool`. Sends
 * each result, tagged with `scanId`, as its call ends, then gives it to
 * `applyOpenDecisions`. A call that rejects becomes a `SPAWN` error result.
 * Resolves once every call and decision step has ended. It rejects only if
 * `send` throws.
 */
export async function runCardViewsForPlugin(
  pluginPath: string,
  describe: PluginDescribe,
  repos: readonly CardRepo[],
  pool: Pool,
  scanId: number,
  calls: CardViewCalls,
): Promise<void> {
  const views = [...refreshCardViews(describe)];
  const recoverDecisions = async (repoRealpath: string, result: PluginRunResult<unknown>): Promise<void> => {
    if (calls.openDecisions === undefined) return;
    try {
      await applyOpenDecisions({ ...calls.openDecisions, pluginPath, protocolVersion: calls.protocolVersion, repoRealpath, result });
    } catch (error) {
      // An unreadable `jobs.json` only leaves the decision unrecovered.
      console.error('Could not recover open job decisions from a card result', error);
    }
  };
  await Promise.all(
    repos.flatMap(({ realpath: repoRealpath, topLevelNames }) =>
      views
        .filter(([, contributions]) => contributions.some((c) => contributionApplies(c, topLevelNames)))
        .map(async ([viewId]) => {
          const result = await pool
            .run(() => calls.runner.runPlugin({ pluginPath, verb: 'status', viewId, repoRealpath }))
            .catch(callFailed);
          if (calls.keepResult?.() === false) return;
          calls.send({ scanId, pluginPath, viewId, repoRealpath, result: result as PluginRunResult<PluginStatus> });
          await recoverDecisions(repoRealpath, result);
        }),
    ),
  );
}

// Counts can arrive after their scan ends, so each scan needs an id that
// outlives it to tell whether a newer scan has started.
let latestScanId = 0;

/**
 * Runs one scan and streams its events through `emit`. Resolves after
 * `scanFinished`, which waits for plugin card calls but not for host counts.
 * It never rejects for a filesystem, git or plugin failure.
 */
export async function runScan(
  request: ScanRequest,
  emit: (event: ScanEvent) => void,
  deps: ScanDeps = {},
): Promise<ScanResult> {
  const walk = deps.walk ?? walkRoots;
  const homeDir = deps.homeDir ?? os.homedir();
  const pool = deps.pool ?? createPool(deps.concurrency ?? DEFAULT_CONCURRENCY);
  const fetchOnRefresh = request.fetchOnRefresh === true;

  const scanId = ++latestScanId;

  emit({ type: 'scanStarted', roots: [...request.roots], scanId });

  // A missing git would fail every repo the same way, so the scan reports it
  // once and runs no more git jobs. The walk still lists every repo.
  let gitMissing = false;
  const reportGitMissing = (): void => {
    if (gitMissing) return;
    gitMissing = true;
    emit({ type: 'scanError', code: 'GIT_NOT_FOUND', message: new GitNotFoundError().message });
  };
  if ((deps.locateGit ?? locateGit)() === null) reportGitMissing();
  // A job still queued when git goes missing ends without running.
  const runJob = <T>(job: () => Promise<T>): Promise<T> =>
    pool.run(() => (gitMissing ? Promise.reject(new GitNotFoundError()) : job()));

  const entries = new Map<string, ScannedRepo>();
  // Each found repo's top-folder names, for `onCardRepos`.
  const topLevel = new Map<string, readonly string[]>();
  const grouped: string[] = [];
  const rootErrors: string[] = [];
  const dirErrors: string[] = [];
  // Paths git may print for a repo found in this scan, mapped to its id.
  const knownPaths = new Map<string, string>();
  // Each entry's job, resolving to true when it ends in `repoDetails`.
  const jobs = new Map<string, Promise<boolean>>();
  // Linked worktrees waiting on their main repo's job.
  const waitingOnMain = new Set<string>();
  let walkDone!: () => void;
  const walked = new Promise<void>((resolve) => {
    walkDone = resolve;
  });

  const reportFailure = (id: string, error: unknown): void => {
    if (error instanceof GitNotFoundError) reportGitMissing();
    else emit({ type: 'repoError', scanId, id, message: errorMessage(error) });
  };

  // Each worktree summary job, so `scanFinished` waits for them too.
  const summaries: Promise<void>[] = [];

  // One `git status` in the worktree's checked path, in the same pool as the
  // repo jobs (ADR-0020 clause 3).
  const summarize = async (repoId: string, index: number, worktree: WorktreeInfo): Promise<void> => {
    try {
      const summary = await runJob(async () => {
        const cwd = await checkWorktreePath(worktree.path);
        if (cwd === null) throw new Error(WORKTREE_GONE_MESSAGE);
        return getStatusFacts(cwd);
      });
      emit({ type: 'worktreeSummary', repoId, index, summary });
    } catch (error) {
      if (error instanceof GitNotFoundError) reportGitMissing();
      else emit({ type: 'worktreeSummary', repoId, index, error: errorMessage(error) });
    }
  };

  // Runs outside the pool, and nothing awaits it, so a slow host holds up
  // neither the git jobs nor the end of the scan (ADR-0043 clause 7).
  const requestCounts = async (realpath: string, details: RepoDetails): Promise<void> => {
    if (deps.hostCounts === undefined) return;
    const { getHostCounts, send } = deps.hostCounts;
    let result: HostCountsResult;
    try {
      result = await getHostCounts(details.remoteUrl);
    } catch {
      result = { kind: 'UNAVAILABLE' };
    }
    if (result.kind === 'OFF' || scanId !== latestScanId) return;
    send({ scanId, realpath, remoteUrl: details.normalizedRemoteUrl, result });
  };

  // Plugin calls share the git pool, so git and plugin processes together stay
  // under its limit (ADR-0003 clause 6, ADR-0047 clause 14). With no enabled
  // plugin, nothing below touches the runner or the shell environment
  // (ADR-0047 clauses 12 and 16).
  const { plugins } = deps;
  const enabledPlugins = plugins?.listPlugins().filter((plugin) => plugin.enabled) ?? [];
  const cardJobs: Promise<void>[] = [];
  let pluginDescribes: Promise<{ record: PluginRecord; describe: PluginDescribe | null }[]> | undefined;

  const loadDescribes = async (scanPlugins: ScanPlugins) => {
    // Plugins need the login shell's PATH. Every call shares one shell run. If
    // it fails, the runner falls back to `process.env`.
    await scanPlugins.ensureShellEnv().catch(() => undefined);
    return Promise.all(
      enabledPlugins.map(async (record) => {
        const pluginPath = record.path;
        const latest = scanPlugins.runner.latestDescribe(pluginPath);
        if (latest !== null) return { record, describe: latest };
        const result = await pool
          .run(() => scanPlugins.runner.runPlugin({ pluginPath, verb: 'describe' }))
          .catch(callFailed);
        // A failed describe leaves the plugin with no views for this scan.
        return { record, describe: result.ok ? (result.value as PluginDescribe) : null };
      }),
    );
  };

  const queueCardViews = (repoRealpath: string, topLevelNames: readonly string[]): void => {
    if (plugins === undefined || enabledPlugins.length === 0) return;
    // Loaded by the first repo, so a scan that finds none spawns nothing.
    pluginDescribes ??= loadDescribes(plugins);
    const repo = [{ realpath: repoRealpath, topLevelNames }];
    cardJobs.push(
      pluginDescribes.then(async (list) => {
        await Promise.all(
          list.map(({ record, describe }) =>
            describe === null
              ? undefined
              : runCardViewsForPlugin(record.path, describe, repo, pool, scanId, {
                  runner: plugins.runner,
                  // The record this scan started with, so the version is the
                  // approved one (ADR-0055 clause 6).
                  protocolVersion: pluginProtocolVersion(record),
                  send: plugins.send,
                  ...(plugins.openDecisions === undefined ? {} : { openDecisions: plugins.openDecisions }),
                }),
          ),
        );
      }),
    );
  };

  // A linked worktree shares its main repo's remote-tracking refs, so it is
  // never fetched on its own.
  const fillDetails = async (
    id: string,
    repoPath: string,
    projectTypes: readonly ProjectType[],
    fetch = true,
    worktreeList: string | null = null,
  ): Promise<boolean> => {
    try {
      const details = await runJob(() => readDetails(repoPath, fetch && fetchOnRefresh, projectTypes, worktreeList));
      const entry = entries.get(id);
      if (entry) entry.remoteUrl = details.remoteUrl;
      emit({ type: 'repoDetails', scanId, id, details });
      void requestCounts(id, details);
      // Queued only now, after the repo's own job, because its worktree list
      // comes from that job. A prunable or missing worktree runs no git.
      details.worktrees.forEach((worktree, index) => {
        if (worktreeState(worktree) !== 'ok') return;
        // A linked worktree that stays an entry lists its own folder. That
        // row's fields come from the `status` this job just ran there, so no
        // second `status` runs (ADR-0053 clause 4).
        if (worktree.path === id) {
          const { head, changes, upstream } = details;
          emit({ type: 'worktreeSummary', repoId: id, index, summary: { head, changes, upstream } });
        } else {
          summaries.push(summarize(id, index, worktree));
        }
      });
      return true;
    } catch (error) {
      reportFailure(id, error);
      return false;
    }
  };

  // Settle once each possible worktree is grouped or known to stay an entry.
  // `discoveryFinished` waits on them.
  const groupings: Promise<unknown>[] = [];

  const groupOrFill = (
    id: string,
    repoPath: string,
    projectTypes: readonly ProjectType[],
    topLevelNames: readonly string[],
  ): Promise<boolean> => {
    const grouping = decideGrouping(id, repoPath);
    groupings.push(grouping);
    return grouping.then(({ outcome, worktreeList }) => {
      const job =
        outcome === 'grouped' || outcome === 'failed'
          ? Promise.resolve(false)
          : fillDetails(id, repoPath, projectTypes, outcome === 'repo', worktreeList);
      // A grouped worktree has no card of its own, so no card view either. A
      // repo whose git failed keeps its card, so its views are still called.
      if (outcome !== 'grouped') queueCardViews(id, topLevelNames);
      return job;
    });
  };

  // A `.git` file marks a submodule or a linked worktree. Only git can tell
  // which, since ADR-0001 clause 6 keeps the app out of the `.git` file.
  // `repo` is not a linked worktree; `worktree` is one that stays an entry.
  // `worktreeList` is the `worktree list` output read here, if any. It lives
  // only in this scan's closures, so the next scan reads it again (ADR-0053
  // clause 7).
  const decideGrouping = async (
    id: string,
    repoPath: string,
  ): Promise<{ outcome: 'grouped' | 'failed' | 'repo' | 'worktree'; worktreeList?: string | null }> => {
    let mainRepoPath: string | null;
    let worktreeList: string | null;
    try {
      ({ mainRepoPath, worktreeList } = unwrap(await runJob(() => findLinkedWorktree(repoPath))));
    } catch (error) {
      reportFailure(id, error);
      return { outcome: 'failed' };
    }
    if (mainRepoPath !== null) {
      // The main repo may sit later in the walk, so wait for the walk to end
      // before deciding. This holds no pool slot.
      await walked;
      const mainId = knownPaths.get(mainRepoPath);
      // A main repo that is itself waiting would deadlock with this one. git
      // never reports such a loop, but a hostile repo's files might.
      const mainJob = mainId === undefined || waitingOnMain.has(mainId) ? undefined : jobs.get(mainId);
      if (mainId !== undefined && mainId !== id && mainJob !== undefined) {
        waitingOnMain.add(id);
        // Group only under a main repo that shows its worktree list. If its
        // details failed, the worktree stays an entry of its own.
        if (await mainJob) {
          entries.delete(id);
          grouped.push(id);
          emit({ type: 'repoGrouped', id, mainId });
          return { outcome: 'grouped' };
        }
      }
      // Otherwise the main repo is outside every root, or has no details.
    }
    return mainRepoPath === null ? { outcome: 'repo' } : { outcome: 'worktree', worktreeList };
  };

  const onRepo = (repo: FoundRepo): void => {
    const id = repo.realpath;
    entries.set(id, { id, name: repo.name, path: repo.path, realpath: repo.realpath, remoteUrl: undefined });
    knownPaths.set(repo.realpath, id);
    knownPaths.set(repo.path, id);
    emit({
      type: 'repoFound',
      id,
      name: repo.name,
      path: repo.path,
      realpath: repo.realpath,
      displayPath: toDisplayPath(repo.path, homeDir),
      maybeWorktree: repo.gitKind === 'file',
    });
    // Queue only after `repoFound`, so no git command runs before the UI
    // knows the repo (ADR-0003 clause 5).
    const { types: projectTypes, topLevelNames } = detectProjectTypes(repo.entryNames);
    topLevel.set(id, topLevelNames);
    if (repo.gitKind === 'file') {
      jobs.set(id, groupOrFill(id, repo.path, projectTypes, topLevelNames));
    } else {
      jobs.set(id, fillDetails(id, repo.path, projectTypes));
      queueCardViews(id, topLevelNames);
    }
  };

  try {
    await walk(request.roots, request, onRepo, (error) => {
      if (error.kind === 'rootError') {
        rootErrors.push(error.root);
        emit({ type: 'rootError', path: error.root, code: error.code, message: error.message });
      } else {
        dirErrors.push(error.path);
        emit({ type: 'dirError', path: error.path, code: error.code, message: error.message });
      }
    });
  } finally {
    walkDone();
    await Promise.all(groupings);
    emit({ type: 'discoveryFinished' });
    await Promise.all(jobs.values());
    // Every repo job has ended, so every summary job and card view job is in
    // these lists.
    await Promise.all(summaries);
    // Waited for, so the next scan can't start while this scan's plugin
    // processes still run (ADR-0003 clause 7).
    await Promise.all(cardJobs);
    // Even if the walk throws, so the renderer never waits on a scan forever.
    emit({ type: 'scanFinished' });
  }
  const repos = [...entries.values()];
  deps.onCardRepos?.({
    scanId,
    repos: repos.map(({ realpath }) => ({ realpath, topLevelNames: topLevel.get(realpath) ?? [] })),
  });
  return { roots: [...request.roots], repos, grouped, rootErrors, dirErrors };
}
