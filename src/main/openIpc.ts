// Wires `open:vscode`, `open:finder` and `open:terminal` to the openers. It
// takes its Electron objects as arguments so a test can drive it without
// Electron.

import { statSync } from 'node:fs';
import path from 'node:path';
import { IPC_CHANNELS, type OpenResult } from '../shared/types';
import type { KnownPaths } from './knownPaths';
import * as defaultOpeners from './openers';

/** The part of `ipcMain` this module uses. */
export interface OpenIpcMain {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown;
}

type Opener = (folder: string) => Promise<OpenResult>;

export interface OpenIpcDeps {
  ipcMain: OpenIpcMain;
  knownPaths: Pick<KnownPaths, 'isKnownPath'>;
  openers?: { openInVSCode: Opener; revealInFinder: Opener; openTerminal: Opener };
  isDirectory?: (folder: string) => boolean;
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
  const channels: [string, Opener][] = [
    [IPC_CHANNELS.openVSCode, (folder) => openers.openInVSCode(folder)],
    [IPC_CHANNELS.openFinder, (folder) => openers.revealInFinder(folder)],
    [IPC_CHANNELS.openTerminal, (folder) => openers.openTerminal(folder)],
  ];
  for (const [channel, open] of channels) {
    deps.ipcMain.handle(channel, async (_event, folder): Promise<OpenResult> => {
      if (!deps.knownPaths.isKnownPath(folder)) return { ok: false, code: 'UNKNOWN_PATH' };
      const resolved = path.resolve(folder);
      // A worktree path comes from files inside the scanned repo, so a hostile
      // repo can point it at a script that `open` or `code` would run. `statSync`
      // follows symlinks, so a link to a file fails here too.
      if (!isDirectory(resolved)) return { ok: false, code: 'FAILED' };
      return open(resolved);
    });
  }
}
