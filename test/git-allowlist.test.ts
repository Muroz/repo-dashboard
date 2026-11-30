import { describe, expect, it } from 'vitest';
import { COMMIT_LOG_FORMAT, validateGitArgs } from '../src/main/git/allowlist';
import { RANGED_LOG_REJECTS } from './rangedLogRejects';

describe('validateGitArgs', () => {
  it.each([
    [['status', '--porcelain=v2', '--branch']],
    [['log', '-1', '--format=%H%x00%s%x00%an%x00%aI']],
    [['log', '-1', '--pretty=format:%s']],
    [['log', '-1', '--format=100%%Growth %s']],
    [['remote', '-v']],
    [['worktree', 'list', '--porcelain']],
    [['rev-parse', '--show-toplevel']],
    [['rev-parse', '--abbrev-ref', 'HEAD']],
    [['rev-parse', '--git-dir', '--git-common-dir', '--is-bare-repository']],
    [['rev-parse', '--verify', '-q', 'HEAD']],
    [['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir']],
  ])('accepts %j', (args) => {
    expect(validateGitArgs(args)).toEqual({ ok: true });
  });

  it.each([
    [[]],
    [['fetch']],
    [['pull']],
    [['checkout', 'main']],
    [['commit', '-m', 'x']],
    [['reset', '--hard']],
    [['gc']],
    [['worktree', 'prune']],
    [['remote', 'add', 'x', 'https://example.com/x.git']],
    [['config', 'user.name', 'x']],
    [['config', '--unset', 'user.name']],
    [['status']],
    [['status', '--porcelain=v2', '--branch', '--ignored']],
    [['status', '--branch', '--porcelain=v2']],
    [['remote', '-v', 'extra']],
    [['worktree', 'list', '--porcelain', '-z']],
    [['log']],
    [['log', '-1']],
    [['log', '-5', '--format=%s']],
    [['log', '-1', '--format=%s', 'main']],
    [['log', '-1', '--format=%s', '--format=%H']],
    [['log', '-1', '--format=%s\n']],
    [['log', '-1', '--format=%G?']],
    [['log', '-1', '--format=%%%GS']],
    [['log', '-1', '--format=%+GS']],
    [['log', '-1', '--output=/tmp/x']],
    [['rev-parse']],
    [['rev-parse', '--show-toplevel', 'main']],
    [['rev-parse', '--git-path', 'x']],
    [['rev-parse', '--path-format=relative', '--git-dir']],
    [['rev-parse', '--path-format', 'absolute', '--git-dir']],
    [['-c', 'core.fsmonitor=evil', 'status', '--porcelain=v2', '--branch']],
    [['--exec-path=/tmp', 'status', '--porcelain=v2', '--branch']],
    [['-C', '/x', 'status', '--porcelain=v2', '--branch']],
    [['--git-dir=/x', 'remote', '-v']],
    [['--work-tree=/x', 'remote', '-v']],
    [['--namespace=x', 'remote', '-v']],
    [['--config-env=core.x=Y', 'remote', '-v']],
  ])('rejects %j', (args) => {
    const result = validateGitArgs(args);
    expect(result.ok).toBe(false);
  });
});

const FORMAT = `--format=${COMMIT_LOG_FORMAT}`;

describe('the ranged commit log (ADR-0010)', () => {
  it('uses a NUL-separated format with no %G placeholder', () => {
    expect(COMMIT_LOG_FORMAT).toBe('%h%x00%s%x00%an%x00%aI%x00');
    expect(COMMIT_LOG_FORMAT).not.toMatch(/%[+\- ]?G/);
  });

  it.each([
    [['log', '--no-show-signature', FORMAT, '--max-count=100', '@{upstream}..HEAD']],
    [['log', '--no-show-signature', FORMAT, '--max-count=100', 'HEAD..@{upstream}']],
    [['log', '--no-show-signature', FORMAT, '--max-count=1', '@{upstream}..HEAD']],
    [['log', '--no-show-signature', FORMAT, '--max-count=42', 'HEAD..@{upstream}']],
  ])('accepts %j', (args) => {
    expect(validateGitArgs(args)).toEqual({ ok: true });
  });

  it.each(RANGED_LOG_REJECTS)('rejects $name', ({ args }) => {
    expect(validateGitArgs(args).ok).toBe(false);
  });
});
