// Runs the one fetch ADR-0008 allows, for the scan's Fetch on refresh setting.
// `runGit` adds every option that keeps the fetch from running a program the
// repo names, and stops it after 20 seconds.

import { FETCH_PREFIX, isFetchableRemoteName } from './allowlist';
import { FETCH_TIMEOUT_MESSAGE, runGit, type CredentialHelperReader, type GitError } from './runGit';

export type FetchResult = { ok: true } | { ok: false; message: string; error?: GitError };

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

/** Fetches `remote` in `repoPath`. Never rejects. */
export async function fetchRemote(
  repoPath: string,
  remote: string,
  credentialHelpers: CredentialHelperReader,
): Promise<FetchResult> {
  if (!isFetchableRemoteName(remote)) {
    return { ok: false, message: `git fetch skipped: the app can't fetch a remote named ${JSON.stringify(remote)}` };
  }
  const result = await runGit(repoPath, [...FETCH_PREFIX, remote], undefined, undefined, { credentialHelpers });
  if (result.ok) return { ok: true };
  const { error } = result;
  if (error.message === FETCH_TIMEOUT_MESSAGE) return { ok: false, message: FETCH_TIMEOUT_MESSAGE, error };
  // runGit refused to start git, for example over the repo's http config.
  if (error.kind === 'rejected') return { ok: false, message: `git fetch skipped: ${error.message}`, error };
  return { ok: false, message: `git fetch failed: ${fetchFailureLine(error.stderr) ?? error.message}`, error };
}
