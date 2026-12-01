// The path a worktree row shows (ADR-0020 clause 6). It runs in the renderer
// too, so it uses plain string checks on `/` separators, not `node:path`.

function trimTrailingSlashes(p: string): string {
  const trimmed = p.replace(/\/+$/, '');
  return trimmed === '' && p.startsWith('/') ? '/' : trimmed;
}

/** The part of `p` below `base`, or `null` when `p` is not `base` or inside it. Matches whole segments only. */
function below(base: string, p: string): string | null {
  if (p === base) return '';
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return p.startsWith(prefix) ? p.slice(prefix.length) : null;
}

/**
 * Shows `worktreePath` relative to the repo when it is inside the repo's
 * realpath, otherwise with a leading `home` folder replaced by `~`. Both checks
 * match whole path segments, so `/code/app-wt` is not inside `/code/app`.
 */
export function worktreeDisplayPath(repoRealpath: string, worktreePath: string, home: string): string {
  const target = trimTrailingSlashes(worktreePath);
  const inRepo = below(trimTrailingSlashes(repoRealpath), target);
  if (inRepo !== null) return inRepo === '' ? '.' : inRepo;
  if (home !== '') {
    const inHome = below(trimTrailingSlashes(home), target);
    if (inHome !== null) return inHome === '' ? '~' : `~/${inHome}`;
  }
  return worktreePath;
}
