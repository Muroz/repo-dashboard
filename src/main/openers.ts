// Opens a repo or worktree folder in VS Code, Finder or Terminal. The callers
// in `openIpc.ts` pass only paths the scan reported. Nothing here runs git or
// touches the network (ADR-0001, ADR-0002 clause 2).

import { execFile, spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import { shell } from 'electron';
import type { OpenResult } from '../shared/types';

// The dashboard, when started from Finder, gets a short PATH without these folders, so
// `code` installed by VS Code or Homebrew would not be found on PATH alone.
export const CODE_FALLBACK_DIRS = [
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '/Applications/Visual Studio Code.app/Contents/Resources/app/bin',
];

function isExecutableFile(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export interface ResolveCodeOptions {
  envPath?: string;
  isExecutable?: (file: string) => boolean;
}

/** Returns the absolute path of the first executable `code`, or `null`. */
export function resolveCodeBinary(options: ResolveCodeOptions = {}): string | null {
  const envPath = options.envPath ?? process.env.PATH ?? '';
  const isExecutable = options.isExecutable ?? isExecutableFile;
  // A relative PATH entry would resolve against the dashboard's working folder.
  const dirs = [...envPath.split(path.delimiter).filter((dir) => path.isAbsolute(dir)), ...CODE_FALLBACK_DIRS];
  for (const dir of dirs) {
    const candidate = path.join(dir, 'code');
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function failure(error: unknown): OpenResult {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? { ok: false, code: 'ENOENT' } : { ok: false, code: 'FAILED' };
}

export function openInVSCode(folder: string, options: ResolveCodeOptions = {}): Promise<OpenResult> {
  const code = resolveCodeBinary(options);
  if (code === null) return Promise.resolve({ ok: false, code: 'ENOENT' });
  return new Promise((resolve) => {
    try {
      const child = spawn(code, [folder], { shell: false, detached: true, stdio: 'ignore' });
      // `spawn` reports a missing binary through `error`, not by throwing.
      child.once('error', (error) => resolve(failure(error)));
      child.once('spawn', () => {
        child.unref();
        resolve({ ok: true });
      });
    } catch (error) {
      resolve(failure(error));
    }
  });
}

export function revealInFinder(folder: string): Promise<OpenResult> {
  shell.showItemInFolder(folder);
  return Promise.resolve({ ok: true });
}

export function openTerminal(folder: string): Promise<OpenResult> {
  return new Promise((resolve) => {
    // The absolute path keeps a PATH entry from swapping in another `open`.
    execFile('/usr/bin/open', ['-a', 'Terminal', folder], (error) => {
      resolve(error === null ? { ok: true } : failure(error));
    });
  });
}
