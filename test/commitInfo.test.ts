import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitResult } from '../src/main/git/runGit';

const runGit = vi.fn<(repoPath: string, args: readonly string[]) => Promise<GitResult>>();
vi.mock('../src/main/git/runGit', () => ({ runGit }));

const { getHeadCommit } = await import('../src/main/git/commitInfo');

function exit(args: readonly string[], exitCode: number, stderr: string): GitResult {
  return { ok: false, error: { kind: 'exit', message: '', args, stderr, exitCode } };
}

// A translated git, so no English text reaches stderr.
const LOG_FAILED = exit(['log'], 128, "fatal : votre branche actuelle 'main' ne contient encore aucun commit");

beforeEach(() => {
  runGit.mockReset();
});

describe('getHeadCommit after log -1 fails', () => {
  it.each<[string, GitResult, unknown]>([
    ['HEAD names no commit', exit(['rev-parse'], 1, ''), { ok: true, commit: { noCommits: true } }],
    ['the path is not a repo', exit(['rev-parse'], 128, 'fatal : pas un dépôt git'), LOG_FAILED],
    ['HEAD resolves', { ok: true, stdout: 'abc123\n' }, LOG_FAILED],
  ])('when %s, returns the right result', async (_case, revParse, expected) => {
    runGit.mockImplementation(async (_repo, args) => (args[0] === 'log' ? LOG_FAILED : revParse));

    expect(await getHeadCommit('/repo')).toEqual(expected);
    expect(runGit).toHaveBeenLastCalledWith('/repo', ['rev-parse', '--verify', '-q', 'HEAD']);
  });
});
