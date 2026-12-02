// Asks the user's own git credential helpers for a password to a supported
// host's API (ADR-0044). Only `src/main/hosts/hostCounts.ts` may import this
// module, which `scripts/check-git-boundaries.mts` enforces.
//
// git runs `credential fill` in a new empty temp folder, so no repo's config
// can add a helper, and with every prompt turned off. The helpers, username
// and useHttpPath come from the same lookup a fetch uses (ADR-0036). The
// password is returned to the caller only: this module never logs or keeps it.

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { CREDENTIAL_FILL_ARGS } from './allowlist';
import { resolveUserCredentialKeys, type FetchDeps } from './fetch';
import { runGit } from './runGit';

export type CredentialHost = 'github.com' | 'gitlab.com';

export interface Credential {
  username: string;
  password: string;
}

const HOSTS: readonly string[] = ['github.com', 'gitlab.com'] satisfies CredentialHost[];

// Slash-separated segments of the characters ADR-0043 clause 5 allows. This
// also keeps line breaks out of the stdin that git parses line by line.
const PATH_SEGMENT = /^[A-Za-z0-9._-]+$/;

function isSafePath(path: string): boolean {
  return path.split('/').every((segment) => PATH_SEGMENT.test(segment) && segment !== '.' && segment !== '..');
}

// git reads these as true. Any other value, including a typo, counts as
// false, which at worst leaves the path out of what the helper sees.
function isGitTrue(value: string | undefined): boolean {
  if (value === undefined) return false;
  return /^(?:true|yes|on)$/i.test(value) || (/^-?\d+$/.test(value) && Number(value) !== 0);
}

/**
 * The `credential fill` input: `protocol` and `host`, and `path` only when the
 * user's config sets `credential.useHttpPath` to true (ADR-0044 clause 4).
 */
export function credentialFillInput(host: CredentialHost, path: string, useHttpPath: string | undefined): string {
  return `protocol=https\nhost=${host}\n${isGitTrue(useHttpPath) ? `path=${path}\n` : ''}\n`;
}

/**
 * Reads the `username=` and `password=` lines of git's output and ignores
 * every other line. Returns `null` without a non-empty password.
 */
export function parseCredentialOutput(stdout: string): Credential | null {
  let username: string | undefined;
  let password: string | undefined;
  for (const line of stdout.split('\n')) {
    if (username === undefined && line.startsWith('username=')) username = line.slice('username='.length);
    if (password === undefined && line.startsWith('password=')) password = line.slice('password='.length);
  }
  return password ? { username: username ?? '', password } : null;
}

/**
 * Looks up a credential for `https://<host>/<path>`. Returns `null` when the
 * host is not supported, `path` is not a plain repo path, the credential
 * lookup fails, git fails or no helper answers. Never rejects. Each call looks
 * up again; nothing is cached (ADR-0044 clause 5).
 */
export async function fillCredential(
  host: CredentialHost,
  path: string,
  deps: FetchDeps = {},
): Promise<Credential | null> {
  if (!HOSTS.includes(host) || !isSafePath(path)) return null;
  let dir: string | undefined;
  try {
    const keys = await resolveUserCredentialKeys(`https://${host}/${path}`, deps);
    dir = await mkdtemp(join(os.tmpdir(), 'repo-dashboard-credential-'));
    const result = await runGit(dir, CREDENTIAL_FILL_ARGS, deps.spawner, deps.locate, {
      userCredentials: async () => keys,
      stdin: credentialFillInput(host, path, keys.useHttpPath),
    });
    return result.ok ? parseCredentialOutput(result.stdout) : null;
  } catch {
    return null;
  } finally {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
