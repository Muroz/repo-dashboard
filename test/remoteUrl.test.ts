import { describe, expect, it } from 'vitest';
import { normalizeRemoteUrl, stripCredentials } from '../src/main/git/remoteUrl';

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
