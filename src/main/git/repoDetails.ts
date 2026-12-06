// The one place that reads the branch, file counts, upstream and last commit a
// card shows. A repo card and an expanded worktree row both get them from
// `getRepoDetails` (ADR-0020 clause 1), so the two can never disagree.

import type { FastForwardFacts } from '../../shared/canFastForward';
import type { WorktreeDetails } from '../../shared/types';
import { getHeadCommit } from './commitInfo';
import { getStatus } from './getStatus';
import type { RepoStatus } from './parseStatus';
import { GitNotFoundError, type GitError } from './runGit';

/** A reader's git call failed. The message leaves out stderr. */
export class ReaderError extends Error {
  constructor(error: GitError) {
    // Leave out stderr: it can quote config values from the scanned repo.
    super(`git ${error.args[0] ?? ''} failed: ${error.message}`);
    this.name = 'ReaderError';
  }
}

/** The caller aborted the read, and any running git was stopped. */
export class GitCancelledError extends Error {
  constructor() {
    super('git was cancelled');
    this.name = 'GitCancelledError';
  }
}

/** Returns a successful result, or throws the matching error. */
export function unwrapGit<T extends { ok: true }>(result: T | { ok: false; error: GitError }): T {
  if (result.ok) return result;
  if (result.error.kind === 'not_found') throw new GitNotFoundError();
  if (result.error.kind === 'aborted') throw new GitCancelledError();
  throw new ReaderError(result.error);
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

/**
 * True when `status` printed `# branch.oid (initial)`. `status --branch`
 * always prints a `branch.oid` line, so a `null` short hash means that line
 * read `(initial)`.
 */
function isInitial(status: RepoStatus): boolean {
  return status.shortHash === null;
}

/**
 * Reads the branch, file counts and upstream with one `status --porcelain=v2
 * --branch` in `cwd`. A collapsed worktree row shows only these (ADR-0020
 * clause 3).
 */
export async function getStatusFacts(cwd: string, signal?: AbortSignal): Promise<FastForwardFacts> {
  return statusFacts(unwrapGit(await getStatus(cwd, signal)).status);
}

/**
 * Reads the branch, file counts, upstream and last commit with `cwd` as git's
 * working folder: a scanned repo, or a worktree path that main has checked.
 * Branch, upstream and ahead/behind come only from `status` (ADR-0053
 * clause 1). Aborting `signal` stops the running git and rejects with
 * `GitCancelledError`. Rejects with `GitNotFoundError` or `ReaderError` when
 * git is missing or fails.
 */
export async function getRepoDetails(cwd: string, signal?: AbortSignal): Promise<WorktreeDetails> {
  const { status } = unwrapGit(await getStatus(cwd, signal));
  const facts = statusFacts(status);
  // `# branch.oid (initial)`: HEAD names a branch with no commit yet, so
  // `log -1` has nothing to show and would only fail.
  if (isInitial(status)) return { ...facts, lastCommit: null };
  const { commit } = unwrapGit(await getHeadCommit(cwd, signal));
  return {
    ...facts,
    lastCommit:
      'noCommits' in commit ? null : { subject: commit.subject, author: commit.authorName, date: commit.isoDate },
  };
}
