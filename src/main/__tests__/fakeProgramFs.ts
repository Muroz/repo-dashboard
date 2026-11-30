// A stand-in for the `node:fs` calls in `programPath.ts`. Every folder that
// holds a listed file counts as an existing folder.

import path from 'node:path';
import type { ProgramFs } from '../programPath';

export interface FakeProgramFsOptions {
  /** Folders that exist, besides those that hold a listed file. */
  dirs?: readonly string[];
  /** Files that exist and can be run. */
  executables?: readonly string[];
  /** Files that exist but cannot be run. */
  files?: readonly string[];
}

function missing(file: string): Error {
  return Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' });
}

export function fakeProgramFs({ dirs = [], executables = [], files = [] }: FakeProgramFsOptions = {}): ProgramFs {
  const allFiles = new Set([...executables, ...files]);
  const allDirs = new Set([...dirs, ...[...allFiles].map((file) => path.dirname(file))]);
  return {
    statSync(file) {
      if (allDirs.has(file)) return { isDirectory: () => true, isFile: () => false };
      if (allFiles.has(file)) return { isDirectory: () => false, isFile: () => true };
      throw missing(file);
    },
    accessSync(file) {
      if (!executables.includes(file) && !allDirs.has(file)) throw missing(file);
    },
  };
}
