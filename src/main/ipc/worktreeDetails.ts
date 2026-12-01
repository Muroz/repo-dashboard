// Wires `worktree:details` and `worktree:cancelDetails`. The renderer names a
// worktree by repo id and index, never by path. Main reads the details with
// the same `getRepoDetails` a repo card uses (ADR-0020 clause 1), in the
// checked path that `resolveWorktree` gives, and never in a prunable or
// missing worktree (ADR-0020 clause 5).

import { IPC_CHANNELS, type WorktreeDetailsResult, type WorktreeRef } from '../../shared/types';
import { getRepoDetails } from '../git/repoDetails';
import { parseWorktreeRef, resolveWorktree, type ResolveWorktreeDeps } from '../resolveWorktree';

export interface WorktreeDetailsIpcMain {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown;
}

export type WorktreeDetailsDeps = ResolveWorktreeDeps;

export const WORKTREE_DETAILS_MESSAGES = {
  UNKNOWN_WORKTREE: 'This worktree is not in the current scan. Refresh and try again.',
  prunable: 'git marks this worktree prunable, so the app does not read it.',
  missing: 'This worktree folder is gone or is not a plain local folder, so the app does not read it.',
} as const;

export interface WorktreeDetailsHandlers {
  getDetails(request: unknown): Promise<WorktreeDetailsResult>;
  /** Aborts the running read for that worktree, if any. */
  cancel(request: unknown): void;
}

const keyOf = (ref: WorktreeRef): string => JSON.stringify([ref.repoId, ref.index]);

export function createWorktreeDetailsHandlers(deps: WorktreeDetailsDeps): WorktreeDetailsHandlers {
  // One read per worktree at a time. A newer request for the same worktree
  // aborts the older one, which then resolves as cancelled.
  const running = new Map<string, AbortController>();

  return {
    async getDetails(request) {
      const ref = parseWorktreeRef(request);
      if (ref === null) {
        return { ok: false, code: 'UNKNOWN_WORKTREE', message: WORKTREE_DETAILS_MESSAGES.UNKNOWN_WORKTREE };
      }
      const key = keyOf(ref);
      running.get(key)?.abort();
      // Registered before the path check, so a cancel that arrives during it
      // still counts.
      const controller = new AbortController();
      running.set(key, controller);
      try {
        const lookup = await resolveWorktree(deps, ref);
        if (controller.signal.aborted) return { cancelled: true };
        if ('error' in lookup) {
          return { ok: false, code: 'UNKNOWN_WORKTREE', message: WORKTREE_DETAILS_MESSAGES.UNKNOWN_WORKTREE };
        }
        if ('state' in lookup) {
          return { ok: false, code: 'UNAVAILABLE', state: lookup.state, message: WORKTREE_DETAILS_MESSAGES[lookup.state] };
        }
        const details = await getRepoDetails(lookup.path, controller.signal);
        return controller.signal.aborted ? { cancelled: true } : { ok: true, details };
      } catch (error) {
        if (controller.signal.aborted) return { cancelled: true };
        return { ok: false, code: 'FAILED', message: error instanceof Error ? error.message : String(error) };
      } finally {
        if (running.get(key) === controller) running.delete(key);
      }
    },
    cancel(request) {
      const ref = parseWorktreeRef(request);
      if (ref !== null) running.get(keyOf(ref))?.abort();
    },
  };
}

export function registerWorktreeDetailsIpc(deps: WorktreeDetailsDeps & { ipcMain: WorktreeDetailsIpcMain }): void {
  const handlers = createWorktreeDetailsHandlers(deps);
  deps.ipcMain.handle(IPC_CHANNELS.worktreeDetails, (_event, request) => handlers.getDetails(request));
  deps.ipcMain.handle(IPC_CHANNELS.worktreeCancelDetails, (_event, request) => handlers.cancel(request));
}
