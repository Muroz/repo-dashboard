import { describe, expect, it } from 'vitest';
import { COMMIT_LOG_FORMAT, FAST_FORWARD_ARGS, validateGitArgs } from '../src/main/git/allowlist';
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

describe('the fetch (ADR-0008 clause 3) and credential lookups (ADR-0036)', () => {
  const FETCH = ['fetch', '--quiet', '--no-recurse-submodules'];

  it.each(['origin', 'upstream', 'my-fork', 'Fork_2', 'a.b', 'x'])('accepts a fetch of the remote %s', (remote) => {
    expect(validateGitArgs([...FETCH, remote])).toEqual({ ok: true });
  });

  it.each([
    { name: 'no remote', args: [...FETCH] },
    { name: 'a bare fetch', args: ['fetch', 'origin'] },
    { name: 'reordered flags', args: ['fetch', '--no-recurse-submodules', '--quiet', 'origin'] },
    { name: '--prune', args: [...FETCH, '--prune', 'origin'] },
    { name: '--tags', args: [...FETCH, '--tags', 'origin'] },
    { name: 'a refspec', args: [...FETCH, 'origin', 'main:main'] },
    { name: 'two remotes', args: [...FETCH, 'origin', 'upstream'] },
    { name: '--all', args: [...FETCH, '--all'] },
    { name: 'a trailing -c', args: [...FETCH, 'origin', '-c', 'core.sshCommand=evil'] },
    { name: 'a leading -c', args: ['-c', 'core.sshCommand=evil', ...FETCH, 'origin'] },
    { name: '--upload-pack', args: ['fetch', '--quiet', '--upload-pack=evil', 'origin'] },
    { name: 'the remote -x', args: [...FETCH, '-x'] },
    { name: 'the remote --all', args: [...FETCH, '--all'] },
    { name: 'a remote with a space', args: [...FETCH, 'a b'] },
    { name: 'the remote ext::sh', args: [...FETCH, 'ext::sh'] },
    { name: 'the remote ../x', args: [...FETCH, '../x'] },
    { name: 'the remote .', args: [...FETCH, '.'] },
    { name: 'the remote ..', args: [...FETCH, '..'] },
    { name: 'a URL', args: [...FETCH, 'https://example.com/x.git'] },
    { name: 'a remote with a slash', args: [...FETCH, 'team/fork'] },
    { name: 'an empty remote', args: [...FETCH, ''] },
    { name: 'a remote with a line break', args: [...FETCH, 'origin\n'] },
  ])('rejects a fetch with $name', ({ args }) => {
    expect(validateGitArgs(args).ok).toBe(false);
  });

  const URL = 'https://github.com/a/b.git';

  it.each([
    [['config', '-z', '--system', '--get-urlmatch', 'credential', URL]],
    [['config', '-z', '--global', '--get-urlmatch', 'credential', URL]],
  ])('accepts %j', (args) => {
    expect(validateGitArgs(args)).toEqual({ ok: true });
  });

  it.each([
    { name: '--local', args: ['config', '-z', '--local', '--get-urlmatch', 'credential', URL] },
    { name: '--worktree', args: ['config', '-z', '--worktree', '--get-urlmatch', 'credential', URL] },
    { name: '--file', args: ['config', '-z', '--file', '/x', '--get-urlmatch', 'credential', URL] },
    { name: '--includes', args: ['config', '-z', '--global', '--includes', '--get-urlmatch', 'credential', URL] },
    { name: '--get', args: ['config', '-z', '--global', '--get', 'credential.helper'] },
    { name: '--add', args: ['config', '--global', '--add', 'credential.helper', 'evil'] },
    { name: '--get-all', args: ['config', '--global', '--get-all', 'credential.helper'] },
    { name: 'no scope', args: ['config', '-z', '--get-urlmatch', 'credential', URL] },
    { name: 'no -z', args: ['config', '--global', '--get-urlmatch', 'credential', URL] },
    { name: 'reordered flags', args: ['config', '--global', '-z', '--get-urlmatch', 'credential', URL] },
    { name: 'another section', args: ['config', '-z', '--global', '--get-urlmatch', 'http', URL] },
    { name: 'a full key', args: ['config', '-z', '--global', '--get-urlmatch', 'credential.helper', URL] },
    { name: 'an extra argument', args: ['config', '-z', '--global', '--get-urlmatch', 'credential', URL, 'x'] },
    { name: 'no URL', args: ['config', '-z', '--global', '--get-urlmatch', 'credential'] },
    { name: 'an ssh URL', args: ['config', '-z', '--global', '--get-urlmatch', 'credential', 'ssh://h/r'] },
    { name: 'an http URL', args: ['config', '-z', '--global', '--get-urlmatch', 'credential', 'http://h/r'] },
    { name: 'a -prefixed URL', args: ['config', '-z', '--global', '--get-urlmatch', 'credential', '-https://x'] },
    { name: 'a set', args: ['config', '--global', 'credential.helper', 'evil'] },
    { name: '--list', args: ['config', '--list'] },
  ])('rejects a config with $name', ({ args }) => {
    expect(validateGitArgs(args).ok).toBe(false);
  });
});

describe('the credential command (ADR-0044 clause 1)', () => {
  it('accepts credential fill', () => {
    expect(validateGitArgs(['credential', 'fill'])).toEqual({ ok: true });
  });

  it.each([
    { name: 'approve', args: ['credential', 'approve'] },
    { name: 'reject', args: ['credential', 'reject'] },
    { name: 'store', args: ['credential', 'store'] },
    { name: 'no subcommand', args: ['credential'] },
    { name: 'an extra argument', args: ['credential', 'fill', 'x'] },
    { name: 'a leading -c', args: ['-c', 'credential.helper=evil', 'credential', 'fill'] },
    { name: 'credential-store', args: ['credential-store', 'get'] },
  ])('rejects credential with $name', ({ args }) => {
    expect(validateGitArgs(args).ok).toBe(false);
  });
});

describe('the fast-forward (ADR-0009 clause 2, amended by ADR-0015 clause 1)', () => {
  const MERGE = ['merge', '--ff-only', '--quiet', '@{upstream}'];

  it('accepts exactly the one merge shape', () => {
    expect(FAST_FORWARD_ARGS).toEqual(MERGE);
    expect(validateGitArgs(MERGE)).toEqual({ ok: true });
  });

  it.each([
    { name: 'a bare merge', args: ['merge', '@{upstream}'] },
    { name: 'no --ff-only', args: ['merge', '--quiet', '@{upstream}'] },
    { name: '--no-ff', args: ['merge', '--no-ff', '--quiet', '@{upstream}'] },
    { name: '--no-ff after --ff-only', args: ['merge', '--ff-only', '--no-ff', '--quiet', '@{upstream}'] },
    { name: '--squash', args: ['merge', '--squash', '--quiet', '@{upstream}'] },
    { name: '--squash with --ff-only', args: ['merge', '--ff-only', '--squash', '--quiet', '@{upstream}'] },
    { name: '--ff instead of --ff-only', args: ['merge', '--ff', '--quiet', '@{upstream}'] },
    { name: 'reordered flags', args: ['merge', '--quiet', '--ff-only', '@{upstream}'] },
    { name: 'no --quiet', args: ['merge', '--ff-only', '@{upstream}'] },
    { name: 'ADR-0009 clause 2 as written', args: ['merge', '--ff-only', '--quiet', '--no-recurse-submodules', '@{upstream}'] },
    { name: '--recurse-submodules', args: ['merge', '--ff-only', '--quiet', '--recurse-submodules', '@{upstream}'] },
    { name: 'no ref', args: ['merge', '--ff-only', '--quiet'] },
    { name: 'a named ref', args: ['merge', '--ff-only', '--quiet', 'origin/main'] },
    { name: 'the short @{u}', args: ['merge', '--ff-only', '--quiet', '@{u}'] },
    { name: 'FETCH_HEAD', args: ['merge', '--ff-only', '--quiet', 'FETCH_HEAD'] },
    { name: 'a second ref', args: [...MERGE, 'origin/other'] },
    { name: 'an extra flag', args: [...MERGE, '--autostash'] },
    { name: 'a strategy', args: ['merge', '--ff-only', '--quiet', '-s', 'ours', '@{upstream}'] },
    { name: 'a trailing -c', args: [...MERGE, '-c', 'core.hooksPath=evil'] },
    { name: 'a leading -c', args: ['-c', 'core.hooksPath=evil', ...MERGE] },
    { name: '--no-verify-signatures', args: ['merge', '--ff-only', '--quiet', '--no-verify-signatures', '@{upstream}'] },
    { name: 'pull', args: ['pull', '--ff-only', '--quiet', '--no-recurse-submodules'] },
    { name: 'pull with the merge flags', args: ['pull', ...MERGE.slice(1)] },
    { name: 'rebase', args: ['rebase', '@{upstream}'] },
    { name: 'rebase with the merge flags', args: ['rebase', ...MERGE.slice(1)] },
    { name: 'stash', args: ['stash'] },
    { name: 'reset to the upstream', args: ['reset', '--hard', '@{upstream}'] },
    { name: 'push', args: ['push'] },
  ])('rejects $name', ({ args }) => {
    expect(validateGitArgs(args).ok).toBe(false);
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
