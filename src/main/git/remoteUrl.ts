// The one module that parses remote URLs (ADR-0004 clause 7). A remote URL
// comes from a scanned repo's config and can carry a token, so every caller
// passes it through `stripCredentials` before it shows, stores or logs it, or
// through `toWebPageUrl` or `toHostedRepo` before a browser opens it.
//
// `normalizeRemoteUrl` builds the key the notes store uses to follow a moved
// repo (ADR-0004 clauses 4 and 5). Saved notes hold its output, so any change
// to what it returns orphans those notes. Treat its output as a stored format.

import type { HostListKind } from '../../shared/types';
import { isCredentialLookupUrl } from './allowlist';

// A remote URL can carry a token or password, and ADR-0004 clause 4 forbids
// storing one. The same rule covers `https://u:p@host/x`, the scheme-less
// `u:p@host/x` and scp-style `u:p@host:x`. Everything up to the last `@` is
// userinfo, because a password can hold an unencoded `@`. The check fails
// closed: when the userinfo holds a `/`, or no host follows the `@`, the code
// cannot tell userinfo from path, so it returns `null` rather than risk keeping
// a secret. A bare `git` user is an SSH login, not a secret, so it stays.
// A token can also ride in the query string or fragment, as in
// `https://host/x.git?access_token=...`. Git needs neither to name a repo, so
// the code drops both. It handles userinfo first: a `?` or `#` before the last
// `@` may be part of a password, so that case also returns `null`.
// A remote can also be a local path, such as `/home/u/src/c#tools`. Git reads
// `?`, `#` and `@` there as part of the path, so the code returns a local path
// unchanged, before any userinfo or query handling. It treats a value as a
// local path when it starts with `/`, `\`, `~`, `.`, a Windows drive such as
// `C:\`, or `file://`. A relative path such as `src/c#tools` looks the same as
// a scheme-less `host/path`, so it still goes through the URL rules.
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const HOST_AT_START = /^(?:\[[^\]\s]*\]|[^/:?#\s]+)(?:$|[/:?#])/;
const QUERY_OR_FRAGMENT = /[?#][\s\S]*$/;
const LOCAL_PATH = /^(?:[/\\~.]|[a-z]:[/\\]|file:\/\/)/i;

export function stripCredentials(value: string): string | null {
  if (LOCAL_PATH.test(value)) return value;
  let url = value;
  const at = value.lastIndexOf('@');
  if (at !== -1) {
    const scheme = SCHEME.exec(value)?.[0] ?? '';
    const userinfo = value.slice(scheme.length, at);
    const hostAndPath = value.slice(at + 1);
    if (/[/?#]/.test(userinfo) || !HOST_AT_START.test(hostAndPath)) return null;
    if (userinfo !== 'git') url = scheme + hostAndPath;
  }
  return url.replace(QUERY_OR_FRAGMENT, '');
}

// Host characters that git, curl and WHATWG `URL` may each read differently:
// `URL` drops tabs and newlines, reads `\` as `/`, decodes `%` and maps
// full-width letters to ASCII.
const AMBIGUOUS_HOST_CHARS = /[\\%\s\p{Cc}\P{ASCII}]/u;
// A NUL can't go in an argv element, and git and `URL` treat other control
// characters differently anywhere in the URL.
const CONTROL_CHAR = /\p{Cc}/u;
const PORT = /:\d*$/;

/**
 * The URL a credential lookup passes to git. `null` means the fetch runs no
 * lookup, which happens when the remote URL:
 *
 * - starts with `-` or does not start with `https://` (ADR-0036 clause 6);
 * - holds a control character anywhere, or more than one `@` before the path;
 * - has a host that holds a backslash, `%`, whitespace or a non-ASCII
 *   character;
 * - has a host that WHATWG `URL` reads as another host.
 *
 * The remote URL comes from the hostile repo and may hold a token, so the
 * password, query and fragment are dropped. The username and path stay as
 * written, because git matches them against `credential.<url>` keys. git
 * fetches the raw URL, so the lookup must name the same host git will contact.
 * The code compares only the host with `URL`, lowercased and without the port,
 * and leaves case and port matching to git's own `--get-urlmatch`.
 */
export function credentialLookupUrl(remoteUrl: string): string | null {
  if (!isCredentialLookupUrl(remoteUrl) || CONTROL_CHAR.test(remoteUrl)) return null;
  const noQuery = remoteUrl.replace(QUERY_OR_FRAGMENT, '');
  const rest = noQuery.slice('https://'.length);
  const slash = rest.indexOf('/');
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? '' : rest.slice(slash);
  const at = authority.indexOf('@');
  if (at !== authority.lastIndexOf('@')) return null;
  const host = authority.slice(at + 1);
  if (AMBIGUOUS_HOST_CHARS.test(host)) return null;
  const user = at === -1 ? '' : `${authority.slice(0, at).split(':')[0]}@`;
  const lookup = `https://${user}${host}${path}`;
  try {
    return new URL(lookup).hostname === host.replace(PORT, '').toLowerCase() ? lookup : null;
  } catch {
    return null;
  }
}

// The host may be an IPv6 literal in brackets. The port is dropped: the same
// repo often has one port for SSH and another for HTTPS.
const HOST = String.raw`(\[[^\]\s]+\]|[^/:@\s]+)`;
const HTTPS_FORM = new RegExp(String.raw`^https://(?:[^@/]*@)?${HOST}(?::\d*)?/(.*)$`, 'i');
const SSH_FORM = new RegExp(String.raw`^ssh://(?:[^@/]*@)?${HOST}(?::\d*)?/(.*)$`, 'i');
// `[user@]host:path`, where the path does not start with `//`, so a URL with
// another scheme never matches.
const SCP_FORM = new RegExp(String.raw`^(?:[^@/:]+@)?${HOST}:(?!//)(.*)$`);

function canonicalPath(path: string): string {
  return path.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/, '').replace(/\/+$/, '');
}

/**
 * Maps the https, ssh:// and scp-style forms of one repo to `host/path`, with
 * a lowercase host and no userinfo, port, trailing slash or trailing `.git`.
 * Any other form comes back as `stripCredentials` returns it. Returns `null`
 * when `stripCredentials` does.
 */
export function normalizeRemoteUrl(url: string): string | null {
  const stripped = stripCredentials(url);
  if (stripped === null) return null;
  const match =
    HTTPS_FORM.exec(stripped) ?? SSH_FORM.exec(stripped) ?? SCP_FORM.exec(stripped);
  if (!match) return stripped;
  const [, host, rawPath] = match as unknown as [string, string, string];
  const path = canonicalPath(rawPath);
  if (path === '') return stripped;
  return `${host.toLowerCase()}/${path}`;
}

// The web page and list URLs below go to the user's browser (ADR-0042,
// ADR-0043 clause 9). The code parses by hand rather than with `URL`, which
// would decode `%`, drop tabs and read `\` as `/`, so the browser could reach
// a page other than the one these rules checked. Every rule fails closed.

// `%` is refused rather than decoded: `%2e%2e` would turn into `..` in the
// browser after the path checks passed.
const UNSAFE_CHAR = /[\s\p{Cc}%?#]/u;
const WEB_SCHEMES = ['https://', 'http://', 'ssh://'];
const DNS_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
// A browser reads a host whose last label is a number, decimal or hex, as an
// IPv4 address: `127.0.0.1`, `0x7f.1`.
const NUMERIC_LABEL = /^(?:\d+|0x[0-9a-f]*)$/i;
// `@` in the path could be a password the authority split got wrong; `\` is a
// `/` to a browser, so it could hide a `..` segment.
const UNSAFE_PATH_CHAR = /[@\\]/;

/** Splits a remote into its host and path, or returns null for a shape with no web page. */
function splitRemote(remote: string): { host: string; path: string } | null {
  const scheme = WEB_SCHEMES.find((s) => remote.slice(0, s.length).toLowerCase() === s);
  if (scheme !== undefined) {
    const rest = remote.slice(scheme.length);
    const slash = rest.indexOf('/');
    if (slash === -1) return null;
    // A password can hold an unencoded `@`, so userinfo runs to the last one.
    const authority = rest.slice(0, slash);
    const hostAndPort = authority.slice(authority.lastIndexOf('@') + 1);
    const colon = hostAndPort.indexOf(':');
    if (colon !== -1 && !/^\d*$/.test(hostAndPort.slice(colon + 1))) return null;
    const host = colon === -1 ? hostAndPort : hostAndPort.slice(0, colon);
    return { host, path: rest.slice(slash) };
  }
  // Any other scheme, such as `file://`, `git://` or `ext::`, has no web page.
  if (remote.includes('://')) return null;
  // scp-style `[user@]host:path`. git reads a `/` before the first `:` as a
  // local path, so that shape is refused too.
  const colon = remote.indexOf(':');
  if (colon === -1) return null;
  const userAndHost = remote.slice(0, colon);
  if (userAndHost.includes('/')) return null;
  return { host: userAndHost.slice(userAndHost.lastIndexOf('@') + 1), path: remote.slice(colon + 1) };
}

/** Returns the lower-cased host when it is a DNS name, or null for an IP literal or a single label such as `localhost`. */
function dnsHost(host: string): string | null {
  const labels = host.split('.');
  if (labels.length < 2 || !labels.every((label) => DNS_LABEL.test(label))) return null;
  if (NUMERIC_LABEL.test(labels[labels.length - 1]!)) return null;
  return host.toLowerCase();
}

function pathSegments(path: string): string[] | null {
  // Every trailing `.git` goes, so no result ends in one.
  const trimmed = path.replace(/^\//, '').replace(/(?:\.git)+$/, '');
  if (UNSAFE_PATH_CHAR.test(trimmed)) return null;
  const segments = trimmed.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  return segments;
}

/**
 * Maps a remote to the https page of its repo, such as `git@github.com:o/r.git`
 * to `https://github.com/o/r`. The remote comes from a hostile repo. The result
 * has no user name, password, token, port, query, fragment or trailing `.git`,
 * and its host is a lower-cased DNS name. Returns null for `file://`, `git://`,
 * `ext::` and local paths, and for any remote holding whitespace, a control
 * character, `%`, `?`, `#`, or an empty, `.` or `..` path segment.
 */
export function toWebPageUrl(remote: string): string | null {
  if (UNSAFE_CHAR.test(remote)) return null;
  const parts = splitRemote(remote);
  if (parts === null) return null;
  const host = dnsHost(parts.host);
  const segments = pathSegments(parts.path);
  if (host === null || segments === null) return null;
  return `https://${host}/${segments.join('/')}`;
}

/** A repo on one of the two hosts ADR-0043 clause 4 supports. `path` is `owner/name` on github.com and `group/…/name` on gitlab.com. */
export type HostedRepo = { host: 'github.com' | 'gitlab.com'; path: string };

const HOSTED_SEGMENT = /^[A-Za-z0-9._-]+$/;

/** Returns the github.com or gitlab.com repo a remote names, or null for any other host or path shape (ADR-0043 clause 5). */
export function toHostedRepo(remote: string): HostedRepo | null {
  const url = toWebPageUrl(remote);
  if (url === null) return null;
  const rest = url.slice('https://'.length);
  const slash = rest.indexOf('/');
  const host = rest.slice(0, slash);
  const path = rest.slice(slash + 1);
  const segments = path.split('/');
  // `toWebPageUrl` has already refused `.` and `..` segments.
  if (!segments.every((s) => HOSTED_SEGMENT.test(s))) return null;
  if (host === 'github.com' && segments.length === 2) return { host, path };
  // GitLab reserves a `-` segment to start its own routes, such as
  // `/-/issues`, so a path holding one names no project.
  if (host === 'gitlab.com' && segments.length >= 2 && !segments.includes('-')) return { host, path };
  return null;
}

export function toIssuesListUrl(repo: HostedRepo): string {
  return repo.host === 'github.com'
    ? `https://github.com/${repo.path}/issues`
    : `https://gitlab.com/${repo.path}/-/issues`;
}

export function toPullRequestsListUrl(repo: HostedRepo): string {
  return repo.host === 'github.com'
    ? `https://github.com/${repo.path}/pulls`
    : `https://gitlab.com/${repo.path}/-/merge_requests`;
}

/** The issue or pull request list of a github.com or gitlab.com remote, or null for any other remote. */
export function toHostListUrl(remote: string, kind: HostListKind): string | null {
  const repo = toHostedRepo(remote);
  if (repo === null) return null;
  return kind === 'issues' ? toIssuesListUrl(repo) : toPullRequestsListUrl(repo);
}

/**
 * The last check before `shell.openExternal` (ADR-0042 clause 5): returns the
 * URL as WHATWG `URL` serializes it when its scheme is `https:`, or null for
 * any other scheme or a string `URL` cannot parse. The builders above only
 * return https URLs; this guards against a future change to them.
 */
export function httpsOnly(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}
