// The only two files the app writes (ADR-0004 clauses 1 and 3). The caller
// passes the folders in, so this module never imports Electron and tests can
// point it at temp folders. `main.ts` passes `app.getPath('userData')` and
// `os.homedir()`.

import path from 'node:path';

export interface StoreDirs {
  userDataDir: string;
  homeDir: string;
}

export interface StorePaths {
  userDataDir: string;
  settingsFile: string;
  notesFile: string;
}

export function resolveStorePaths({ userDataDir }: Pick<StoreDirs, 'userDataDir'>): StorePaths {
  if (!path.isAbsolute(userDataDir)) {
    throw new Error(`userData folder must be absolute: ${userDataDir}`);
  }
  const dir = path.resolve(userDataDir);
  return {
    userDataDir: dir,
    settingsFile: path.join(dir, 'settings.json'),
    notesFile: path.join(dir, 'notes.json'),
  };
}

/**
 * Throws unless `target` resolves to a path inside `userDataDir`. Both stores
 * call it before every write, so a bug that builds a path from repo data
 * fails loudly instead of writing into a repo.
 */
export function assertInsideUserData(target: string, userDataDir: string): void {
  const relative = path.relative(path.resolve(userDataDir), path.resolve(target));
  const escapes = relative === '..' || relative.startsWith(`..${path.sep}`);
  if (relative === '' || escapes || path.isAbsolute(relative)) {
    throw new Error(`Refusing to write outside userData: ${target}`);
  }
}
