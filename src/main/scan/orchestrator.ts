// Joins the walker and the git readers into one scan (ADR-0003 clauses 5 and
// 6). It decides order and concurrency only: every git detail comes from the
// readers in `src/main/git`, which run git through `runGit` (ADR-0001,
// ADR-0006). It caches nothing across scans, so each scan re-runs every reader
// (ADR-0005 clauses 1 and 7), and its result holds only the repos this scan
// found. With Fetch on refresh on, it fetches each repo first (ADR-0008).

import os from 'node:os';
import path from 'node:path';
import { canFastForward, type FastForwardFacts } from '../../shared/canFastForward';
import type { ProjectType, RepoDetails, ScanEvent, WorktreeDetails } from '../../shared/types';
import { getHeadCommit } from '../git/commitInfo';
import { fetchRemote } from '../git/fetch';
import { getStatus } from '../git/getStatus';
import type { RepoStatus } from '../git/parseStatus';
import { getRemote } from '../git/remote';
import {
  GitNotFoundError,
  createCredentialHelperReader,
  findFilterNames,
  locateGit,
  runGit,
  type CredentialHelperReader,
  type GitError,
} from '../git/runGit';
import { getWorktrees, isLinkedWorktree } from '../git/worktrees';
import { detectProjectTypes, type ProjectType as DetectedType } from '../project/detectProjectTypes';
import { createPool, DEFAULT_CONCURRENCY } from './pool';
import { walkRoots, type FoundRepo, type WalkOptions } from './walker';

export interface ScanRequest extends WalkOptions {
  roots: readonly string[];
  /** The Fetch on refresh setting (ADR-0008). Leave out for no fetch. */
  fetchOnRefresh?: boolean;
}

export interface ScanDeps {
  walk?: typeof walkRoots;
  concurrency?: number;
  homeDir?: string;
  /** Finds the git binary before any job is queued. */
  locateGit?: () => string | null;
}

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

const PROJECT_TYPES: Record<DetectedType, ProjectType> = {
  Node: 'node',
  Rust: 'rust',
  Python: 'python',
  Go: 'go',
};

export function toDisplayPath(p: string, homeDir: string): string {
  if (p === homeDir) return '~';
  const prefix = homeDir.endsWith(path.sep) ? homeDir : homeDir + path.sep;
  return p.startsWith(prefix) ? `~${path.sep}${p.slice(prefix.length)}` : p;
}

class ReaderError extends Error {
  constructor(error: GitError) {
    // Leave out stderr: it can quote config values from the scanned repo.
    super(`git ${error.args[0] ?? ''} failed: ${error.message}`);
  }
}

function unwrap<T extends { ok: true }>(result: T | { ok: false; error: GitError }): T {
  if (result.ok) return result;
  throw result.error.kind === 'not_found' ? new GitNotFoundError() : new ReaderError(result.error);
}

/**
 * Fetches the remote the card shows, when the repo has one. Resolves to the
 * error to show on the card, or `undefined`. A failed fetch never stops the
 * details read (ADR-0008 clause 5), except a missing git, which stops the scan.
 */
async function fetchFirst(
  repoPath: string,
  remote: string | null,
  helpers: CredentialHelperReader,
): Promise<string | undefined> {
  if (remote === null) return undefined;
  const result = await fetchRemote(repoPath, remote, helpers);
  if (result.ok) return undefined;
  if (result.error?.kind === 'not_found') throw new GitNotFoundError();
  return result.message;
}

/** The card's branch, file counts and upstream, from `git status`. */
export function statusFacts(status: RepoStatus): FastForwardFacts {
  return {
    head: status.detached
      ? { kind: 'detached', shortHash: status.shortHash ?? '' }
      : { kind: 'branch', name: status.branch ?? '' },
    changes: { staged: status.staged, modified: status.modified, untracked: status.untracked },
    upstream:
      status.upstream !== null && status.ahead !== null && status.behind !== null
        ? { name: status.upstream, ahead: status.ahead, behind: status.behind }
        : null,
  };
}

/** Reads one repo's details again, with no fetch, for example after an update (ADR-0009 clause 7). */
export function readRepoDetails(repoPath: string): Promise<RepoDetails> {
  return readDetails(repoPath, null);
}

/**
 * Reads the status and last commit part of a card. An expanded worktree row
 * calls it with the worktree as git's working folder, so the scan itself runs
 * no git call per worktree.
 */
export async function readWorktreeDetails(repoPath: string): Promise<WorktreeDetails> {
  const { status } = unwrap(await getStatus(repoPath));
  const { commit } = unwrap(await getHeadCommit(repoPath));
  return {
    ...statusFacts(status),
    lastCommit:
      'noCommits' in commit
        ? null
        : { subject: commit.subject, author: commit.authorName, date: commit.isoDate },
  };
}

/**
 * Reads one repo's details. With `fetchHelpers`, it first fetches, before
 * `git status` (ADR-0008 clause 2). The git calls run one after another, so
 * each pool slot holds at most one git process.
 */
async function readDetails(repoPath: string, fetchHelpers: CredentialHelperReader | null): Promise<RepoDetails> {
  // The fetch needs the remote's name, so read it first and reuse it below.
  let fetched: { url: string | null } | null = null;
  let fetchError: string | undefined;
  if (fetchHelpers !== null) {
    const remote = unwrap(await getRemote(repoPath));
    fetched = remote;
    fetchError = await fetchFirst(repoPath, remote.name, fetchHelpers);
  }
  const { lastCommit, ...facts } = await readWorktreeDetails(repoPath);
  const { url } = fetched ?? unwrap(await getRemote(repoPath));
  const { worktrees } = unwrap(await getWorktrees(repoPath));
  const types = await detectProjectTypes(repoPath);
  // Only a branch that could be fast-forwarded needs the filter check, so
  // most repos cost no extra git call. A failed check leaves it unknown rather
  // than failing the card: the update handler checks again and refuses then.
  const filters = canFastForward(facts, false)
    ? await findFilterNames(repoPath, (args) => runGit(repoPath, args))
    : undefined;
  const definesFilters = filters?.ok ? filters.names.length > 0 : undefined;

  return {
    ...(fetchError === undefined ? {} : { fetchError }),
    ...(definesFilters === undefined ? {} : { definesFilters }),
    ...facts,
    lastCommit,
    remoteUrl: url,
    worktrees: worktrees.map(({ path: p, branch, prunable, missing }) => ({ path: p, branch, prunable, missing })),
    projectTypes: types.map((type) => PROJECT_TYPES[type]),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs one scan and streams its events through `emit`. Resolves after
 * `scanFinished`; it never rejects for a filesystem or git failure.
 */
export async function runScan(
  request: ScanRequest,
  emit: (event: ScanEvent) => void,
  deps: ScanDeps = {},
): Promise<ScanResult> {
  const walk = deps.walk ?? walkRoots;
  const homeDir = deps.homeDir ?? os.homedir();
  const pool = createPool(deps.concurrency ?? DEFAULT_CONCURRENCY);
  // One reader per scan, so the user's credential helpers are read once per
  // scan, and only if a fetch runs.
  const fetchHelpers = request.fetchOnRefresh === true ? createCredentialHelperReader() : null;

  emit({ type: 'scanStarted', roots: [...request.roots] });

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
    else emit({ type: 'repoError', id, message: errorMessage(error) });
  };

  // A linked worktree shares its main repo's remote-tracking refs, so it is
  // never fetched on its own.
  const fillDetails = async (id: string, repoPath: string, fetch = true): Promise<boolean> => {
    try {
      const details = await runJob(() => readDetails(repoPath, fetch ? fetchHelpers : null));
      const entry = entries.get(id);
      if (entry) entry.remoteUrl = details.remoteUrl;
      emit({ type: 'repoDetails', id, details });
      return true;
    } catch (error) {
      reportFailure(id, error);
      return false;
    }
  };

  // Settle once each possible worktree is grouped or known to stay an entry.
  // `discoveryFinished` waits on them.
  const groupings: Promise<unknown>[] = [];

  const groupOrFill = (id: string, repoPath: string): Promise<boolean> => {
    const grouping = decideGrouping(id, repoPath);
    groupings.push(grouping);
    return grouping.then((outcome) =>
      outcome === 'grouped' || outcome === 'failed' ? false : fillDetails(id, repoPath, outcome === 'repo'),
    );
  };

  // A `.git` file marks a submodule or a linked worktree. Only git can tell
  // which, since ADR-0001 clause 6 keeps the app out of the `.git` file.
  // `repo` is not a linked worktree; `worktree` is one that stays an entry.
  const decideGrouping = async (
    id: string,
    repoPath: string,
  ): Promise<'grouped' | 'failed' | 'repo' | 'worktree'> => {
    let mainRepoPath: string | null;
    try {
      mainRepoPath = unwrap(await runJob(() => isLinkedWorktree(repoPath))).mainRepoPath;
    } catch (error) {
      reportFailure(id, error);
      return 'failed';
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
          return 'grouped';
        }
      }
      // Otherwise the main repo is outside every root, or has no details.
    }
    return mainRepoPath === null ? 'repo' : 'worktree';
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
    jobs.set(id, repo.gitKind === 'file' ? groupOrFill(id, repo.path) : fillDetails(id, repo.path));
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
    // Even if the walk throws, so the renderer never waits on a scan forever.
    emit({ type: 'scanFinished' });
  }
  return { roots: [...request.roots], repos: [...entries.values()], grouped, rootErrors, dirErrors };
}
