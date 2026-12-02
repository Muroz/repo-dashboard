// Opens a repo or worktree folder in VS Code, Finder or Terminal. The callers
// in `openIpc.ts` pass only paths the scan reported. Nothing here runs git or
// touches the network (ADR-0001, ADR-0002 clause 2).

import { spawn } from 'node:child_process';
import type { OpenResult } from '../shared/types';
import { isExecutableFile, realFs, resolveProgram, type ProgramFs } from './programPath';

// VS Code's own copy of `code`. When the app looks for the VS Code binary and
// finds no `code` on the search path, it tries this copy. The copy is there
// even when the user never ran "Install 'code' command in PATH".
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

// ADR-0020 clause 8: every opener passes the folder as one argument to `spawn`
// with no shell.

/** Runs `/usr/bin/open` and resolves once it exits. */
function runOpen(args: string[]): Promise<OpenResult> {
  return new Promise((resolve) => {
    try {
      // The absolute path keeps a PATH entry from swapping in another `open`.
      const child = spawn('/usr/bin/open', args, { shell: false, stdio: 'ignore' });
      child.once('error', (error) => resolve(failure(error)));
      child.once('exit', (code) => resolve(code === 0 ? { ok: true } : { ok: false, code: 'FAILED' }));
    } catch (error) {
      resolve(failure(error));
    }
  });
}

// `-R` selects the folder in Finder without opening it. `shell.openPath` would
// launch a worktree folder named `*.app` as an app, and the repo picks that
// name (ADR-0006 clause 1).
export function revealInFinder(folder: string): Promise<OpenResult> {
  return runOpen(['-R', folder]);
}

export function openTerminal(folder: string): Promise<OpenResult> {
  return runOpen(['-a', 'Terminal', folder]);
}
