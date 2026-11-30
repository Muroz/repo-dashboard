// Lists the commits behind a card's ahead or behind count, with the capped
// ranged log ADR-0010 allows. Only the commit list IPC handler calls it, when
// the user opens the list; a scan never does (ADR-0010 clause 3).

import { MAX_LISTED_COMMITS, type CommitSide, type CommitSummary } from '../../shared/types';
import { COMMIT_LOG_FORMAT } from './allowlist';
import { runGit, type GitError } from './runGit';

export type CommitsBetweenResult = { ok: true; commits: CommitSummary[] } | { ok: false; error: GitError };

const RANGES: Record<CommitSide, string> = {
  ahead: '@{upstream}..HEAD',
  behind: 'HEAD..@{upstream}',
};

const FIELDS = 4;

/** Parses the ranged log output: groups of four NUL-ended fields, newest first. */
export function parseCommitLog(stdout: string): CommitSummary[] {
  // git ends each commit with a newline after the format, so each group but
  // the first starts with one.
  const fields = stdout.split('\0');
  const commits: CommitSummary[] = [];
  for (let i = 0; i + FIELDS <= fields.length; i += FIELDS) {
    const [shortHash = '', subject = '', author = '', date = ''] = fields.slice(i, i + FIELDS);
    commits.push({ shortHash: shortHash.replace(/^\n/, ''), subject, author, date });
  }
  return commits;
}

/**
 * Returns at most 100 commits on `side` of HEAD's upstream, newest first, in
 * the order git prints them. `run` is for tests.
 */
export async function getCommitsBetween(
  repoPath: string,
  side: CommitSide,
  run: (repoPath: string, args: readonly string[]) => ReturnType<typeof runGit> = runGit,
): Promise<CommitsBetweenResult> {
  const result = await run(repoPath, [
    'log',
    '--no-show-signature',
    `--format=${COMMIT_LOG_FORMAT}`,
    `--max-count=${MAX_LISTED_COMMITS}`,
    RANGES[side],
  ]);
  if (!result.ok) return result;
  return { ok: true, commits: parseCommitLog(result.stdout) };
}
