// Turns `git status --porcelain=v2 --branch` output into the fields one repo's
// row on the dashboard shows. It reads only its input string, never the repo
// (ADR-0001 clause 6).

export interface RepoStatus {
  /** `null` on a detached HEAD. */
  branch: string | null;
  detached: boolean;
  /** `null` on a branch with no commits yet. */
  shortHash: string | null;
  staged: number;
  modified: number;
  untracked: number;
  clean: boolean;
  upstream: string | null;
  /**
   * `null` when git printed no `# branch.ab` line (no upstream, or the
   * upstream branch is gone) or one not in the `+N -M` form. The counts reflect the last fetch, by the
   * user or by the app with Fetch on refresh on (ADR-0008).
   */
  ahead: number | null;
  /** Same as `ahead`. */
  behind: number | null;
}

const SHORT_HASH_LENGTH = 7;

export function parsePorcelainV2(stdout: string): RepoStatus {
  let branch: string | null = null;
  let detached = false;
  let shortHash: string | null = null;
  let upstream: string | null = null;
  let ahead: number | null = null;
  let behind: number | null = null;
  let staged = 0;
  let modified = 0;
  let untracked = 0;

  for (const line of stdout.split('\n')) {
    if (line.startsWith('# ')) {
      const space = line.indexOf(' ', 2);
      if (space === -1) continue;
      const key = line.slice(2, space);
      const value = line.slice(space + 1);
      if (key === 'branch.oid') {
        shortHash = value === '(initial)' ? null : value.slice(0, SHORT_HASH_LENGTH);
      } else if (key === 'branch.head') {
        detached = value === '(detached)';
        branch = detached ? null : value;
      } else if (key === 'branch.upstream') {
        upstream = value;
      } else if (key === 'branch.ab') {
        const match = /^\+(\d+) -(\d+)$/.exec(value);
        if (match) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
      }
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      // X is the index (staged) state and Y the work tree state; `.` means
      // unchanged. A file changed in both counts in both.
      const x = line[2];
      const y = line[3];
      if (x !== undefined && x !== '.') staged += 1;
      if (y !== undefined && y !== '.') modified += 1;
    } else if (line.startsWith('u ')) {
      // An unmerged file needs the user's hands in the work tree before it can
      // be staged, so it counts as modified and never as staged.
      modified += 1;
    } else if (line.startsWith('? ')) {
      untracked += 1;
    }
    // `!` (ignored) lines and anything unknown fall through.
  }

  return {
    branch,
    detached,
    shortHash,
    staged,
    modified,
    untracked,
    clean: staged + modified + untracked === 0,
    upstream,
    ahead,
    behind,
  };
}
