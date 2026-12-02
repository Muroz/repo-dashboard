import { stripCredentials } from './remoteUrl';
import { runGit, type GitError, type Spawner } from './runGit';

export type RemoteResult =
  /**
   * `name` is the remote the card shows, `null` when the repo has no remotes.
   * `url` is also `null` when `stripCredentials` cannot parse the URL.
   */
  | { ok: true; name: string | null; url: string | null }
  | { ok: false; error: GitError };

/** Returns each remote's fetch URL, raw. Keep the result inside this module. */
function parseFetchUrls(stdout: string): Map<string, string> {
  const urls = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const match = /^([^\t]+)\t(.*) \(fetch\)$/.exec(line);
    if (match) urls.set(match[1]!, match[2]!);
  }
  return urls;
}

/**
 * Returns the raw fetch URL of the remote `name`, after any `insteadOf`
 * rewrite, or `null` when git fails or the repo has no such remote. The URL
 * comes from the repo's config, so it may hold a token: never show, store or
 * log it.
 */
export async function getRawFetchUrl(
  repoPath: string,
  name: string,
  spawner?: Spawner,
  locate?: () => string | null,
): Promise<string | null> {
  const result = await runGit(repoPath, ['remote', '-v'], spawner, locate);
  return result.ok ? (parseFetchUrls(result.stdout).get(name) ?? null) : null;
}

/**
 * Picks the remote URL an entry shows: origin's fetch URL, or the fetch URL of
 * the alphabetically first remote when there is no origin. The raw URL can
 * hold a token, so this returns only the `stripCredentials` result, and drops
 * git's stderr from errors (ADR-0004 clause 7, ADR-0006 clause 1).
 */
export async function getRemote(repoPath: string): Promise<RemoteResult> {
  const result = await runGit(repoPath, ['remote', '-v']);
  if (!result.ok) return { ok: false, error: { ...result.error, stderr: '' } };
  const urls = parseFetchUrls(result.stdout);
  const name = urls.has('origin') ? 'origin' : [...urls.keys()].sort()[0];
  if (name === undefined) return { ok: true, name: null, url: null };
  return { ok: true, name, url: stripCredentials(urls.get(name)!) };
}
