// The one module that parses remote URLs (ADR-0004 clause 7). A remote URL
// comes from a scanned repo's config and can carry a token, so every caller
// passes it through `stripCredentials` before it shows, stores or logs it.
//
// `normalizeRemoteUrl` builds the key the notes store uses to follow a moved
// repo (ADR-0004 clauses 4 and 5). Saved notes hold its output, so any change
// to what it returns orphans those notes. Treat its output as a stored format.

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
