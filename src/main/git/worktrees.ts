import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { parseWorktreeList, parseWorktreePorcelain, type WorktreeEntry } from './parseWorktreePorcelain';
import { runGit, type GitError } from './runGit';

export interface Worktree extends WorktreeEntry {
  /**
   * The worktree's folder is gone, for example deleted or on an unmounted
   * drive. Also true for a path the app refuses to check (see `isMissing`).
   */
  missing: boolean;
}

export type WorktreesResult = { ok: true; worktrees: Worktree[] } | { ok: false; error: GitError };

export type LinkedWorktreeResult =
  | {
      ok: true;
      linked: boolean;
      /** The main repo's folder when `linked` is true, otherwise `null`. */
      mainRepoPath: string | null;
    }
  | { ok: false; error: GitError };

const GIT_DIRS = ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'] as const;
const WORKTREE_LIST = ['worktree', 'list', '--porcelain'] as const;

/**
 * Tells whether `p` is an absolute path on a local disk. It refuses UNC
 * shares, the Windows `\\?\` and `\\.\` device namespaces, drive-relative
 * Windows paths and the `/net` and `/Network` automount roots, where a lookup
 * can reach another machine.
 */
export function isLocalAbsolutePath(p: string, platform: NodeJS.Platform = process.platform): boolean {
  if (p.includes('\0')) return false;
  if (/^[\\/]{2}/.test(p)) return false;
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(p);
  if (!p.startsWith('/')) return false;
  // The match ignores case because the default macOS volume does.
  return !/^\/(net|network)(\/|$)/i.test(path.posix.normalize(p));
}

/**
 * The scanned repo writes the worktree paths git prints (ADR-0006 clause 1),
 * so this never follows a symlink or touches a path that is not local. It
 * reports those worktrees as missing. git stores real paths, so a symlink in
 * a worktree path did not come from git.
 */
export async function isMissing(worktreePath: string): Promise<boolean> {
  if (!isLocalAbsolutePath(worktreePath)) return true;
  const target = path.normalize(worktreePath);
  const { root } = path.parse(target);
  let current = root;
  for (const part of target.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === 'ENOENT' || code === 'ENOTDIR';
    }
  }
  return false;
}

/**
 * Checks a worktree path from git just before main uses it as git's working
 * folder or hands it to Open, Finder or Terminal (ADR-0020 clause 8). Returns
 * the `fs.realpath` result when the path passes `isMissing` and the result is
 * absolute, otherwise `null`.
 */
export async function checkWorktreePath(
  worktreePath: string,
  deps: { isMissing?: (p: string) => Promise<boolean>; realpath?: (p: string) => Promise<string> } = {},
): Promise<string | null> {
  if (await (deps.isMissing ?? isMissing)(worktreePath)) return null;
  let resolved: string;
  try {
    resolved = await (deps.realpath ?? realpath)(worktreePath);
  } catch {
    return null;
  }
  return path.isAbsolute(resolved) ? resolved : null;
}

/**
 * Lists a repo's linked worktrees, without the main one. It only reads: it
 * never runs `git worktree prune` or `repair` (ADR-0001 clause 4). A worktree
 * that fails `checkWorktreePath` is `missing`.
 *
 * `listOutput`, when not `null`, is `worktree list --porcelain` output the
 * caller already read for the same repo in the same scan. Then this runs no
 * git call and parses that output instead.
 */
export async function getWorktrees(repoPath: string, listOutput: string | null = null): Promise<WorktreesResult> {
  let stdout = listOutput;
  if (stdout === null) {
    const result = await runGit(repoPath, WORKTREE_LIST);
    if (!result.ok) return result;
    stdout = result.stdout;
  }
  const entries = parseWorktreePorcelain(stdout);
  const worktrees = await Promise.all(
    entries.map(async (entry) => ({ ...entry, missing: (await checkWorktreePath(entry.path)) === null })),
  );
  return { ok: true, worktrees };
}

type Failure = { ok: false; error: GitError };

export type LinkedWorktreeListResult =
  | (Extract<LinkedWorktreeResult, { ok: true }> & { worktreeList: string | null })
  | Failure;

function badOutput(args: readonly string[], message: string): Failure {
  return { ok: false, error: { kind: 'spawn', message, args, stderr: '', exitCode: null } };
}

/**
 * Tells whether `repoPath` is a linked worktree and, if so, where its main
 * repo is, so the scan can group the two. It asks git rather than reading the
 * `.git` file, because ADR-0001 clause 6 keeps the app out of git's files.
 */
export async function isLinkedWorktree(repoPath: string): Promise<LinkedWorktreeResult> {
  const result = await findLinkedWorktree(repoPath);
  if (!result.ok) return result;
  const { ok, linked, mainRepoPath } = result;
  return { ok, linked, mainRepoPath };
}

/**
 * `isLinkedWorktree`, plus the raw `worktree list --porcelain` output it read
 * for a linked worktree (`null` when it ran none). The scan passes that output
 * to `getWorktrees` for the same repo in the same scan, which saves one git
 * call.
 */
export async function findLinkedWorktree(repoPath: string): Promise<LinkedWorktreeListResult> {
  const dirs = await runGit(repoPath, GIT_DIRS);
  if (!dirs.ok) return dirs;
  // git before 2.31 does not know `--path-format`: it echoes the flag back and
  // prints relative paths.
  const lines = dirs.stdout.replace(/\n$/, '').split('\n');
  const [commonDir, gitDir] = lines;
  if (lines.length !== 2 || !path.isAbsolute(commonDir!) || !path.isAbsolute(gitDir!)) {
    return badOutput(GIT_DIRS, 'rev-parse did not print two absolute git dirs');
  }
  if (commonDir === gitDir) return { ok: true, linked: false, mainRepoPath: null, worktreeList: null };

  // git lists the main worktree first, or the repo folder when it is bare.
  // This holds for every layout, such as a separate git dir or a bare repo
  // in a folder named `.git`.
  const list = await runGit(repoPath, WORKTREE_LIST);
  if (!list.ok) return list;
  const main = parseWorktreeList(list.stdout)[0];
  if (main === undefined) return badOutput(WORKTREE_LIST, 'worktree list printed no main worktree');
  return { ok: true, linked: true, mainRepoPath: main.path, worktreeList: list.stdout };
}
