// The one module that makes network requests (ADR-0043 clause 2). It asks
// github.com or gitlab.com for a repo's open issue and pull request counts,
// and only while the user has turned on `showHostCounts`.
//
// Every response is hostile (ADR-0043 clause 11): the code reads one
// non-negative safe integer from each and nothing else. The credential comes
// from the user's own git helpers on every call and lives only in that call's
// memory (ADR-0044 clause 5).

import { net } from 'electron';
import { E2E_NET_LOG, e2eLogger } from '../e2eLog';
import { fillCredential as gitFillCredential, type Credential, type CredentialHost } from '../git/credentialFill';
import { toHostedRepo } from '../git/remoteUrl';
import { getSettingsStore } from '../persistence/stores';

export const GITHUB_HOST = 'github.com';
export const GITHUB_API = 'https://api.github.com';
export const GITLAB_HOST = 'gitlab.com';
export const GITLAB_API = 'https://gitlab.com/api/v4';

const API_BASES: Readonly<Record<CredentialHost, string>> = { [GITHUB_HOST]: GITHUB_API, [GITLAB_HOST]: GITLAB_API };

export const MAX_IN_FLIGHT = 4;
export const REQUEST_TIMEOUT_MS = 10_000;

export type HostCountsResult =
  | { kind: 'OFF' }
  | { kind: 'UNSUPPORTED' }
  | { kind: 'UNAVAILABLE' }
  | { kind: 'OK'; issues: number; pulls: number };

/** The parts of a fetch `Response` this module reads. */
export interface HostResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type Fetcher = (url: string, init: RequestInit) => Promise<HostResponse>;

export interface HostCountsDeps {
  fetch: Fetcher;
  readSettings: () => { showHostCounts: boolean };
  fillCredential: (host: CredentialHost, path: string) => Promise<Credential | null>;
}

const defaultDeps: HostCountsDeps = {
  fetch: (url, init) => net.fetch(url, init),
  readSettings: () => getSettingsStore().get(),
  fillCredential: (host, path) => gitFillCredential(host, path),
};

const SEGMENT = /^[A-Za-z0-9._-]+$/;
const DIGITS = /^\d+$/;

const OFF: HostCountsResult = { kind: 'OFF' };
const UNSUPPORTED: HostCountsResult = { kind: 'UNSUPPORTED' };
const UNAVAILABLE: HostCountsResult = { kind: 'UNAVAILABLE' };

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function digitsCount(value: string | null): number | null {
  if (value === null || !DIGITS.test(value)) return null;
  const count = Number(value);
  return isCount(count) ? count : null;
}

function field(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// Caps requests across every call, so a scan of many repos never has more
// than `MAX_IN_FLIGHT` open at once (ADR-0043 clause 6).
let inFlight = 0;
const waiting: (() => void)[] = [];

async function withSlot<T>(run: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise<void>((resolve) => waiting.push(resolve));
  else inFlight += 1;
  try {
    return await run();
  } finally {
    // Hands the slot straight to the next waiter, so `inFlight` stays put.
    const next = waiting.shift();
    if (next) next();
    else inFlight -= 1;
  }
}

type ReadCount = (response: HostResponse, body: () => Promise<string>) => number | null | Promise<number | null>;

/** What `request` gives back when the setting went off while it waited. */
const TURNED_OFF = 'OFF';

/**
 * Sends one GET and passes a 2xx response to `read`. Returns `null` for any
 * other status, a rejection, or no answer within `REQUEST_TIMEOUT_MS`,
 * counting the time to read the body. Returns `TURNED_OFF`, with no request,
 * when the setting is off once a slot frees up.
 */
function request(
  host: CredentialHost,
  url: string,
  credential: Credential | null,
  deps: Pick<HostCountsDeps, 'fetch' | 'readSettings'>,
  read: ReadCount,
): Promise<number | null | typeof TURNED_OFF> {
  const { fetch, readSettings } = deps;
  return withSlot(async () => {
    // A request may wait for a slot long after `getHostCounts` checked the
    // setting, so it checks again here (ADR-0043 clause 3).
    if (!isOn(readSettings)) return TURNED_OFF;
    e2eLogger(process.env[E2E_NET_LOG])?.(`host-counts-request ${host}`);
    const headers: Record<string, string> = { Accept: 'application/json' };
    // The password goes only to its own host's API base (ADR-0044 clause 4).
    if (credential !== null && url.startsWith(`${API_BASES[host]}/`)) {
      headers.Authorization = `Bearer ${credential.password}`;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, REQUEST_TIMEOUT_MS);
    });
    const attempt = (async (): Promise<number | null> => {
      // `manual` keeps a redirect from taking the request, or the
      // Authorization header, to another host. A 3xx then fails the 2xx check.
      const response = await fetch(url, { method: 'GET', headers, redirect: 'manual', signal: controller.signal });
      if (response.status < 200 || response.status > 299) return null;
      return read(response, () => response.text());
    })().catch(() => null);
    try {
      return await Promise.race([attempt, timeout]);
    } finally {
      clearTimeout(timer);
    }
  });
}

function result(issues: number | null | typeof TURNED_OFF, pulls: number | null | typeof TURNED_OFF): HostCountsResult {
  if (issues === TURNED_OFF || pulls === TURNED_OFF) return OFF;
  return issues === null || pulls === null ? UNAVAILABLE : { kind: 'OK', issues, pulls };
}

async function totalCount(_: HostResponse, body: () => Promise<string>): Promise<number | null> {
  const count = field(parseJson(await body()), 'total_count');
  return isCount(count) ? count : null;
}

async function githubCounts(
  path: string,
  credential: Credential | null,
  deps: Pick<HostCountsDeps, 'fetch' | 'readSettings'>,
): Promise<HostCountsResult> {
  const search = (type: 'issue' | 'pr') =>
    `${GITHUB_API}/search/issues?q=${encodeURIComponent(`repo:${path} type:${type} state:open`)}`;
  const [issues, pulls] = await Promise.all([
    request(GITHUB_HOST, search('issue'), credential, deps, totalCount),
    request(GITHUB_HOST, search('pr'), credential, deps, totalCount),
  ]);
  return result(issues, pulls);
}

async function gitlabCounts(
  path: string,
  credential: Credential | null,
  deps: Pick<HostCountsDeps, 'fetch' | 'readSettings'>,
): Promise<HostCountsResult> {
  const projectUrl = `${GITLAB_API}/projects/${encodeURIComponent(path)}`;
  const [issues, pulls] = await Promise.all([
    request(GITLAB_HOST, `${projectUrl}/issues_statistics?scope=all`, credential, deps, async (_, body) => {
      const count = field(field(field(parseJson(await body()), 'statistics'), 'counts'), 'opened');
      return isCount(count) ? count : null;
    }),
    request(GITLAB_HOST, `${projectUrl}/merge_requests?state=opened&per_page=1`, credential, deps, (response) =>
      digitsCount(response.headers.get('x-total')),
    ),
  ]);
  return result(issues, pulls);
}

function isOn(readSettings: HostCountsDeps['readSettings']): boolean {
  try {
    return readSettings().showHostCounts === true;
  } catch {
    // The stores load after startup; until then nothing may be requested.
    return false;
  }
}

/**
 * The open issue and pull request counts for the repo `remote` names. Checks
 * the setting and the remote before any credential lookup or request.
 */
export async function getHostCounts(
  remote: string | null,
  deps: Partial<HostCountsDeps> = {},
): Promise<HostCountsResult> {
  const { fetch, readSettings, fillCredential } = { ...defaultDeps, ...deps };
  if (!isOn(readSettings)) return OFF;
  if (remote === null) return UNSUPPORTED;
  const repo = toHostedRepo(remote);
  if (repo === null || !repo.path.split('/').every((segment) => SEGMENT.test(segment))) return UNSUPPORTED;
  if (repo.host === GITHUB_HOST && repo.path.split('/').length !== 2) return UNSUPPORTED;
  if (repo.host !== GITHUB_HOST && repo.host !== GITLAB_HOST) return UNSUPPORTED;
  // No credential means an unauthenticated request (ADR-0044 clause 3).
  const credential = await fillCredential(repo.host, repo.path).catch(() => null);
  return repo.host === GITHUB_HOST
    ? githubCounts(repo.path, credential, { fetch, readSettings })
    : gitlabCounts(repo.path, credential, { fetch, readSettings });
}
