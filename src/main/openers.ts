// Opens a repo or worktree folder in VS Code, Finder or Terminal. The callers
// in `openIpc.ts` pass only paths the scan reported. Nothing here runs git or
// touches the network (ADR-0001, ADR-0002 clause 2).

import { execFile, spawn } from 'node:child_process';
import { shell } from 'electron';
import type { OpenResult } from '../shared/types';
import { isExecutableFile, realFs, resolveProgram, type ProgramFs } from './programPath';

// VS Code's own copy of `code`. It is there even when the user never ran
// "Install 'code' command in PATH", which is the step that puts `code` on the
// search path.
export const VSCODE_BUNDLED_CODE = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';

export interface ResolveCodeOptions {
  env?: NodeJS.ProcessEnv;
  fs?: ProgramFs;
}

/** Returns the absolute path of the first executable `code`, or `null`. */
export function resolveCodeBinary(options: ResolveCodeOptions = {}): string | null {
  const fs = options.fs ?? realFs;
  const found = resolveProgram('code', options.env ?? process.env, fs);
  if (found !== null) return found;
  return isExecutableFile(VSCODE_BUNDLED_CODE, fs) ? VSCODE_BUNDLED_CODE : null;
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
