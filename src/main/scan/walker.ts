// Finds every git repo under the scan roots (ADR-0003 clauses 1 to 5).
//
// The walker reads directory entries only. It never reads a file, never runs
// git and never follows a symlink below a root, because scanned folders can
// hold repos the user didn't write. It does resolve symlinks in the root path
// the user configured (ADR-0007 clause 1).

import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import picomatch from 'picomatch';

export interface FoundRepo {
  /** Folder name. */
  name: string;
  /** The repo folder as reached from its root. */
  path: string;
  /** `path` with symlinks resolved; the key the walker dedupes by. */
  realpath: string;
  /** `file` for a submodule or linked worktree, whose `.git` is a file. */
  gitKind: 'dir' | 'file';
  /**
   * The entry names the walker's `readdir` returned for the repo's top
   * folder. Project type detection compares only these (ADR-0041 clause 8).
   */
  entryNames: string[];
}

export type WalkError =
  /** A folder below a root could not be read. The walk skips it and goes on. */
  | { kind: 'dirError'; path: string; code: string; message: string }
  /** A root is missing or unreadable, so the walker found nothing under it. */
  | { kind: 'rootError'; root: string; code: string; message: string };

export interface WalkOptions {
  /** Folder names the walker never enters, at any depth. */
  skipList: readonly string[];
  /** Picomatch globs, matched against each folder's path relative to its root. */
  ignorePatterns: readonly string[];
}

type Matcher = (relPath: string) => boolean;

/** A folder above the current one, with its path relative to the root. */
interface Ancestor {
  rel: string;
  id: string;
}

/** dev, ino and birth time, or `undefined` on a mount that reports inode 0. */
function folderId(stats: { dev: bigint; ino: bigint; birthtimeNs: bigint }): string | undefined {
  if (stats.ino === 0n) return undefined;
  return [stats.dev, stats.ino, stats.birthtimeNs].join(':');
}

/**
 * Confirms that the folder at `rel`, whose id matches `ancestor`, really is
 * that ancestor. If it is, the names on the path from the ancestor down to
 * `rel` repeat below `dir`, and each repeated folder has the id of the one it
 * repeats. A parent and child that only share an id fail this, because the
 * child holds no folder named like itself with the child's id.
 *
 * Limitation: on a mount that reuses ids, distinct folders can pass this
 * check. That happens when the names from the matching ancestor down to the
 * folder appear again below the folder, and each repeated folder either has
 * the id of the folder it repeats or reports inode 0. Examples are `a/a/a`,
 * and `a/b/a/b/a` where every `a` shares one id and every `b` shares another
 * or reports inode 0. The walker then reports ELOOP and skips the folder.
 *
 * It lstats each step, so it never passes through a symlink.
 */
async function repeatsBelow(
  dir: string,
  rel: string,
  id: string,
  ancestor: Ancestor,
  ancestors: readonly Ancestor[],
): Promise<boolean> {
  const names = (ancestor.rel === '' ? rel : rel.slice(ancestor.rel.length + 1)).split('/');
  let step = dir;
  let stepRel = ancestor.rel;
  for (const name of names) {
    step = path.join(step, name);
    stepRel = stepRel === '' ? name : `${stepRel}/${name}`;
    let stats;
    try {
      stats = await lstat(step, { bigint: true });
    } catch {
      return false;
    }
    if (!stats.isDirectory()) return false;
    // An inode-0 folder on the path has no ancestor entry, so only its
    // folder type is checked.
    const expected = stepRel === rel ? id : ancestors.find((a) => a.rel === stepRel)?.id;
    if (expected !== undefined && folderId(stats) !== expected) return false;
  }
  return true;
}

function errorFields(err: unknown): { code: string; message: string } {
  const { code, message } = err as NodeJS.ErrnoException;
  return { code: code ?? 'UNKNOWN', message: message ?? String(err) };
}

// How many inode-0 folders deep the walker goes before it assumes a loop.
// An inode-0 folder has no identity to compare, so depth is the only guard.
export const MAX_INODE_ZERO_DEPTH = 64;

function compileIgnore(patterns: readonly string[]): Matcher {
  if (patterns.length === 0) return () => false;
  // `dot` lets `**` cross hidden folders, so `**/archive/**` also matches
  // `.old/archive`.
  const isMatch = picomatch([...patterns], { dot: true });
  // `**/archive/**` needs something after `archive/`, so test the folder with
  // a trailing slash too.
  return (rel) => isMatch(rel) || isMatch(`${rel}/`);
}

/**
 * Walks each root depth-first and calls `onRepo` the moment it finds a repo,
 * before it looks inside it. It keeps walking a repo's working tree, so a
 * nested repo is reported on its own. Resolves once every root is done; it
 * never rejects for a filesystem error.
 */
export async function walkRoots(
  roots: readonly string[],
  options: WalkOptions,
  onRepo: (repo: FoundRepo) => void,
  onError: (error: WalkError) => void,
): Promise<void> {
  const skip = new Set(['.git', ...options.skipList]);
  // Real paths of every folder entered, shared by all roots. Overlapping
  // roots such as ~/Coding and ~/Coding/projects then report each repo once.
  // Dedupe is by realpath only (ADR-0003 clause 2). A bind mount shows a
  // folder at a second real path, so a bind mount that isn't a loop, such as
  // a second root that mounts the first, lists its repos once per view.
  const visited = new Set<string>();

  for (const root of roots) {
    const rootPath = path.resolve(root);
    let rootReal: string;
    try {
      rootReal = await realpath(rootPath);
    } catch (err) {
      onError({ kind: 'rootError', root, ...errorFields(err) });
      continue;
    }
    if (visited.has(rootReal)) continue;

    const isIgnored = compileIgnore(options.ignorePatterns);

    const report = (rel: string, dir: string, fields: { code: string; message: string }) => {
      if (rel === '') onError({ kind: 'rootError', root, ...fields });
      else onError({ kind: 'dirError', path: dir, ...fields });
    };

    // The walk never enters a symlink below the root, so a folder's real path
    // must be its root's real path plus the same relative path.
    // `ancestors` holds the folders above this one on the current path, except
    // those that report inode 0. `inodeZeroDepth` counts the inode-0 folders
    // on that path.
    const walk = async (rel: string, ancestors: readonly Ancestor[], inodeZeroDepth: number): Promise<void> => {
      const dir = rel === '' ? rootPath : path.join(rootPath, rel);
      const dirReal = rel === '' ? rootReal : path.join(rootReal, rel);
      if (visited.has(dirReal)) return;
      visited.add(dirReal);

      let entries;
      let actualReal: string;
      let stats;
      try {
        entries = await readdir(dir, { withFileTypes: true });
        // readdir follows symlinks, and the parent's Dirent can be stale: this
        // folder, or one above it, may have become a symlink since. Checking
        // after the read catches that. Node can't list an open directory
        // handle, so a swap undone before these checks still slips through.
        // The root itself may be a symlink (ADR-0007 clause 1).
        const statDir = rel === '' ? stat : lstat;
        [actualReal, stats] = await Promise.all([realpath(dir), statDir(dir, { bigint: true })]);
      } catch (err) {
        report(rel, dir, errorFields(err));
        return;
      }
      if (actualReal !== dirReal || !stats.isDirectory()) {
        report(rel, dir, {
          code: 'ECHANGED',
          message: `${dir} changed to point at ${actualReal} during the scan, so the walker skipped it`,
        });
        return;
      }
      // A bind mount shows a folder at a second real path, so the realpath
      // checks can't stop a bind-mount loop. The walker stops one by meeting
      // the same folder again among its own ancestors. The id is dev, ino and
      // birth time, which stay the same while a folder's contents change.
      // The id identifies a folder for loop checks only; dedupe stays by
      // realpath. Some FUSE, network and FAT mounts reuse inode numbers, so
      // the walker compares ids only along the current path, never across the
      // whole tree, and confirms a match with `repeatsBelow`.
      // Other mounts report inode 0 for every folder. Those lose bind-mount
      // loop protection: a loop repeats until the depth cap stops it, and
      // reports each repo in it once per lap.
      const id = folderId(stats);
      if (id === undefined) {
        inodeZeroDepth++;
        if (inodeZeroDepth > MAX_INODE_ZERO_DEPTH) {
          report(rel, dir, {
            code: 'ELOOP',
            message: `${dir} is more than ${MAX_INODE_ZERO_DEPTH} folders deep on a mount without inode numbers, so the walker stopped there`,
          });
          return;
        }
      } else {
        for (const ancestor of ancestors) {
          if (ancestor.id !== id || !(await repeatsBelow(dir, rel, id, ancestor, ancestors))) continue;
          report(rel, dir, {
            code: 'ELOOP',
            message: `${dir} is the same folder as one above it, so the walker skipped it`,
          });
          return;
        }
      }
      const childAncestors = id === undefined ? ancestors : [...ancestors, { rel, id }];

      const git = entries.find((entry) => entry.name === '.git');
      if (git && (git.isDirectory() || git.isFile())) {
        onRepo({
          name: path.basename(dir),
          path: dir,
          realpath: dirReal,
          gitKind: git.isDirectory() ? 'dir' : 'file',
          entryNames: entries.map((entry) => entry.name),
        });
      }

      for (const entry of entries) {
        // A Dirent describes the link itself, so a symlinked folder reports
        // isDirectory() false and the walk never enters it.
        if (!entry.isDirectory() || skip.has(entry.name)) continue;
        const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`;
        if (isIgnored(childRel)) continue;
        await walk(childRel, childAncestors, inodeZeroDepth);
      }
    };

    await walk('', [], 0);
  }
}
