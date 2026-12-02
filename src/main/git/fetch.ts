// Runs the one fetch ADR-0008 allows, for the scan's Fetch on refresh setting.
// `runGit` adds every option that keeps the fetch from running a program the
// repo names, and stops it after 20 seconds. Before each fetch, this module
// looks up the credential keys the user's own config sets for the remote's
// URL, so the fetch can pass them on (ADR-0036).

import { CREDENTIAL_SCOPES, FETCH_PREFIX, credentialLookupArgs, isFetchableRemoteName } from './allowlist';
import { getRawFetchUrl } from './remote';
import { credentialLookupUrl } from './remoteUrl';
import {
  CREDENTIAL_LOOKUP_CWD,
  FETCH_TIMEOUT_MESSAGE,
  NO_USER_CREDENTIALS,
  runGit,
  type GitError,
  type Spawner,
  type UserCredentialKeys,
} from './runGit';
import type { FetchResult as SharedFetchResult } from '../../shared/types';

/** A shared `FetchResult`, plus runGit's error for a failure. */
export type FetchResult = SharedFetchResult & { error?: GitError };

/** Test seams passed to every `runGit` call a fetch makes. */
export interface FetchDeps {
  spawner?: Spawner;
  locate?: () => string | null;
}

const MAX_MESSAGE_LENGTH = 300;

// git hides credentials in the URLs it prints, but a URL a repo wrote by hand
// can still hold some. Drop anything between `scheme://` and `@`.
const URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@']*@/gi;

/**
 * Picks the line of git's stderr that says why the fetch failed: the last
 * `fatal:` or `error:` line, else the last line. Returns `null` for empty
 * stderr.
 */
export function fetchFailureLine(stderr: string): string | null {
  const lines = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const line = lines.findLast((text) => /^(?:fatal|error):/.test(text)) ?? lines.at(-1);
  if (line === undefined) return null;
  const clean = line.replace(URL_USERINFO, '$1');
  return clean.length > MAX_MESSAGE_LENGTH ? `${clean.slice(0, MAX_MESSAGE_LENGTH - 1)}…` : clean;
}

const SSH_PUBLICKEY_DENIED = 'Permission denied (publickey)';

/**
 * Returns stderr's lines when ssh itself says it could not use the user's
 * key, else `null` (ADR-0037 clause 1). git prefixes the server's own output
 * with `remote:`, so a server can't make a line that matches.
 */
export function sshKeyFailureLines(stderr: string): string[] | null {
  const lines = stderr.split(/\r?\n/).filter((line) => line.trim() !== '');
  const fromSsh = lines.some((line) => !line.trimStart().startsWith('remote:') && line.includes(SSH_PUBLICKEY_DENIED));
  return fromSsh ? lines : null;
}

type ConfigEntry ={ key: string; value: string | null };

/**
 * Parses `git config -z` output: records end in NUL, and a newline splits the
 * key from its value. A key with no newline was set with no `=`, which git
 * reads as true.
 */
export function parseConfigZ(stdout: string): ConfigEntry[] {
  return stdout
    .split('\0')
    .filter(Boolean)
    .map((record) => {
      const newline = record.indexOf('\n');
      return newline === -1
        ? { key: record.toLowerCase(), value: null }
        : { key: record.slice(0, newline).toLowerCase(), value: record.slice(newline + 1) };
    });
}

/**
 * Folds config entries, in the order git reads them, into the three keys a
 * fetch passes on (ADR-0036 clause 2). Every other key is dropped. An empty
 * helper clears the helpers before it, as it does in git.
 */
export function credentialKeysFrom(entries: readonly ConfigEntry[]): UserCredentialKeys {
  let helpers: string[] = [];
  let username: string | undefined;
  let useHttpPath: string | undefined;
  for (const { key, value } of entries) {
    if (key === 'credential.helper' && value !== null) helpers = value === '' ? [] : [...helpers, value];
    else if (key === 'credential.username' && value !== null) username = value;
    else if (key === 'credential.usehttppath') useHttpPath = value ?? 'true';
  }
  return {
    helpers,
    ...(username === undefined ? {} : { username }),
    ...(useHttpPath === undefined ? {} : { useHttpPath }),
  };
}

/**
 * Looks up the credential keys the user's system and then global config set
 * for `remoteUrl`. Each lookup runs outside any repo and reads no repo config
 * (ADR-0036 clauses 1 and 5). Exit code 1 means no key matches. A lookup that
 * fails in any other way counts as empty, so a broken config never stops the
 * fetch from reporting its own error. Nothing is cached: each fetch looks up
 * again (ADR-0036 clause 7).
 */
export async function resolveUserCredentialKeys(remoteUrl: string, deps: FetchDeps = {}): Promise<UserCredentialKeys> {
  const url = credentialLookupUrl(remoteUrl);
  if (url === null) return NO_USER_CREDENTIALS;
  const entries: ConfigEntry[] = [];
  for (const scope of CREDENTIAL_SCOPES) {
    const result = await runGit(CREDENTIAL_LOOKUP_CWD, credentialLookupArgs(scope, url), deps.spawner, deps.locate);
    if (result.ok) entries.push(...parseConfigZ(result.stdout));
  }
  return credentialKeysFrom(entries);
}

/** Fetches `remote` in `repoPath`. Never rejects. */
export async function fetchRemote(repoPath: string, remote: string, deps: FetchDeps = {}): Promise<FetchResult> {
  if (!isFetchableRemoteName(remote)) {
    return { ok: false, message: `git fetch skipped: the app can't fetch a remote named ${JSON.stringify(remote)}` };
  }
  // runGit calls this only after the repo's config passes its checks. The URL
  // is read here, on every fetch, so a changed remote gets its own helpers.
  const userCredentials = async (): Promise<UserCredentialKeys> => {
    const url = await getRawFetchUrl(repoPath, remote, deps.spawner, deps.locate);
    return url === null ? NO_USER_CREDENTIALS : resolveUserCredentialKeys(url, deps);
  };
  const result = await runGit(repoPath, [...FETCH_PREFIX, remote], deps.spawner, deps.locate, { userCredentials });
  if (result.ok) return { ok: true };
  const { error } = result;
  if (error.message === FETCH_TIMEOUT_MESSAGE) return { ok: false, message: FETCH_TIMEOUT_MESSAGE, error };
  // runGit refused to start git, for example over the repo's http config.
  if (error.kind === 'rejected') return { ok: false, message: `git fetch skipped: ${error.message}`, error };
  if (error.kind === 'exit') {
    const stderrLines = sshKeyFailureLines(error.stderr);
    if (stderrLines !== null) return { ok: false, kind: 'SSH_KEY', stderrLines, error };
  }
  return { ok: false, message: `git fetch failed: ${fetchFailureLine(error.stderr) ?? error.message}`, error };
}
