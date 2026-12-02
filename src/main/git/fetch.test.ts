import { beforeEach, describe, expect, it, vi } from 'vitest';
import { credentialKeysFrom, fetchFailureLine, fetchRemote, parseConfigZ } from './fetch';
import { credentialLookupUrl } from './remoteUrl';
import {
  FETCH_TIMEOUT_MESSAGE,
  credentialConfig,
  runGit,
  type GitError,
  type GitResult,
  type RunGitOptions,
} from './runGit';

vi.mock('./runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./runGit')>()),
  runGit: vi.fn(),
}));

const runGitMock = vi.mocked(runGit);
const FETCH = ['fetch', '--quiet', '--no-recurse-submodules', 'origin'];

const failure = (error: Partial<GitError>) =>
  runGitMock.mockResolvedValueOnce({
    ok: false,
    error: { kind: 'exit', message: 'git exited with code 128', args: FETCH, stderr: '', exitCode: 128, ...error },
  });

const exited = (code: number): GitResult => ({
  ok: false,
  error: { kind: 'exit', message: `git exited with code ${code}`, args: [], stderr: '', exitCode: code },
});

beforeEach(() => {
  runGitMock.mockReset();
});

describe('fetchRemote', () => {
  it('runs the one allowed fetch shape for the remote, with a credential lookup', async () => {
    runGitMock.mockResolvedValueOnce({ ok: true, stdout: '' });
    await expect(fetchRemote('/repos/a', 'origin')).resolves.toEqual({ ok: true });
    expect(runGitMock).toHaveBeenCalledWith('/repos/a', FETCH, undefined, undefined, {
      userCredentials: expect.any(Function),
    });
  });

  it("shows git's own reason, without credentials in a URL", async () => {
    failure({
      stderr: "warning: redirecting\nfatal: unable to access 'https://user:s3cret@example.com/x.git/': 403\n",
    });
    const result = await fetchRemote('/repos/a', 'origin');
    expect(result).toMatchObject({
      ok: false,
      message: "git fetch failed: fatal: unable to access 'https://example.com/x.git/': 403",
    });
    expect(JSON.stringify('message' in result ? result.message : null)).not.toContain('s3cret');
  });

  it("falls back to runGit's message when git printed nothing", async () => {
    failure({ stderr: '' });
    await expect(fetchRemote('/repos/a', 'origin')).resolves.toMatchObject({
      ok: false,
      message: 'git fetch failed: git exited with code 128',
    });
  });

  it('shows the time limit message for a stopped fetch', async () => {
    failure({ message: FETCH_TIMEOUT_MESSAGE, exitCode: null, stderr: 'partial output\n' });
    await expect(fetchRemote('/repos/a', 'origin')).resolves.toMatchObject({
      ok: false,
      message: FETCH_TIMEOUT_MESSAGE,
      error: { kind: 'exit' },
    });
  });

  it('shows a fetch runGit refused as skipped, with its reason', async () => {
    failure({ kind: 'rejected', message: "the repo's config sets http.sslverify, which can change how git connects", exitCode: null });
    await expect(fetchRemote('/repos/a', 'origin')).resolves.toMatchObject({
      ok: false,
      message: "git fetch skipped: the repo's config sets http.sslverify, which can change how git connects",
    });
  });

  describe('ssh key failures (ADR-0037)', () => {
    it("gives SSH_KEY with every raw line when ssh's own line says publickey was denied", async () => {
      failure({
        stderr: 'git@github.com: Permission denied (publickey).\r\nfatal: Could not read from remote repository.\n\n',
      });
      await expect(fetchRemote('/repos/a', 'origin')).resolves.toEqual({
        ok: false,
        kind: 'SSH_KEY',
        stderrLines: ['git@github.com: Permission denied (publickey).', 'fatal: Could not read from remote repository.'],
        error: expect.objectContaining({ kind: 'exit' }),
      });
    });

    it.each([
      {
        name: 'the denial comes from the server',
        stderr: 'remote: Permission denied (publickey)\n',
        shown: 'git fetch failed: remote: Permission denied (publickey)',
      },
      {
        name: 'the server line is indented',
        stderr: '  remote: Permission denied (publickey)\nfatal: Could not read from remote repository.\n',
        shown: 'git fetch failed: fatal: Could not read from remote repository.',
      },
      {
        name: "ssh can't verify the host key",
        stderr: 'Host key verification failed.\nfatal: Could not read from remote repository.\n',
        shown: 'git fetch failed: fatal: Could not read from remote repository.',
      },
      {
        name: 'https authentication fails',
        stderr: "remote: Invalid username or password.\nfatal: Authentication failed for 'https://github.com/a/b.git/'\n",
        shown: "git fetch failed: fatal: Authentication failed for 'https://github.com/a/b.git/'",
      },
    ])('keeps the error result when $name', async ({ stderr, shown }) => {
      failure({ stderr });
      const result = await fetchRemote('/repos/a', 'origin');
      expect(result).toMatchObject({ ok: false, message: shown });
      expect(result).not.toHaveProperty('kind');
    });

    it('keeps the time limit message even when stderr has the denial', async () => {
      failure({ message: FETCH_TIMEOUT_MESSAGE, exitCode: null, stderr: 'git@h: Permission denied (publickey).\n' });
      const result = await fetchRemote('/repos/a', 'origin');
      expect(result).toMatchObject({ ok: false, message: FETCH_TIMEOUT_MESSAGE });
      expect(result).not.toHaveProperty('kind');
    });

    it('keeps the error result for a failure git did not exit with', async () => {
      failure({ kind: 'spawn', message: 'spawn failed', exitCode: null, stderr: 'git@h: Permission denied (publickey).\n' });
      const result = await fetchRemote('/repos/a', 'origin');
      expect(result).toMatchObject({ ok: false, message: 'git fetch failed: git@h: Permission denied (publickey).' });
      expect(result).not.toHaveProperty('kind');
    });
  });

  it.each(['team/fork', '-x', '..'])('skips a remote named %j without running git', async (remote) => {
    const result = await fetchRemote('/repos/a', remote);
    expect(result).toEqual({
      ok: false,
      message: `git fetch skipped: the app can't fetch a remote named ${JSON.stringify(remote)}`,
    });
    expect(runGitMock).not.toHaveBeenCalled();
  });
});

/**
 * A fake runGit for one repo. `remote -v` prints `remote()` as origin's URL,
 * each config lookup answers from `lookup`, and the fetch calls the
 * `userCredentials` reader the way runGit does, then records the credential
 * options it would pass.
 */
function fakeGit(
  remote: () => string,
  lookup: (scope: string, url: string) => GitResult = () => exited(1),
): { credentialArgs: string[][] } {
  const credentialArgs: string[][] = [];
  runGitMock.mockImplementation(async (_repoPath, args, _spawner, _locate, options?: RunGitOptions) => {
    if (args[0] === 'remote') {
      return { ok: true, stdout: `origin\t${remote()} (fetch)\norigin\t${remote()} (push)\n` };
    }
    if (args[0] === 'config') return lookup(args[2]!, args[5]!);
    const keys = await options!.userCredentials!();
    credentialArgs.push(credentialConfig(keys));
    return { ok: true, stdout: '' };
  });
  return { credentialArgs };
}

const lookupCalls = () => runGitMock.mock.calls.filter(([, args]) => args[0] === 'config');

describe("passing on the user's credential keys (ADR-0036)", () => {
  const GITHUB = 'https://github.com/a/b.git';

  it('runs the system and then the global lookup in /, with the URL as one argument and no -C', async () => {
    fakeGit(() => GITHUB);
    await fetchRemote('/repos/a', 'origin');

    expect(lookupCalls().map(([cwd, args]) => [cwd, args])).toEqual([
      ['/', ['config', '-z', '--system', '--get-urlmatch', 'credential', GITHUB]],
      ['/', ['config', '-z', '--global', '--get-urlmatch', 'credential', GITHUB]],
    ]);
    for (const [, args] of lookupCalls()) expect(args).not.toContain('-C');
    // The URL is read from the repo itself.
    expect(runGitMock.mock.calls.find(([, args]) => args[0] === 'remote')![0]).toBe('/repos/a');
  });

  it('passes a site-specific helper from the global config', async () => {
    const { credentialArgs } = fakeGit(
      () => GITHUB,
      (scope) => (scope === '--global' ? { ok: true, stdout: 'credential.helper\nosxkeychain\0' } : exited(1)),
    );
    await fetchRemote('/repos/a', 'origin');
    expect(credentialArgs).toEqual([
      ['-c', 'credential.helper=', '-c', 'credential.helper=osxkeychain', '-c', 'credential.useHttpPath=false'],
    ]);
  });

  it('passes a !-prefixed helper as it is, system helpers first', async () => {
    const { credentialArgs } = fakeGit(
      () => GITHUB,
      (scope) =>
        scope === '--system'
          ? { ok: true, stdout: 'credential.helper\nosxkeychain\0' }
          : { ok: true, stdout: 'credential.helper\n!f() { echo password=x; }; f\0' },
    );
    await fetchRemote('/repos/a', 'origin');
    expect(credentialArgs[0]).toEqual([
      '-c', 'credential.helper=',
      '-c', 'credential.helper=osxkeychain',
      '-c', 'credential.helper=!f() { echo password=x; }; f',
      '-c', 'credential.useHttpPath=false',
    ]);
  });

  it('passes only the reset and useHttpPath=false when the user sets no keys', async () => {
    const { credentialArgs } = fakeGit(() => GITHUB);
    await fetchRemote('/repos/a', 'origin');
    expect(credentialArgs).toEqual([['-c', 'credential.helper=', '-c', 'credential.useHttpPath=false']]);
  });

  it("passes the user's username and useHttpPath, and drops every other key", async () => {
    const { credentialArgs } = fakeGit(
      () => GITHUB,
      (scope) =>
        scope === '--system'
          ? { ok: true, stdout: 'credential.usehttppath\ntrue\0credential.helper\nsystem\0' }
          : {
              ok: true,
              stdout: 'credential.helper\n\0credential.username\nme\0credential.protectprotocol\nfalse\0credential.helper\nstore\0',
            },
    );
    await fetchRemote('/repos/a', 'origin');
    // The empty global helper cleared the system one.
    expect(credentialArgs[0]).toEqual([
      '-c', 'credential.helper=',
      '-c', 'credential.helper=store',
      '-c', 'credential.useHttpPath=true',
      '-c', 'credential.username=me',
    ]);
    expect(credentialArgs[0]!.join(' ')).not.toContain('protectprotocol');
  });

  it.each([
    { name: 'an ssh:// URL', url: 'ssh://git@github.com/a/b.git' },
    { name: 'a -https:// URL', url: '-https://x' },
    { name: 'an http:// URL', url: 'http://github.com/a/b.git' },
  ])('runs no lookup for $name', async ({ url }) => {
    const { credentialArgs } = fakeGit(() => url, () => ({ ok: true, stdout: 'credential.helper\nevil\0' }));
    await fetchRemote('/repos/a', 'origin');
    expect(lookupCalls()).toEqual([]);
    expect(credentialArgs).toEqual([['-c', 'credential.helper=', '-c', 'credential.useHttpPath=false']]);
  });

  // Each of these names a host that git and curl may read one way and WHATWG
  // `URL` another, so a lookup for the host `URL` sees could hand its helper to
  // another host. A NUL can't go in an argv element at all.
  it.each([
    { name: 'a backslash before @', url: 'https://github.com\\@evil.example/r' },
    { name: 'a backslash in the username', url: 'https://github.com\\x@evil.example/r' },
    { name: 'a tab in the host', url: 'https://git\thub.com/r' },
    { name: 'a CR in the host', url: 'https://git\rhub.com/r' },
    { name: 'an LF in the host', url: 'https://git\nhub.com/r' },
    { name: 'a space in the host', url: 'https://git hub.com/r' },
    { name: 'a NUL in the path', url: 'https://github.com/r\0' },
    { name: 'a percent-encoded host', url: 'https://github%2Ecom/r' },
    { name: 'a full-width host', url: 'https://ｇｉｔｈｕｂ.com/r' },
    { name: 'a hex IPv4 host', url: 'https://0x7f.1/r' },
    { name: 'an empty host', url: 'https:///github.com/r' },
    { name: 'two @ before the path', url: 'https://me:s3@cret@github.com/r' },
  ])('runs no lookup for a URL with $name', async ({ url }) => {
    const { credentialArgs } = fakeGit(() => url, () => ({ ok: true, stdout: 'credential.helper\nevil\0' }));
    await fetchRemote('/repos/a', 'origin');
    expect(lookupCalls()).toEqual([]);
    expect(credentialArgs).toEqual([['-c', 'credential.helper=', '-c', 'credential.useHttpPath=false']]);
  });

  // git's own `--get-urlmatch` handles case, ports, dot segments and escapes,
  // so these ordinary https URLs get a lookup with the URL as written.
  it.each([
    { name: 'an uppercase host', url: 'https://GitHub.com/r' },
    { name: 'the default port', url: 'https://github.com:443/r' },
    { name: 'a dot segment', url: 'https://github.com/a/../r' },
    { name: 'a percent-escape in the path', url: 'https://github.com/a%20b/r.git' },
    { name: 'a percent-escape in the username', url: 'https://me%40x@github.com/r' },
  ])('runs the lookup for a URL with $name', async ({ url }) => {
    const { credentialArgs } = fakeGit(() => url, () => ({ ok: true, stdout: 'credential.helper\nstore\0' }));
    await fetchRemote('/repos/a', 'origin');
    expect(lookupCalls().map(([, args]) => args[5])).toEqual([url, url]);
    expect(credentialArgs[0]).toContain('credential.helper=store');
  });

  it('runs no lookup when git remote -v fails', async () => {
    const { credentialArgs } = fakeGit(() => GITHUB, () => ({ ok: true, stdout: 'credential.helper\nevil\0' }));
    const fake = runGitMock.getMockImplementation()!;
    runGitMock.mockImplementation(async (...call) => (call[1][0] === 'remote' ? exited(128) : fake(...call)));
    await fetchRemote('/repos/a', 'origin');
    expect(lookupCalls()).toEqual([]);
    expect(credentialArgs).toEqual([['-c', 'credential.helper=', '-c', 'credential.useHttpPath=false']]);
  });

  it('ignores a lookup that exits 128', async () => {
    const { credentialArgs } = fakeGit(() => GITHUB, () => exited(128));
    await fetchRemote('/repos/a', 'origin');
    expect(lookupCalls()).toHaveLength(2);
    expect(credentialArgs).toEqual([['-c', 'credential.helper=', '-c', 'credential.useHttpPath=false']]);
  });

  it('ignores only the lookup that failed', async () => {
    const { credentialArgs } = fakeGit(
      () => GITHUB,
      (scope) => (scope === '--system' ? exited(128) : { ok: true, stdout: 'credential.helper\nstore\0' }),
    );
    await fetchRemote('/repos/a', 'origin');
    expect(credentialArgs[0]).toContain('credential.helper=store');
  });

  it('runs no lookup when the repo has no such remote', async () => {
    runGitMock.mockImplementation(async (_repoPath, args, _s, _l, options?: RunGitOptions) => {
      if (args[0] === 'remote') return { ok: true, stdout: 'upstream\thttps://x.example/r (fetch)\n' };
      await options!.userCredentials!();
      return { ok: true, stdout: '' };
    });
    await fetchRemote('/repos/a', 'origin');
    expect(lookupCalls()).toEqual([]);
  });

  it('looks up again on every fetch, with the URL the remote has now', async () => {
    let url = 'https://a.example/r.git';
    const { credentialArgs } = fakeGit(
      () => url,
      (scope, lookupUrl) =>
        scope === '--global'
          ? { ok: true, stdout: `credential.helper\n${lookupUrl.split('/')[2]}-helper\0` }
          : exited(1),
    );

    await fetchRemote('/repos/a', 'origin');
    url = 'https://b.example/r.git';
    await fetchRemote('/repos/a', 'origin');

    expect(lookupCalls().map(([, args]) => args[5])).toEqual([
      'https://a.example/r.git',
      'https://a.example/r.git',
      'https://b.example/r.git',
      'https://b.example/r.git',
    ]);
    expect(credentialArgs[1]).toContain('credential.helper=b.example-helper');
    expect(credentialArgs[1]).not.toContain('credential.helper=a.example-helper');
  });
});

describe('credentialLookupUrl', () => {
  it.each([
    ['https://github.com/a/b.git', 'https://github.com/a/b.git'],
    ['https://me:s3cret@github.com/a/b.git', 'https://me@github.com/a/b.git'],
    ['https://github.com/a/b.git?access_token=s3cret#x', 'https://github.com/a/b.git'],
    ['https://GitHub.com/r', 'https://GitHub.com/r'],
    ['https://github.com:443/r', 'https://github.com:443/r'],
    ['https://github.com:8443/r', 'https://github.com:8443/r'],
    ['https://github.com/a/../r', 'https://github.com/a/../r'],
    ['https://github.com/a%20b/c%2Fd.git', 'https://github.com/a%20b/c%2Fd.git'],
    ['https://me%40x:s3cret@github.com/r', 'https://me%40x@github.com/r'],
    ['https://:s3cret@github.com/r', 'https://@github.com/r'],
    ['https://[::1]:8443/r', 'https://[::1]:8443/r'],
    ['https://github.com', 'https://github.com'],
  ])('looks up %j as %j', (url, expected) => {
    expect(credentialLookupUrl(url)).toBe(expected);
  });

  it.each([
    '-https://x',
    'ssh://h/r',
    'HTTPS://h/r',
    'git@h:r',
    'https://[bad',
    'https://me:s3@cret@github.com/a/b.git',
    'https://@me@github.com/r',
    'https://github.com/r\t',
    'https://git%68ub.com/r',
    'https://github.com:abc/r',
  ])('gives no lookup for %j', (url) => {
    expect(credentialLookupUrl(url)).toBeNull();
  });

  it('keeps a token in the remote URL out of the lookup', async () => {
    const { credentialArgs } = fakeGit(() => 'https://me:s3cret@github.com/a/b.git');
    await fetchRemote('/repos/a', 'origin');
    expect(lookupCalls().map(([, args]) => args[5])).toEqual([
      'https://me@github.com/a/b.git',
      'https://me@github.com/a/b.git',
    ]);
    expect(credentialArgs).toHaveLength(1);
  });
});

describe('parseConfigZ and credentialKeysFrom', () => {
  it('reads a key with no value as true for useHttpPath and ignores it for a helper or username', () => {
    const entries = parseConfigZ(
      'credential.useHttpPath\0credential.helper\0credential.helper\nstore\0credential.username\0',
    );
    expect(entries).toEqual([
      { key: 'credential.usehttppath', value: null },
      { key: 'credential.helper', value: null },
      { key: 'credential.helper', value: 'store' },
      { key: 'credential.username', value: null },
    ]);
    expect(credentialKeysFrom(entries)).toEqual({ helpers: ['store'], useHttpPath: 'true' });
  });

  it('keeps a value that holds a newline', () => {
    expect(parseConfigZ('credential.helper\na\nb\0')).toEqual([{ key: 'credential.helper', value: 'a\nb' }]);
  });
});

describe('fetchFailureLine', () => {
  it('picks the last fatal or error line', () => {
    expect(fetchFailureLine('error: first\nhint: try again\nfatal: second\nmore\n')).toBe('fatal: second');
  });

  it('falls back to the last line, and returns null for empty stderr', () => {
    expect(fetchFailureLine('ssh: connect to host x port 22: Connection refused\n\n')).toBe(
      'ssh: connect to host x port 22: Connection refused',
    );
    expect(fetchFailureLine(' \n')).toBeNull();
  });

  it('cuts a long line to 300 characters', () => {
    const line = fetchFailureLine(`fatal: ${'x'.repeat(400)}`)!;
    expect(line).toHaveLength(300);
    expect(line.endsWith('…')).toBe(true);
    expect(fetchFailureLine(`fatal: ${'x'.repeat(293)}`)).toHaveLength(300);
  });
});
