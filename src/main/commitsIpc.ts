// Wires `git:commitsBetween` to `getCommitsBetween`. Like the open actions
// (`openIpc.ts`), it accepts only a repo or worktree path the scan reported,
// so the renderer cannot make main run git in any other folder.

import path from 'node:path';
import { COMMIT_SIDES, IPC_CHANNELS, type CommitSide, type CommitsBetweenResult } from '../shared/types';
import { getCommitsBetween as defaultGetCommitsBetween, type CommitsBetweenResult as GitCommitsResult } from './git/commitsBetween';
import type { KnownPaths } from './knownPaths';
import type { OpenIpcMain } from './openIpc';

export interface CommitsIpcDeps {
  ipcMain: OpenIpcMain;
  knownPaths: Pick<KnownPaths, 'isKnownPath'>;
  getCommitsBetween?: (repoPath: string, side: CommitSide) => Promise<GitCommitsResult>;
}

function isSide(value: unknown): value is CommitSide {
  return (COMMIT_SIDES as readonly unknown[]).includes(value);
}

/** Checks the request, then lists the commits. Runs no git for a rejected request. */
export async function handleCommitsBetween(
  deps: Omit<CommitsIpcDeps, 'ipcMain'>,
  request: unknown,
): Promise<CommitsBetweenResult> {
  const { path: repoPath, side } = (typeof request === 'object' && request !== null ? request : {}) as Record<
    string,
    unknown
  >;
  if (!deps.knownPaths.isKnownPath(repoPath)) return { ok: false, code: 'UNKNOWN_PATH' };
  if (!isSide(side)) return { ok: false, code: 'FAILED', message: 'Unknown commit list side.' };
  const getCommitsBetween = deps.getCommitsBetween ?? defaultGetCommitsBetween;
  const result = await getCommitsBetween(path.resolve(repoPath), side);
  if (result.ok) return result;
  // git's stderr says why, for example "no upstream configured".
  const message = result.error.stderr.trim() || result.error.message;
  return { ok: false, code: 'FAILED', message };
}

export function registerCommitsIpc(deps: CommitsIpcDeps): void {
  deps.ipcMain.handle(IPC_CHANNELS.gitCommitsBetween, (_event, request) => handleCommitsBetween(deps, request));
}
