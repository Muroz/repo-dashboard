// Builds throwaway folder trees for the walker tests. A "repo" here is just a
// folder holding a `.git` folder or file; the walker never looks inside it.

import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface Fixture {
  /** Real path of the temp folder, so tests can compare it with `realpath`. */
  base: string;
  abs(rel: string): string;
  dir(rel: string): Promise<string>;
  repo(rel: string, gitKind?: 'dir' | 'file'): Promise<string>;
  /** Creates a directory symlink at `rel` that points to `target`. */
  link(rel: string, target: string): Promise<string>;
  /** Sets mode 000 on `rel`. `cleanup` sets it to 755, not its old mode, so it can delete the tree. */
  lock(rel: string): Promise<string>;
  cleanup(): Promise<void>;
}

export async function createFixture(): Promise<Fixture> {
  // macOS puts tmpdir under a /var symlink, so resolve it once here.
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'walker-')));
  const locked: string[] = [];
  const abs = (rel: string): string => path.join(base, rel);

  const dir = async (rel: string): Promise<string> => {
    await mkdir(abs(rel), { recursive: true });
    return abs(rel);
  };

  return {
    base,
    abs,
    dir,
    async repo(rel, gitKind = 'dir') {
      await dir(rel);
      if (gitKind === 'dir') await mkdir(abs(`${rel}/.git`));
      else await writeFile(abs(`${rel}/.git`), 'gitdir: ../.git/modules/sub\n');
      return abs(rel);
    },
    async link(rel, target) {
      await dir(path.dirname(rel));
      await symlink(target, abs(rel), 'dir');
      return abs(rel);
    },
    async lock(rel) {
      await chmod(abs(rel), 0o000);
      locked.push(abs(rel));
      return abs(rel);
    },
    async cleanup() {
      for (const file of locked) await chmod(file, 0o755);
      await rm(base, { recursive: true, force: true });
    },
  };
}
