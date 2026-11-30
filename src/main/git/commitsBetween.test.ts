import { describe, expect, it, vi } from 'vitest';
import { COMMIT_LOG_FORMAT, validateGitArgs } from './allowlist';
import { getCommitsBetween, parseCommitLog } from './commitsBetween';
import type { GitResult } from './runGit';

describe('parseCommitLog', () => {
  it('reads groups of four NUL-ended fields in order', () => {
    const stdout = 'aaa1111\0Two\0Alan\x002026-11-04T09:30:00+00:00\0\nbbb2222\0One\0Ada\x002026-11-03T09:00:00+01:00\0\n';
    expect(parseCommitLog(stdout)).toEqual([
      { shortHash: 'aaa1111', subject: 'Two', author: 'Alan', date: '2026-11-04T09:30:00+00:00' },
      { shortHash: 'bbb2222', subject: 'One', author: 'Ada', date: '2026-11-03T09:00:00+01:00' },
    ]);
  });

  it('returns no commits for empty output', () => {
    expect(parseCommitLog('')).toEqual([]);
  });
});

describe('getCommitsBetween', () => {
  it.each([
    ['ahead', '@{upstream}..HEAD'],
    ['behind', 'HEAD..@{upstream}'],
  ] as const)('asks for at most 100 %s commits with an allowlisted argument list', async (side, range) => {
    const run = vi.fn(async (): Promise<GitResult> => ({ ok: true, stdout: '' }));
    await expect(getCommitsBetween('/code/app', side, run)).resolves.toEqual({ ok: true, commits: [] });
    const expected = ['log', '--no-show-signature', `--format=${COMMIT_LOG_FORMAT}`, '--max-count=100', range];
    expect(run.mock.calls).toEqual([['/code/app', expected]]);
    expect(validateGitArgs(expected)).toEqual({ ok: true });
  });

  it('passes a git failure through', async () => {
    const failure: GitResult = {
      ok: false,
      error: { kind: 'exit', message: 'git exited with code 128', args: [], stderr: 'fatal: no upstream', exitCode: 128 },
    };
    await expect(getCommitsBetween('/code/app', 'ahead', async () => failure)).resolves.toBe(failure);
  });
});
