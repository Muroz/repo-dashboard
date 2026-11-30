// Finds local programs such as `git` and `code` without a shell. An app
// opened from Finder inherits only `/usr/bin:/bin:/usr/sbin:/sbin`, so
// Homebrew's folders are added by hand. Reading PATH from the user's login
// shell would mean running that shell, so the app never does it.

import * as nodeFs from 'node:fs';
import path from 'node:path';

/** Homebrew on Apple silicon, then Homebrew on Intel and other installers. */
export const EXTRA_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'] as const;

// Apple's /usr/bin/git is a shim that asks to install the Command Line Tools
// when they are missing, so a Homebrew git must come first.
const SYSTEM_BIN = '/usr/bin';

/** The parts of `node:fs` this module uses, so tests can pass a fake. */
export interface ProgramFs {
  statSync(file: string): { isDirectory(): boolean; isFile(): boolean };
  accessSync(file: string, mode?: number): void;
}

export const realFs: ProgramFs = nodeFs;

function isDirectory(dir: string, fs: ProgramFs): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export function isExecutableFile(file: string, fs: ProgramFs = realFs): boolean {
  try {
    fs.accessSync(file, nodeFs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Returns the folders to search for a program, in order: the inherited PATH
 * plus `EXTRA_DIRS`, with the extra folders before `/usr/bin`. It keeps only
 * absolute folders that exist and drops duplicates.
 */
export function buildSearchPath(env: NodeJS.ProcessEnv, fs: ProgramFs = realFs): string[] {
  // A relative entry would resolve against the app's own working folder.
  const dirs = [...new Set((env.PATH ?? '').split(path.delimiter).filter((dir) => path.isAbsolute(dir)))];
  const systemAt = dirs.indexOf(SYSTEM_BIN);
  const moved = EXTRA_DIRS.filter((dir) => {
    const at = dirs.indexOf(dir);
    return at === -1 || (systemAt !== -1 && at > systemAt);
  });
  const rest = dirs.filter((dir) => !moved.includes(dir as (typeof EXTRA_DIRS)[number]));
  const insertAt = rest.indexOf(SYSTEM_BIN);
  rest.splice(insertAt === -1 ? rest.length : insertAt, 0, ...moved);
  return rest.filter((dir) => isDirectory(dir, fs));
}

/** Returns the absolute path of the first executable `name` on the search path, or `null`. */
export function resolveProgram(name: string, env: NodeJS.ProcessEnv, fs: ProgramFs = realFs): string | null {
  for (const dir of buildSearchPath(env, fs)) {
    const candidate = path.join(dir, name);
    if (isExecutableFile(candidate, fs)) return candidate;
  }
  return null;
}
