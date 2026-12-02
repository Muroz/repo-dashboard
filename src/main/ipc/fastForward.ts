// Wires `repo:fastForward`, the only path that runs `git merge` (ADR-0009).
// It trusts nothing the renderer saw: it takes the repo from the scan's own
// list, reads the setting, and reads the work tree, status and the repo's
// config again just before it merges, since the card's details can be minutes
// old.

import { realpath as fsRealpath } from 'node:fs/promises';
import path from 'node:path';
import { canFastForward } from '../../shared/canFastForward';
import {
  IPC_CHANNELS,
  type FastForwardResult,
  type ProjectType,
  type RepoDetails,
  type Settings,
} from '../../shared/types';
import { FAST_FORWARD_ARGS } from '../git/allowlist';
import { parsePorcelainV2 } from '../git/parseStatus';
import { statusFacts } from '../git/repoDetails';
import { findUpdateBlockers, runGit as defaultRunGit, type GitError, type GitResult } from '../git/runGit';
import { readRepoDetails } from '../scan/orchestrator';
import type { ScannedRepos } from '../scannedRepos';

export interface FastForwardIpcMain {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown;
}

export interface FastForwardDeps {
  scannedRepos: Pick<ScannedRepos, 'get' | 'isListedWorktree'>;
  getSettings(): Pick<Settings, 'allowFastForward'>;
  /** Runs one allowlisted git command. Tests pass a fake. */
  runGit?: (repoPath: string, args: readonly string[]) => Promise<GitResult>;
  /**
   * Reads the repo's details after the merge, keeping the project types the
   * scan detected. Tests pass a fake.
   */
  readDetails?: (repoPath: string, projectTypes: readonly ProjectType[]) => Promise<RepoDetails>;
}

export const FAST_FORWARD_MESSAGES = {
  UNKNOWN_REPO: 'This repo is not in the current scan. Refresh and try again.',
  WORKTREE: 'Worktrees are never updated. Update the branch from its repo card instead.',
  DISABLED: 'Updating is off. Turn it on in Settings.',
  NOT_ELIGIBLE: 'The branch can no longer be fast-forwarded. Refresh to see why.',
  FILTERS:
    "Not updated: this repo's own config defines a filter driver, and the app would check files out in a form the repo doesn't expect.",
  GONE: "The repo's folder is no longer there. Refresh and try again.",
  /** The handler adds the folder git reported. */
  WORK_TREE: "Not updated: this repo's config puts its work tree in a folder other than the repo's own, at",
  /** The handler adds the first key found. */
  CONFIG_KEY:
    "Not updated: a filter from your own git config, such as git-lfs, would read this key from the repo's config:",
} as const;

/** Asks git which folder the merge would check files out into. */
export const SHOW_TOPLEVEL = ['rev-parse', '--show-toplevel'] as const;

async function realpathOrNull(target: string): Promise<string | null> {
  if (!path.isAbsolute(target)) return null;
  try {
    return await fsRealpath(target);
  } catch {
    return null;
  }
}

function gitMessage(error: GitError): string {
  return error.stderr.trim() || error.message;
}

const failed = (error: GitError): FastForwardResult => ({ ok: false, code: 'FAILED', message: gitMessage(error) });

/** Checks the request and the repo, then fast-forwards it. Runs no merge for a refused request. */
export async function handleFastForward(deps: FastForwardDeps, request: unknown): Promise<FastForwardResult> {
  const fields = (typeof request === 'object' && request !== null ? request : {}) as Record<string, unknown>;
  const { realpath } = fields;
  // ADR-0020 clause 7: a worktree row has no Update button, so a request that
  // names one, by ref or by a listed path, is refused before any git runs.
  if ('repoId' in fields || 'index' in fields || (typeof realpath === 'string' && deps.scannedRepos.isListedWorktree(realpath))) {
    return { ok: false, code: 'WORKTREE', message: FAST_FORWARD_MESSAGES.WORKTREE };
  }
  const scanned = typeof realpath === 'string' ? deps.scannedRepos.get(realpath) : undefined;
  if (typeof realpath !== 'string' || scanned === undefined) {
    return { ok: false, code: 'UNKNOWN_REPO', message: FAST_FORWARD_MESSAGES.UNKNOWN_REPO };
  }
  if (deps.getSettings().allowFastForward !== true) {
    return { ok: false, code: 'DISABLED', message: FAST_FORWARD_MESSAGES.DISABLED };
  }
  const repoReal = await realpathOrNull(realpath);
  if (repoReal === null) return { ok: false, code: 'FAILED', message: FAST_FORWARD_MESSAGES.GONE };
  const run = deps.runGit ?? defaultRunGit;
  const git = (args: readonly string[]) => run(realpath, args);

  // git writes the checkout into the work tree the repo's `core.worktree`
  // names, which can be any folder. Only the repo's own folder is allowed: a
  // subfolder, a parent or any other folder is refused (ADR-0032). The path
  // comes from the hostile repo, so it is compared only after realpath, never
  // by prefix, and leaves main only as text. Only the line break is stripped:
  // trimming spaces could turn a folder named "repo " into the repo itself.
  const top = await git(SHOW_TOPLEVEL);
  if (!top.ok) return failed(top.error);
  const workTree = top.stdout.replace(/\r?\n$/, '');
  if ((await realpathOrNull(workTree)) !== repoReal) {
    return {
      ok: false,
      code: 'WORK_TREE',
      message: `${FAST_FORWARD_MESSAGES.WORK_TREE} ${workTree}`,
      folder: workTree,
    };
  }

  const status = await git(['status', '--porcelain=v2', '--branch']);
  if (!status.ok) return failed(status.error);
  const facts = statusFacts(parsePorcelainV2(status.stdout));
  if (!canFastForward(facts, false)) {
    return { ok: false, code: 'NOT_ELIGIBLE', message: FAST_FORWARD_MESSAGES.NOT_ELIGIBLE };
  }
  const blockers = await findUpdateBlockers(realpath, git);
  if (!blockers.ok) return failed(blockers.error);
  if (!canFastForward(facts, blockers.filterNames.length > 0)) {
    return { ok: false, code: 'FILTERS', message: FAST_FORWARD_MESSAGES.FILTERS };
  }
  const [key] = blockers.updateKeys;
  if (key !== undefined) {
    return { ok: false, code: 'CONFIG_KEY', message: `${FAST_FORWARD_MESSAGES.CONFIG_KEY} ${key}` };
  }

  const merge = await git(FAST_FORWARD_ARGS);
  // git leaves the repo as it was when it refuses, for example over an
  // untracked file the update would overwrite (ADR-0009 clause 7).
  if (!merge.ok) return failed(merge.error);

  try {
    const details = await (deps.readDetails ?? readRepoDetails)(realpath, scanned.projectTypes ?? []);
    return { ok: true, details };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, code: 'FAILED', message: `Updated, but could not read the repo again: ${reason}` };
  }
}

export function registerFastForwardIpc(deps: FastForwardDeps & { ipcMain: FastForwardIpcMain }): void {
  deps.ipcMain.handle(IPC_CHANNELS.repoFastForward, (_event, request) => handleFastForward(deps, request));
}
