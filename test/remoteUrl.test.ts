import { describe, expect, it } from 'vitest';
import {
  httpsOnly,
  normalizeRemoteUrl,
  toHostListUrl,
  stripCredentials,
  toHostedRepo,
  toIssuesListUrl,
  toPullRequestsListUrl,
  toWebPageUrl,
  type HostedRepo,
} from '../src/main/git/remoteUrl';

// Every secret in the rows below contains one of these.
const SECRET = /hunter2|hunt|ghp_|deploy|user:/;

const stripRows: [string, string, string | null][] = [
  ['scheme URL', 'https://user:hunter2@github.com/acme/x.git', 'https://github.com/acme/x.git'],
  ['scheme-less URL with a path', 'user:hunter2@github.com/acme/x', 'github.com/acme/x'],
  ['scp-style remote', 'deploy:hunter2@github.com:acme/x.git', 'github.com:acme/x.git'],
  ['password with an unencoded @', 'https://user:hunt@er2@github.com/acme/x', 'https://github.com/acme/x'],
  ['scheme-less password with an unencoded @', 'user:hunt@er2@github.com/acme/x', 'github.com/acme/x'],
  ['unparseable value with an @', 'https://user:hunt/er2@github.com/acme/x', null],
  ['@ with no host after it', 'user:hunter2@', null],
  ['literal git@ login', 'git@github.com:acme/x.git', 'git@github.com:acme/x.git'],
  ['ssh URL with a git@ login', 'ssh://git@github.com/acme/x.git', 'ssh://git@github.com/acme/x.git'],
  ['ssh URL with a password', 'ssh://deploy:hunter2@github.com/acme/x.git', 'ssh://github.com/acme/x.git'],
  ['token in the query string', 'https://github.com/acme/x.git?access_token=hunter2', 'https://github.com/acme/x.git'],
  ['token in the fragment', 'https://github.com/acme/x.git#token=hunter2', 'https://github.com/acme/x.git'],
  ['scheme-less query token', 'github.com/acme/x?private_token=hunter2', 'github.com/acme/x'],
  ['query token after a host only', 'https://github.com?token=hunter2', 'https://github.com'],
  ['userinfo and query token', 'https://user:hunter2@github.com/acme/x?t=hunter2#hunter2', 'https://github.com/acme/x'],
  ['git@ login with a query token', 'git@github.com:acme/x.git?token=hunter2', 'git@github.com:acme/x.git'],
  ['query token holding an @', 'https://github.com/acme/x?token=hunt@er2', null],
  ['password holding a ?', 'https://user:hunt?er2@github.com/acme/x', null],
  ['absolute local path with a #', '/home/u/src/c#tools', '/home/u/src/c#tools'],
  ['relative local path with a ?', '../src/what?.git', '../src/what?.git'],
  ['home-relative local path with a #', '~/src/c#tools', '~/src/c#tools'],
  ['Windows local path with a #', 'C:\\src\\c#tools', 'C:\\src\\c#tools'],
  ['file URL with a #', 'file:///home/u/src/c#tools', 'file:///home/u/src/c#tools'],
  ['UNC local path with a #', '\\\\server\\share\\c#tools', '\\\\server\\share\\c#tools'],
  ['absolute local path with an @', '/home/u/src/me@work/x#1', '/home/u/src/me@work/x#1'],
  ['relative local path with an @ and a ?', '../me@work/what?.git', '../me@work/what?.git'],
];

describe('stripCredentials', () => {
  it.each(stripRows)('strips credentials from a %s', (_form, input, expected) => {
    expect(stripCredentials(input)).toBe(expected);
  });

  it('never returns a secret from a credential-bearing row', () => {
    for (const [, input] of stripRows) {
      // Local paths come back unchanged by design and hold no secrets.
      if (/^[/\\~.]|^[a-z]:\\|^file:/i.test(input)) continue;
      expect(stripCredentials(input) ?? '').not.toMatch(SECRET);
    }
  });

  // Known limitation: a bare relative path looks like a scheme-less host/path,
  // so the URL rules apply. They drop everything from a `#` or `?` onward, and
  // drop everything up to an `@` as credentials. If this test starts failing,
  // stripCredentials now keeps such paths; update the comment in remoteUrl.ts.
  it.each([
    ['a #', 'src/c#tools', 'src/c'],
    ['a ?', 'src/what?.git', 'src/what'],
    ['an @', 'me@work/x', 'work/x'],
  ])('treats a bare relative path with %s as a URL', (_char, input, expected) => {
    expect(stripCredentials(input)).toBe(expected);
  });
});

describe('normalizeRemoteUrl', () => {
  it.each([
    ['https', 'https://github.com/acme/x'],
    ['https with .git', 'https://github.com/acme/x.git'],
    ['https with a trailing slash', 'https://github.com/acme/x/'],
    ['https with .git and a trailing slash', 'https://github.com/acme/x.git/'],
    ['https with a mixed-case host', 'https://GitHub.COM/acme/x.git'],
    ['https with a port', 'https://github.com:443/acme/x.git'],
    ['https with a token', 'https://ghp_abc123@github.com/acme/x.git'],
    ['https with a password', 'https://user:hunter2@github.com/acme/x.git'],
    ['https with a password holding an @', 'https://user:hunt@er2@GITHUB.com/acme/x'],
    ['https with a query token', 'https://github.com/acme/x.git?access_token=hunter2'],
    ['https with a git@ login', 'https://git@github.com/acme/x.git'],
    ['ssh://', 'ssh://github.com/acme/x.git'],
    ['ssh:// with a git@ login', 'ssh://git@github.com/acme/x.git'],
    ['ssh:// with a port', 'ssh://git@github.com:22/acme/x.git'],
    ['ssh:// with a mixed-case host and trailing slash', 'ssh://git@GitHub.com/acme/x/'],
    ['ssh:// with a password', 'ssh://deploy:hunter2@github.com/acme/x.git'],
    ['scp-style', 'git@github.com:acme/x.git'],
    ['scp-style without .git', 'git@github.com:acme/x'],
    ['scp-style with a mixed-case host', 'git@GITHUB.COM:acme/x.git'],
    ['scp-style with a trailing slash', 'git@github.com:acme/x/'],
    ['scp-style with a password', 'deploy:hunter2@github.com:acme/x.git'],
    ['scp-style with no user', 'github.com:acme/x.git'],
  ])('maps the %s form to the canonical key', (_form, input) => {
    const key = normalizeRemoteUrl(input);
    expect(key).toBe('github.com/acme/x');
    expect(key).not.toMatch(SECRET);
  });

  it('keeps path case, since many hosts treat paths as case-sensitive', () => {
    expect(normalizeRemoteUrl('https://GitHub.com/Acme/X.git')).toBe('github.com/Acme/X');
  });

  it('keeps a self-hosted path with more than two parts', () => {
    expect(normalizeRemoteUrl('git@gitlab.example.com:group/sub/x.git')).toBe(
      'gitlab.example.com/group/sub/x',
    );
    expect(normalizeRemoteUrl('ssh://git@gitlab.example.com:2222/group/sub/x.git')).toBe(
      'gitlab.example.com/group/sub/x',
    );
  });

  it.each([
    ['a local path', '/srv/git/x.git', '/srv/git/x.git'],
    ['a file URL', 'file:///srv/git/x.git', 'file:///srv/git/x.git'],
    ['an http URL', 'http://user:hunter2@example.com/x.git', 'http://example.com/x.git'],
    ['a git:// URL', 'git://example.com/x.git', 'git://example.com/x.git'],
    ['a scheme-less host/path', 'example.com/x.git', 'example.com/x.git'],
    // These match a known form, but their path canonicalizes to empty.
    ['an https URL with no path', 'https://github.com/', 'https://github.com/'],
    ['an https URL with only .git', 'https://github.com/.git/', 'https://github.com/.git/'],
    ['an https URL with credentials and no path', 'https://u:hunter2@github.com/', 'https://github.com/'],
    ['an ssh:// URL with no path', 'ssh://git@github.com/', 'ssh://git@github.com/'],
    ['an ssh:// URL with a port and no path', 'ssh://git@github.com:2222/', 'ssh://git@github.com:2222/'],
    ['an scp URL with only .git', 'git@github.com:.git', 'git@github.com:.git'],
    ['an scp URL with only a slash', 'git@github.com:/', 'git@github.com:/'],
  ])('returns %s as stripCredentials does', (_form, input, expected) => {
    expect(normalizeRemoteUrl(input)).toBe(expected);
  });

  it('returns null when stripCredentials does', () => {
    expect(normalizeRemoteUrl('https://user:hunt/er2@github.com/acme/x')).toBeNull();
  });
});

const webPageRows: [string, string, string][] = [
  ['https with .git', 'https://github.com/o/r.git', 'https://github.com/o/r'],
  ['http', 'http://example.org/o/r', 'https://example.org/o/r'],
  ['ssh:// with a user and port', 'ssh://git@github.com:22/o/r.git', 'https://github.com/o/r'],
  ['scp-style with a nested path', 'git@gitlab.com:g/sub/r.git', 'https://gitlab.com/g/sub/r'],
  ['https with a user and token', 'https://user:tok@github.com/o/r', 'https://github.com/o/r'],
  ['https with a password holding an @', 'https://user:hunt@er2@github.com/o/r', 'https://github.com/o/r'],
  ['https with a port', 'https://github.com:443/o/r', 'https://github.com/o/r'],
  ['https with an empty port', 'https://github.com:/o/r', 'https://github.com/o/r'],
  ['an upper-case scheme and host', 'HTTPS://GitHub.COM/Acme/App', 'https://github.com/Acme/App'],
  ['scp-style with an upper-case host', 'git@GITLAB.com:g/r', 'https://gitlab.com/g/r'],
  ['scp-style with no user', 'github.com:o/r.git', 'https://github.com/o/r'],
  ['scp-style with an absolute path', 'git@git.example.org:/srv/r.git', 'https://git.example.org/srv/r'],
  ['ssh:// with no user', 'ssh://example.org/o/r', 'https://example.org/o/r'],
  ['a host with digits and hyphens', 'https://git-1.a2.example/o/r', 'https://git-1.a2.example/o/r'],
  ['a 63-character label', `https://${'a'.repeat(63)}.com/o/r`, `https://${'a'.repeat(63)}.com/o/r`],
  ['a path ending in .git twice', 'https://github.com/o/r.git.git', 'https://github.com/o/r'],
  ['a .git that does not end the path', 'https://github.com/o.git/r.github', 'https://github.com/o.git/r.github'],
];

const noWebPageRows: [string, string][] = [
  ['a file URL', 'file:///tmp/r'],
  ['an ext:: remote', 'ext::sh -c x'],
  ['an ext:: remote with no space', 'ext::sh'],
  ['an absolute local path', '/Users/me/r'],
  ['a relative local path', '../r'],
  ['a local path with a colon after a slash', 'dir/sub:r'],
  ['a git:// URL with no host', 'git:///r'],
  ['a git:// URL with a host', 'git://github.com/o/r'],
  ['a .. segment', 'https://github.com/o/../r'],
  ['a . segment', 'https://github.com/o/./r'],
  ['an empty segment', 'https://github.com/o//r'],
  ['a trailing slash', 'https://github.com/o/r/'],
  ['a path that is only .git', 'https://github.com/o/.git'],
  ['no path', 'https://github.com'],
  ['only a slash for a path', 'https://github.com/'],
  ['an scp-style remote with an empty path', 'git@github.com:'],
  ['localhost', 'https://localhost/o/r'],
  ['an IPv4 host', 'https://127.0.0.1/o/r'],
  ['a hex IPv4 host', 'https://0x7f.1/o/r'],
  ['an IPv6 host', 'https://[::1]/o/r'],
  ['an scp-style IPv6 host', 'git@[::1]:o/r'],
  ['a single-label scp-style host', 'git@server:o/r'],
  ['a label starting with -', 'https://-a.com/o/r'],
  ['a label ending with -', 'https://a-.com/o/r'],
  ['a 64-character label', `https://${'a'.repeat(64)}.com/o/r`],
  ['an empty label', 'https://github..com/o/r'],
  ['a trailing dot on the host', 'https://github.com./o/r'],
  ['an underscore in the host', 'https://git_hub.com/o/r'],
  ['a non-ASCII host', 'https://gіthub.com/o/r'],
  ['a non-numeric port', 'https://github.com:x/o/r'],
  ['userinfo holding a /', 'https://user:pa/ss@github.com/o/r'],
  ['an @ in the path', 'https://a.example.com:1/ss@github.com/o/r'],
  ['a backslash in the path', 'https://github.com/o\\..\\r'],
  ['a query', 'https://github.com/o/r?token=x'],
  ['a fragment', 'https://github.com/o/r#x'],
  ['a space', 'https://github.com/o/r x'],
  ['a tab', 'https://github.com/o/\tr'],
  ['a newline', 'git@github.com:o/r\n'],
  ['a \\x01 control character', 'https://github.com/o/\x01r'],
  ['a DEL control character', 'https://github.com/o/\x7fr'],
  ['a % escape', 'https://github.com/o/%2e%2e/r'],
  ['a bare %', 'git@github.com:o/r%'],
  ['an empty string', ''],
];

describe('toWebPageUrl', () => {
  it.each(webPageRows)('maps %s', (_shape, input, expected) => {
    expect(toWebPageUrl(input)).toBe(expected);
  });

  it.each(noWebPageRows)('returns null for %s', (_shape, input) => {
    expect(toWebPageUrl(input)).toBeNull();
  });

  it.each(webPageRows)('returns a credential-free https URL for %s', (_shape, input) => {
    const url = toWebPageUrl(input)!;
    expect(url.startsWith('https://')).toBe(true);
    const rest = url.slice('https://'.length);
    const host = rest.slice(0, rest.indexOf('/'));
    expect(host).toBe(host.toLowerCase());
    expect(url).not.toMatch(/[@?#%\s]/);
    expect(host).not.toContain(':');
    expect(url).not.toMatch(/\.git$/);
    expect(url).not.toMatch(/tok|hunt|user/);
  });
});

describe('toHostedRepo', () => {
  it.each<[string, string, HostedRepo]>([
    ['a github.com scp remote', 'git@github.com:acme/app.git', { host: 'github.com', path: 'acme/app' }],
    ['a github.com https remote with a token', 'https://x:tok@GitHub.com/acme/app', { host: 'github.com', path: 'acme/app' }],
    ['a gitlab.com two-segment path', 'https://gitlab.com/g/r.git', { host: 'gitlab.com', path: 'g/r' }],
    ['a gitlab.com nested path', 'git@gitlab.com:g/sub/r.git', { host: 'gitlab.com', path: 'g/sub/r' }],
    ['segments with . _ and -', 'https://github.com/a.b_c-d/r.e_f-g', { host: 'github.com', path: 'a.b_c-d/r.e_f-g' }],
  ])('returns %s', (_shape, input, expected) => {
    expect(toHostedRepo(input)).toEqual(expected);
  });

  it.each([
    ['a three-segment github.com path', 'https://github.com/o/r/x'],
    ['a one-segment github.com path', 'https://github.com/o'],
    ['a one-segment gitlab.com path', 'https://gitlab.com/g'],
    ['a self-hosted host', 'git@gitlab.example.com:g/r.git'],
    ['a subdomain of github.com', 'https://www.github.com/o/r'],
    ['a segment holding +', 'https://github.com/o/r+x'],
    ['a non-ASCII segment', 'https://gitlab.com/g/ré'],
    ['a remote with no web page', 'https://github.com/o/../r'],
    ["a gitlab.com path holding GitLab's reserved - segment", 'https://gitlab.com/g/-/r'],
  ])('returns null for %s', (_shape, input) => {
    expect(toHostedRepo(input)).toBeNull();
  });
});

describe('list URLs', () => {
  it.each<[HostedRepo, string, string]>([
    [{ host: 'github.com', path: 'o/r' }, 'https://github.com/o/r/issues', 'https://github.com/o/r/pulls'],
    [
      { host: 'gitlab.com', path: 'g/sub/r' },
      'https://gitlab.com/g/sub/r/-/issues',
      'https://gitlab.com/g/sub/r/-/merge_requests',
    ],
  ])('builds the issue and pull request lists for %o', (repo, issues, pulls) => {
    expect(toIssuesListUrl(repo)).toBe(issues);
    expect(toPullRequestsListUrl(repo)).toBe(pulls);
  });

  it.each<[string, string, string | null, string | null]>([
    ['a github.com remote', 'git@github.com:o/r.git', 'https://github.com/o/r/issues', 'https://github.com/o/r/pulls'],
    [
      'a gitlab.com remote',
      'git@gitlab.com:g/sub/r.git',
      'https://gitlab.com/g/sub/r/-/issues',
      'https://gitlab.com/g/sub/r/-/merge_requests',
    ],
    ['a self-hosted remote', 'git@git.example.com:o/r.git', null, null],
    ['a local remote', 'file:///x', null, null],
  ])('toHostListUrl maps %s', (_shape, remote, issues, pulls) => {
    expect(toHostListUrl(remote, 'issues')).toBe(issues);
    expect(toHostListUrl(remote, 'pulls')).toBe(pulls);
  });
});

describe('httpsOnly', () => {
  it.each([
    ['https://github.com/o/r', 'https://github.com/o/r'],
    ['HTTPS://GitHub.com/o/r', 'https://github.com/o/r'],
  ])('passes the https URL %s as %s', (input, expected) => {
    expect(httpsOnly(input)).toBe(expected);
  });

  it.each(['http://x', 'javascript:x', 'file:///x', 'mailto:a@b.c', 'not a url', ''])('refuses %j', (input) => {
    expect(httpsOnly(input)).toBeNull();
  });
});
