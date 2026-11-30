// Wires `worktree:details`, which reads one worktree's status and last commit
// when the user expands its row. It runs git only in a worktree that the last
// scan's `git worktree list` gave for that repo, and never in one marked
// prunable or missing, so the renderer cannot point git at any other folder.

import path from 'node:path';
import { IPC_CHANNELS, type WorktreeDetails, type WorktreeDetailsResult } from '../../shared/types';
import { isMissing as defaultIsMissing } from '../git/worktrees';
import { readWorktreeDetails } from '../scan/orchestrator';
import type { ScannedRepos } from '../scannedRepos';

export interface WorktreeDetailsIpcMain {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown;
}

export interface WorktreeDetailsDeps {
  scannedRepos: Pick<ScannedRepos, 'get'>;
  /** Reads the details with the worktree as git's working folder. Tests pass a fake. */
  readDetails?: (worktreePath: string) => Promise<WorktreeDetails>;
  /** Checks the folder again before git runs. Tests pass a fake. */
  isMissing?: (worktreePath: string) => Promise<boolean>;
}

export const WORKTREE_DETAILS_MESSAGES = {
  UNKNOWN_WORKTREE: 'This worktree is not in the current scan. Refresh and try again.',
  UNAVAILABLE: 'This worktree is prunable or missing, so the app does not read it.',
} as const;

/** Checks the request against the scan's worktree list, then reads the details. */
export async function handleWorktreeDetails(
  deps: WorktreeDetailsDeps,
  request: unknown,
): Promise<WorktreeDetailsResult> {
  const { repoPath, worktreePath } = (typeof request === 'object' && request !== null ? request : {}) as Record<
    string,
    unknown
  >;
  const unknown = {
    ok: false,
    code: 'UNKNOWN_WORKTREE',
    message: WORKTREE_DETAILS_MESSAGES.UNKNOWN_WORKTREE,
  } as const;
  // A relative path would resolve against main's own working folder.
  if (typeof repoPath !== 'string' || typeof worktreePath !== 'string' || !path.isAbsolute(worktreePath)) {
    return unknown;
  }
  const target = path.resolve(worktreePath);
  const worktree = deps.scannedRepos.get(repoPath)?.worktrees?.find((listed) => path.resolve(listed.path) === target);
  if (worktree === undefined) return unknown;

  const unavailable = { ok: false, code: 'UNAVAILABLE', message: WORKTREE_DETAILS_MESSAGES.UNAVAILABLE } as const;
  if (worktree.prunable || worktree.missing) return unavailable;
  // The scan's check can be minutes old, and the repo writes the paths git
  // prints (ADR-0006 clause 1), so look again for a symlink or a gone folder.
  if (await (deps.isMissing ?? defaultIsMissing)(target)) return unavailable;

  try {
    return { ok: true, details: await (deps.readDetails ?? readWorktreeDetails)(target) };
  } catch (error) {
    return { ok: false, code: 'FAILED', message: error instanceof Error ? error.message : String(error) };
  }
}

export function registerWorktreeDetailsIpc(deps: WorktreeDetailsDeps & { ipcMain: WorktreeDetailsIpcMain }): void {
  deps.ipcMain.handle(IPC_CHANNELS.worktreeDetails, (_event, request) => handleWorktreeDetails(deps, request));
}
