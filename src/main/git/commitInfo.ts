import { runGit, type GitError } from './runGit';

export interface HeadCommit {
  subject: string;
  authorName: string;
  /** Author date, strict ISO 8601. */
  isoDate: string;
}

export type HeadCommitResult =
  | { ok: true; commit: HeadCommit | { noCommits: true } }
  | { ok: false; error: GitError };

// NUL cannot appear in a subject or name, so it splits the fields safely. Only
// plain placeholders: a `%G` one would make git run gpg (ADR-0006 clause 5).
const FORMAT = '--format=%s%x00%an%x00%aI';

/** Reads the subject, author and author date of the commit at HEAD. Aborting `signal` stops git. */
export async function getHeadCommit(repoPath: string, signal?: AbortSignal): Promise<HeadCommitResult> {
  const run = (args: readonly string[]) =>
    signal === undefined ? runGit(repoPath, args) : runGit(repoPath, args, undefined, undefined, { signal });
  const result = await run(['log', '-1', FORMAT]);
  if (!result.ok) {
    if (result.error.kind === 'aborted') return result;
    // git translates its stderr, so ask a yes-or-no question instead of
    // reading it. With `-q`, rev-parse exits 1 and prints nothing when HEAD
    // names no commit; outside a repo it exits 128.
    const head = await run(['rev-parse', '--verify', '-q', 'HEAD']);
    if (!head.ok && head.error.exitCode === 1 && head.error.kind === 'exit') {
      return { ok: true, commit: { noCommits: true } };
    }
    return result;
  }
  const [subject = '', authorName = '', isoDate = ''] = result.stdout.replace(/\n$/, '').split('\0');
  return { ok: true, commit: { subject, authorName, isoDate } };
}
