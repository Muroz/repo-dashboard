// Wires `open:vscode`, `open:finder` and `open:terminal` to the openers. It
// takes its Electron objects as arguments so a test can drive it without
// Electron.

import { statSync } from 'node:fs';
import path from 'node:path';
import { IPC_CHANNELS, type OpenResult } from '../shared/types';
import { checkWorktreePath as defaultCheck } from './git/worktrees';
import type { KnownPaths } from './knownPaths';
import * as defaultOpeners from './openers';
import { findWorktree } from './resolveWorktree';
import type { ScannedRepos } from './scannedRepos';

/** The part of `ipcMain` this module uses. */
export interface OpenIpcMain {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown;
}

type Opener = (folder: string) => Promise<OpenResult>;

export interface OpenIpcDeps {
  ipcMain: OpenIpcMain;
  knownPaths: Pick<KnownPaths, 'isKnownPath'>;
  /** Resolves a `WorktreeRef` target to a listed worktree, and tells a worktree path from a repo path. */
  scannedRepos: Pick<ScannedRepos, 'get' | 'isListedWorktree'>;
  openers?: { openInVSCode: Opener; revealInFinder: Opener; openTerminal: Opener };
  isDirectory?: (folder: string) => boolean;
  /** Tests pass a fake. */
  checkWorktreePath?: (worktreePath: string) => Promise<string | null>;
}

function isDirectoryOnDisk(folder: string): boolean {
  try {
    return statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

export function registerOpenIpc(deps: OpenIpcDeps): void {
  const openers = deps.openers ?? defaultOpeners;
  const isDirectory = deps.isDirectory ?? isDirectoryOnDisk;
  const check = deps.checkWorktreePath ?? defaultCheck;

  // Resolves a target to the folder to open, or the result to send instead.
  const resolveTarget = async (target: unknown): Promise<string | OpenResult> => {
    if (typeof target !== 'string') {
      // A worktree by repo id and index. Its path comes from the scan, and
      // `checkWorktreePath` resolves it with `fs.realpath` just before use
      // (ADR-0020 clause 8). A prunable worktree may still have its folder,
      // so only the check decides.
      const worktree = findWorktree(deps.scannedRepos, target);
      if (worktree === null) return { ok: false, code: 'UNKNOWN_PATH' };
      return (await check(worktree.path)) ?? { ok: false, code: 'FAILED' };
    }
    if (!deps.knownPaths.isKnownPath(target)) return { ok: false, code: 'UNKNOWN_PATH' };
    const resolved = path.resolve(target);
    // A worktree sent by path gets the same check as one sent by ref.
    if (deps.scannedRepos.isListedWorktree(resolved)) return (await check(resolved)) ?? { ok: false, code: 'FAILED' };
    return resolved;
  };

  const channels: [string, Opener][] = [
    [IPC_CHANNELS.openVSCode, (folder) => openers.openInVSCode(folder)],
    [IPC_CHANNELS.openFinder, (folder) => openers.revealInFinder(folder)],
    [IPC_CHANNELS.openTerminal, (folder) => openers.openTerminal(folder)],
  ];
  for (const [channel, open] of channels) {
    deps.ipcMain.handle(channel, async (_event, target): Promise<OpenResult> => {
      const resolved = await resolveTarget(target);
      if (typeof resolved !== 'string') return resolved;
      // A worktree path comes from files inside the scanned repo, so a hostile
      // repo can point it at a script that `open` or `code` would run. `statSync`
      // follows symlinks, so a link to a file fails here too.
      if (!isDirectory(resolved)) return { ok: false, code: 'FAILED' };
      return open(resolved);
    });
  }
}
