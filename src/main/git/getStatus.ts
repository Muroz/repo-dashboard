import { parsePorcelainV2, type RepoStatus } from './parseStatus';
import { runGit, type GitError } from './runGit';

export type StatusResult = { ok: true; status: RepoStatus } | { ok: false; error: GitError };

const STATUS = ['status', '--porcelain=v2', '--branch'] as const;

/**
 * Reads a repo's branch, file counts and ahead/behind numbers. `runGit` adds
 * `--ignore-submodules=dirty`, the `-c` overrides and the environment
 * hardening (ADR-0006), so this passes nothing else. Aborting `signal` stops
 * git.
 */
export async function getStatus(repoPath: string, signal?: AbortSignal): Promise<StatusResult> {
  const result =
    signal === undefined ? await runGit(repoPath, STATUS) : await runGit(repoPath, STATUS, undefined, undefined, { signal });
  if (!result.ok) return result;
  return { ok: true, status: parsePorcelainV2(result.stdout) };
}
