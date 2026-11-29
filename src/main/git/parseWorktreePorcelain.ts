export interface WorktreeEntry {
  path: string;
  /** Short branch name, or `null` for a detached HEAD. */
  branch: string | null;
  detached: boolean;
  /** git would remove this worktree's admin files on `git worktree prune`. */
  prunable: boolean;
}

/**
 * Parses every block of `git worktree list --porcelain`, main worktree first.
 * git prints one block per worktree, blocks separated by a blank line. For a
 * bare main repo the first block's path is the repo folder. It ignores fields
 * it does not use, such as `locked`, and any field a newer git adds.
 */
export function parseWorktreeList(stdout: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;
  for (const line of stdout.split('\n')) {
    const space = line.indexOf(' ');
    const key = space === -1 ? line : line.slice(0, space);
    const value = space === -1 ? '' : line.slice(space + 1);
    if (key === 'worktree') {
      current = { path: value, branch: null, detached: false, prunable: false };
      entries.push(current);
    } else if (current === null) {
      continue;
    } else if (key === 'branch') {
      current.branch = value.startsWith('refs/heads/') ? value.slice('refs/heads/'.length) : value;
    } else if (key === 'detached') {
      current.detached = true;
    } else if (key === 'prunable') {
      current.prunable = true;
    }
  }
  return entries;
}

/** The linked worktrees from `git worktree list --porcelain`, in output order. */
export function parseWorktreePorcelain(stdout: string): WorktreeEntry[] {
  return parseWorktreeList(stdout).slice(1);
}
