import { parsePorcelainV2, type RepoStatus } from './parseStatus';
import { runGit, type GitError } from './runGit';

export type StatusResult = { ok: true; status: RepoStatus } | { ok: false; error: GitError };

/**
 * Reads a repo's branch, file counts and ahead/behind numbers. `runGit` adds
 * `--ignore-submodules=dirty`, the `-c` overrides and the environment
 * hardening (ADR-0006), so this passes nothing else.
 */
export async function getStatus(repoPath: string): Promise<StatusResult> {
  const result = await runGit(repoPath, ['status', '--porcelain=v2', '--branch']);
  if (!result.ok) return result;
  return { ok: true, status: parsePorcelainV2(result.stdout) };
}
