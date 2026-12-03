import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Credential } from '../../src/main/git/credentialFill';
import type { SpawnOptions, Spawner, UserCredentialKeys } from '../../src/main/git/runGit';

const PASSWORD = 'glpat-secret-password-123';

// Every git call the fake spawner sees, and what it answers.
const git = vi.hoisted(() => ({
  calls: [] as { args: readonly string[]; options: SpawnOptions; stdin?: string }[],
  stdout: '',
}));
const mocks = vi.hoisted(() => ({
  netFetch: vi.fn(),
  getSettingsStore: vi.fn(),
}));

vi.mock('electron', () => ({ net: { fetch: mocks.netFetch } }));
vi.mock('../../src/main/persistence/stores', () => ({ getSettingsStore: mocks.getSettingsStore }));

// The real runGit, with a fake git binary in place of the spawner, so the
// real fillCredential builds the arguments, folder, environment and stdin.
vi.mock('../../src/main/git/runGit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/git/runGit')>();
  const spawner: Spawner = (_file, args, options, callback) => {
    const call: (typeof git.calls)[number] = { args, options };
    git.calls.push(call);
    setImmediate(() => callback(null, git.stdout, ''));
    return { stdin: Object.assign(new EventEmitter(), { end: (text: string) => (call.stdin = text) }), kill: () => {} };
  };
  return {
    ...actual,
    runGit: vi.fn((repo: string, args: readonly string[], _spawner?: Spawner, _locate?: unknown, options?: object) =>
      actual.runGit(repo, args, spawner, () => '/opt/git/bin/git', options),
    ),
  };
});

vi.mock('../../src/main/git/fetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/git/fetch')>()),
  resolveUserCredentialKeys: vi.fn(),
}));

vi.mock('../../src/main/git/remoteUrl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/git/remoteUrl')>();
  return { ...actual, toHostedRepo: vi.fn(actual.toHostedRepo) };
});

const hostCounts = await import('../../src/main/hosts/hostCounts');
const { getHostCounts, GITHUB_API, GITLAB_API, REQUEST_TIMEOUT_MS } = hostCounts;
const { resolveUserCredentialKeys } = await import('../../src/main/git/fetch');
const { toHostedRepo } = await import('../../src/main/git/remoteUrl');
const { E2E_NET_LOG } = await import('../../src/main/e2eLog');

type HostResponse = import('../../src/main/hosts/hostCounts').HostResponse;
type Fetcher = import('../../src/main/hosts/hostCounts').Fetcher;

const GITHUB_REMOTE = 'git@github.com:Owner/repo.name.git';
// Written out in full so the test checks the encoding, not just the template.
const GITHUB_ISSUES_URL = `${GITHUB_API}/search/issues?q=repo%3AOwner%2Frepo.name%20type%3Aissue%20state%3Aopen`;
const GITHUB_PULLS_URL = `${GITHUB_API}/search/issues?q=repo%3AOwner%2Frepo.name%20type%3Apr%20state%3Aopen`;
const GITLAB_REMOTE = 'https://gitlab.com/group/sub/proj.git';
const GITLAB_ISSUES_URL = `${GITLAB_API}/projects/group%2Fsub%2Fproj/issues_statistics?scope=all`;
const GITLAB_PULLS_URL = `${GITLAB_API}/projects/group%2Fsub%2Fproj/merge_requests?state=opened&per_page=1`;

function reply(status: number, body = '', headers: Record<string, string> = {}): HostResponse {
  return new Response(status === 204 || (status >= 300 && status < 400) ? null : body, { status, headers });
}

const json = (value: unknown, headers: Record<string, string> = {}) => reply(200, JSON.stringify(value), headers);

/** A fetcher that answers each URL from `routes`. */
function fetcher(routes: Record<string, () => HostResponse | Promise<HostResponse>>) {
  return vi.fn<Fetcher>(async (url) => {
    const route = routes[url];
    if (!route) throw new Error(`unexpected request ${url}`);
    return route();
  });
}

const githubOk = () =>
  fetcher({
    [GITHUB_ISSUES_URL]: () => json({ total_count: 3, incomplete_results: false, items: [{ title: '<script>' }] }),
    [GITHUB_PULLS_URL]: () => json({ total_count: 57, items: [] }),
  });

const gitlabOk = () =>
  fetcher({
    [GITLAB_ISSUES_URL]: () => json({ statistics: { counts: { all: 40, closed: 28, opened: 12 } } }),
    [GITLAB_PULLS_URL]: () => json([{}], { 'X-Total': '5' }),
  });

function deps(fetch: Fetcher, credential: Credential | null = null, on = true) {
  return {
    fetch,
    readSettings: vi.fn(() => ({ showHostCounts: on })),
    fillCredential: vi.fn(async () => credential),
  };
}

const authOf = (fetch: ReturnType<typeof fetcher>) =>
  fetch.mock.calls.map(([url, init]) => [url, new Headers(init.headers).get('authorization')] as const);

beforeEach(() => {
  git.calls.length = 0;
  git.stdout = '';
  vi.mocked(resolveUserCredentialKeys).mockReset().mockResolvedValue({ helpers: [] });
  mocks.netFetch.mockReset();
  mocks.getSettingsStore.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('the showHostCounts setting', () => {
  it('returns OFF with no credential lookup or request when the setting is off', async () => {
    const fetch = githubOk();
    const d = deps(fetch, null, false);
    await expect(getHostCounts(GITHUB_REMOTE, d)).resolves.toEqual({ kind: 'OFF' });
    expect(d.readSettings).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(d.fillCredential).not.toHaveBeenCalled();
  });

  it('reads the setting again on every call and before every request', async () => {
    const d = deps(githubOk());
    expect((await getHostCounts(GITHUB_REMOTE, d)).kind).toBe('OK');
    expect(d.readSettings).toHaveBeenCalledTimes(3);
    d.readSettings.mockReturnValue({ showHostCounts: false });
    expect(await getHostCounts(GITHUB_REMOTE, d)).toEqual({ kind: 'OFF' });
    expect(d.readSettings).toHaveBeenCalledTimes(4);
  });

  // The first reading is the call's own check; the next two come from the
  // issue request and the pull request, each just before it is sent.
  const off = { showHostCounts: false };
  const on = { showHostCounts: true };
  const fails = () => {
    throw new Error('Stores not initialised');
  };
  it.each<[string, string, (() => { showHostCounts: boolean })[], string, string[]]>([
    ['on throughout', GITHUB_REMOTE, [() => on, () => on, () => on], 'OK', [GITHUB_ISSUES_URL, GITHUB_PULLS_URL]],
    ['off before both requests', GITHUB_REMOTE, [() => on, () => off, () => off], 'OFF', []],
    ['off before the second request', GITHUB_REMOTE, [() => on, () => on, () => off], 'OFF', [GITHUB_ISSUES_URL]],
    ['off before the first request only', GITLAB_REMOTE, [() => on, () => off, () => on], 'OFF', [GITLAB_PULLS_URL]],
    ['unreadable before a request', GITLAB_REMOTE, [() => on, () => on, fails], 'OFF', [GITLAB_ISSUES_URL]],
  ])('checks the setting before each request: %s', async (_, remote, readings, kind, urls) => {
    const fetch = remote === GITHUB_REMOTE ? githubOk() : gitlabOk();
    const d = deps(fetch);
    for (const reading of readings) d.readSettings.mockImplementationOnce(reading);
    expect((await getHostCounts(remote, d)).kind).toBe(kind);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(urls);
  });

  it('makes no queued request once the setting turns off', async () => {
    vi.useFakeTimers();
    let showHostCounts = true;
    const fetch = vi.fn<Fetcher>(() => new Promise<HostResponse>(() => {}));
    const d = { fetch, readSettings: () => ({ showHostCounts }), fillCredential: async () => null };
    const calls = Array.from({ length: 4 }, () => getHostCounts(GITHUB_REMOTE, d));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(4);

    showHostCounts = false;
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect((await Promise.all(calls)).map((r) => r.kind)).toEqual(['UNAVAILABLE', 'UNAVAILABLE', 'OFF', 'OFF']);
  });

  it('returns OFF before the settings store has loaded', async () => {
    mocks.getSettingsStore.mockImplementation(() => {
      throw new Error('Stores not initialised');
    });
    const fetch = githubOk();
    await expect(getHostCounts(GITHUB_REMOTE, { fetch })).resolves.toEqual({ kind: 'OFF' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [false, 'OFF'],
    [true, 'OK'],
  ])('reads showHostCounts %s from the settings store by default', async (on, kind) => {
    mocks.getSettingsStore.mockReturnValue({ get: () => ({ showHostCounts: on }) });
    const result = await getHostCounts(GITHUB_REMOTE, { fetch: githubOk(), fillCredential: async () => null });
    expect(result.kind).toBe(kind);
  });
});

describe('unsupported remotes', () => {
  it.each([
    ['no remote', null],
    ['a self-hosted gitlab', 'https://gitlab.example.com/group/repo.git'],
    ['a github.com path with three segments', 'https://github.com/owner/repo/extra'],
    ['another host', 'git@bitbucket.org:owner/repo.git'],
    ['a local path', '/home/me/src/repo'],
    ['a segment with a space', 'https://github.com/own er/repo'],
  ])('returns UNSUPPORTED with no credential lookup or request for %s', async (_, remote) => {
    const fetch = githubOk();
    const d = deps(fetch);
    await expect(getHostCounts(remote, d)).resolves.toEqual({ kind: 'UNSUPPORTED' });
    expect(fetch).not.toHaveBeenCalled();
    expect(d.fillCredential).not.toHaveBeenCalled();
  });

  // toHostedRepo already refuses these; the counts module checks again.
  it.each([
    ['a host other than the two', { host: 'evil.example', path: 'o/r' }],
    ['a github.com path with three segments', { host: 'github.com', path: 'o/r/x' }],
    ['a segment outside [A-Za-z0-9._-]', { host: 'gitlab.com', path: 'g/r%2F..' }],
  ])('returns UNSUPPORTED when toHostedRepo gives %s', async (_, repo) => {
    vi.mocked(toHostedRepo).mockReturnValueOnce(repo as never);
    const fetch = githubOk();
    const d = deps(fetch);
    await expect(getHostCounts(GITHUB_REMOTE, d)).resolves.toEqual({ kind: 'UNSUPPORTED' });
    expect(fetch).not.toHaveBeenCalled();
    expect(d.fillCredential).not.toHaveBeenCalled();
  });
});

describe('requests', () => {
  it('asks api.github.com to search for the open issues and the open pull requests', async () => {
    const fetch = githubOk();
    await expect(getHostCounts(GITHUB_REMOTE, deps(fetch))).resolves.toEqual({ kind: 'OK', issues: 3, pulls: 57 });
    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([GITHUB_ISSUES_URL, GITHUB_PULLS_URL].sort());
    for (const [, init] of fetch.mock.calls) {
      expect(init).toMatchObject({ method: 'GET', redirect: 'manual' });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('asks gitlab.com for the issue statistics and the open merge requests', async () => {
    const fetch = gitlabOk();
    await expect(getHostCounts(GITLAB_REMOTE, deps(fetch))).resolves.toEqual({ kind: 'OK', issues: 12, pulls: 5 });
    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([GITLAB_ISSUES_URL, GITLAB_PULLS_URL].sort());
    for (const [, init] of fetch.mock.calls) expect(init).toMatchObject({ method: 'GET', redirect: 'manual' });
  });

  it('uses Electron net.fetch by default', async () => {
    mocks.netFetch.mockImplementation(gitlabOk());
    const result = await getHostCounts(GITLAB_REMOTE, { readSettings: () => ({ showHostCounts: true }), fillCredential: async () => null });
    expect(result).toEqual({ kind: 'OK', issues: 12, pulls: 5 });
    expect(mocks.netFetch).toHaveBeenCalledTimes(2);
  });

  it('counts zero on both GitHub searches', async () => {
    const fetch = fetcher({
      [GITHUB_ISSUES_URL]: () => json({ total_count: 0 }),
      [GITHUB_PULLS_URL]: () => json({ total_count: 0 }),
    });
    await expect(getHostCounts(GITHUB_REMOTE, deps(fetch))).resolves.toEqual({ kind: 'OK', issues: 0, pulls: 0 });
  });
});

describe('UNAVAILABLE', () => {
  const good = {
    [GITHUB_ISSUES_URL]: () => json({ total_count: 60 }),
    [GITHUB_PULLS_URL]: () => json({ total_count: 2 }),
    [GITLAB_ISSUES_URL]: () => json({ statistics: { counts: { opened: 12 } } }),
    [GITLAB_PULLS_URL]: () => json([], { 'X-Total': '5' }),
  };

  it.each<[string, string, string, () => HostResponse | Promise<HostResponse>]>([
    ['a 500 status', GITHUB_REMOTE, GITHUB_ISSUES_URL, () => reply(500, '{"total_count":1}')],
    ['a 404 status', GITLAB_REMOTE, GITLAB_ISSUES_URL, () => reply(404, '{}')],
    ['a 403 rate-limit reply', GITHUB_REMOTE, GITHUB_PULLS_URL, () => reply(403, '{"total_count":1}')],
    ['a 429 rate-limit reply', GITLAB_REMOTE, GITLAB_PULLS_URL, () => reply(429, '[]', { 'X-Total': '5' })],
    ['a 301 redirect', GITHUB_REMOTE, GITHUB_ISSUES_URL, () => reply(301, '', { Location: 'https://evil.example/' })],
    ['a 302 redirect', GITLAB_REMOTE, GITLAB_PULLS_URL, () => reply(302, '', { Location: 'https://evil.example/', 'X-Total': '5' })],
    // Chromium's fetch reports a manual redirect as an opaque response with status 0.
    ['an opaque redirect', GITHUB_REMOTE, GITHUB_PULLS_URL, () => ({ status: 0, headers: new Headers(), text: async () => '' })],
    ['a body that is not JSON', GITHUB_REMOTE, GITHUB_ISSUES_URL, () => reply(200, '<html>total_count: 5</html>')],
    ['a body without the field', GITHUB_REMOTE, GITHUB_PULLS_URL, () => json({ count: 5 })],
    ['a body that is an array', GITHUB_REMOTE, GITHUB_ISSUES_URL, () => json([])],
    ['a body of null', GITHUB_REMOTE, GITHUB_PULLS_URL, () => json(null)],
    ['a count given as a string', GITHUB_REMOTE, GITHUB_ISSUES_URL, () => json({ total_count: '5' })],
    ['a negative total_count', GITHUB_REMOTE, GITHUB_PULLS_URL, () => json({ total_count: -1 })],
    ['a fractional total_count', GITHUB_REMOTE, GITHUB_ISSUES_URL, () => json({ total_count: 1.5 })],
    ['a negative count', GITLAB_REMOTE, GITLAB_ISSUES_URL, () => json({ statistics: { counts: { opened: -1 } } })],
    ['a fractional count', GITLAB_REMOTE, GITLAB_ISSUES_URL, () => json({ statistics: { counts: { opened: 1.5 } } })],
    ['a count above the safe integers', GITHUB_REMOTE, GITHUB_PULLS_URL, () => reply(200, '{"total_count":9007199254740993}')],
    ['a GitLab body without statistics.counts', GITLAB_REMOTE, GITLAB_ISSUES_URL, () => json({ statistics: { opened: 1 } })],
    ['a missing X-Total header', GITLAB_REMOTE, GITLAB_PULLS_URL, () => json([])],
    ['an X-Total that is not a plain number', GITLAB_REMOTE, GITLAB_PULLS_URL, () => json([], { 'X-Total': '5e2' })],
    ['a negative X-Total', GITLAB_REMOTE, GITLAB_PULLS_URL, () => json([], { 'X-Total': '-1' })],
    ['an X-Total above the safe integers', GITLAB_REMOTE, GITLAB_PULLS_URL, () => json([], { 'X-Total': '9007199254740993' })],
    ['a fetcher rejection', GITLAB_REMOTE, GITLAB_ISSUES_URL, () => Promise.reject(new TypeError('net::ERR_BLOCKED_BY_CLIENT'))],
    ['a body that fails to read', GITHUB_REMOTE, GITHUB_ISSUES_URL, () => ({ status: 200, headers: new Headers(), text: () => Promise.reject(new Error('reset')) })],
  ])('returns UNAVAILABLE for %s', async (_, remote, url, route) => {
    const fetch = fetcher({ ...good, [url]: route });
    await expect(getHostCounts(remote, deps(fetch))).resolves.toEqual({ kind: 'UNAVAILABLE' });
  });

  it.each([
    [GITHUB_REMOTE, { kind: 'OK', issues: 60, pulls: 2 }],
    [GITLAB_REMOTE, { kind: 'OK', issues: 12, pulls: 5 }],
  ])('returns the counts for %s when every reply is good', async (remote, expected) => {
    await expect(getHostCounts(remote, deps(fetcher(good)))).resolves.toEqual(expected);
  });

  it('returns UNAVAILABLE and aborts a request still pending after 10 seconds', async () => {
    vi.useFakeTimers();
    const fetch = fetcher({ ...good, [GITHUB_ISSUES_URL]: () => new Promise<HostResponse>(() => {}) });
    let result: unknown;
    void getHostCounts(GITHUB_REMOTE, deps(fetch)).then((r) => (result = r));

    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toEqual({ kind: 'UNAVAILABLE' });
    const signal = fetch.mock.calls.find(([url]) => url === GITHUB_ISSUES_URL)![1].signal!;
    expect(signal.aborted).toBe(true);
  });

  it('counts the time to read the body against the 10 seconds', async () => {
    vi.useFakeTimers();
    const stuck: HostResponse = { status: 200, headers: new Headers(), text: () => new Promise<string>(() => {}) };
    const fetch = fetcher({ ...good, [GITLAB_ISSUES_URL]: () => stuck });
    const pending = getHostCounts(GITLAB_REMOTE, deps(fetch));
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await expect(pending).resolves.toEqual({ kind: 'UNAVAILABLE' });
  });
});

describe('concurrency', () => {
  it('keeps at most 4 requests in flight across calls', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<Fetcher>(() => new Promise<HostResponse>(() => {}));
    const calls = Array.from({ length: 10 }, () => getHostCounts(GITHUB_REMOTE, deps(fetch)));

    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(4);

    // Each timeout frees a slot for a waiting request, until all 20 have run.
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(fetch).toHaveBeenCalledTimes(8);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS * 4);
    expect(fetch).toHaveBeenCalledTimes(20);
    for (const result of await Promise.all(calls)) expect(result).toEqual({ kind: 'UNAVAILABLE' });
  });

  it('starts a waiting request as soon as one finishes', async () => {
    const answers: ((response: HostResponse) => void)[] = [];
    const fetch = vi.fn<Fetcher>(() => new Promise<HostResponse>((resolve) => answers.push(resolve)));
    const calls = Array.from({ length: 3 }, () => getHostCounts(GITLAB_REMOTE, deps(fetch)));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));

    answers[0]!(json({ statistics: { counts: { opened: 1 } } }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
    answers[1]!(json([], { 'X-Total': '2' }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(6));
    for (const answer of answers.slice(2)) answer(json([], { 'X-Total': '0' }));
    await expect(calls[0]).resolves.toEqual({ kind: 'OK', issues: 1, pulls: 2 });
    await Promise.all(calls);
  });
});

describe('credentials', () => {
  const credential = { username: 'me', password: PASSWORD };

  it.each([
    [GITHUB_REMOTE, 'github.com', 'Owner/repo.name', githubOk, GITHUB_API],
    [GITLAB_REMOTE, 'gitlab.com', 'group/sub/proj', gitlabOk, GITLAB_API],
  ])('sends the credential for %s only as a Bearer header to its own API base', async (remote, host, repoPath, make, base) => {
    const fetch = make();
    const d = deps(fetch, credential);
    expect((await getHostCounts(remote, d)).kind).toBe('OK');
    expect(d.fillCredential).toHaveBeenCalledTimes(1);
    expect(d.fillCredential).toHaveBeenCalledWith(host, repoPath);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url, auth] of authOf(fetch)) {
      expect(url.startsWith(`${base}/`)).toBe(true);
      expect(auth).toBe(`Bearer ${PASSWORD}`);
    }
  });

  it('sends no Authorization header when no helper answers', async () => {
    const fetch = githubOk();
    expect((await getHostCounts(GITHUB_REMOTE, deps(fetch, null))).kind).toBe('OK');
    for (const [, auth] of authOf(fetch)) expect(auth).toBeNull();
  });

  it('sends no Authorization header when the lookup rejects', async () => {
    const fetch = gitlabOk();
    const d = deps(fetch);
    d.fillCredential.mockRejectedValue(new Error('boom'));
    expect((await getHostCounts(GITLAB_REMOTE, d)).kind).toBe('OK');
    for (const [, auth] of authOf(fetch)) expect(auth).toBeNull();
  });

  it('looks the credential up again on every call', async () => {
    const d = deps(githubOk(), credential);
    await getHostCounts(GITHUB_REMOTE, d);
    await getHostCounts(GITHUB_REMOTE, d);
    expect(d.fillCredential).toHaveBeenCalledTimes(2);
  });

  it('never puts the password in an export or a result', async () => {
    const results = [
      await getHostCounts(GITHUB_REMOTE, deps(githubOk(), credential)),
      await getHostCounts(GITLAB_REMOTE, deps(gitlabOk(), credential)),
      await getHostCounts(GITHUB_REMOTE, deps(fetcher({}), credential)),
    ];
    expect(results.map((r) => r.kind)).toEqual(['OK', 'OK', 'UNAVAILABLE']);
    expect(JSON.stringify(results)).not.toContain(PASSWORD);
    for (const [name, value] of Object.entries(hostCounts)) {
      expect(name).not.toContain(PASSWORD);
      expect(JSON.stringify(value) ?? '').not.toContain(PASSWORD);
      expect(typeof value === 'function' ? '' : String(value)).not.toContain(PASSWORD);
    }
  });
});

describe('the real fillCredential', () => {
  let scanRoot = '';

  beforeEach(() => {
    scanRoot = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-scan-root-'));
  });

  afterEach(() => {
    rmSync(scanRoot, { recursive: true, force: true });
  });

  const keys = (value: UserCredentialKeys) => vi.mocked(resolveUserCredentialKeys).mockResolvedValue(value);
  const run = (remote: string, fetch: Fetcher) =>
    getHostCounts(remote, { fetch, readSettings: () => ({ showHostCounts: true }) });

  it("runs git with only the user's helpers, outside every repo, and sends the password it returns", async () => {
    keys({ helpers: ['osxkeychain'], username: 'me' });
    git.stdout = `protocol=https\nhost=github.com\nusername=me\npassword=${PASSWORD}\n`;
    const fetch = githubOk();

    expect((await run(GITHUB_REMOTE, fetch)).kind).toBe('OK');

    expect(resolveUserCredentialKeys).toHaveBeenCalledWith('https://github.com/Owner/repo.name', {});
    expect(git.calls).toHaveLength(1);
    const { args, options, stdin } = git.calls[0]!;
    // runGit's ADR-0006 options come first; the credential options start with
    // the reset that drops every helper git found elsewhere.
    const reset = args.indexOf('credential.helper=');
    expect(args[reset - 1]).toBe('-c');
    expect(args.slice(reset - 1)).toEqual([
      '-c',
      'credential.helper=',
      '-c',
      'credential.helper=osxkeychain',
      '-c',
      'credential.useHttpPath=false',
      '-c',
      'credential.username=me',
      'credential',
      'fill',
    ]);
    expect(args.findIndex((arg) => arg.startsWith('credential.helper='))).toBe(reset);
    for (const flag of ['--local', '--worktree', '--file']) expect(args).not.toContain(flag);
    expect(args).toContain('core.askPass=');

    const cwd = options.cwd;
    expect(cwd).not.toBe(process.cwd());
    for (const repo of [process.cwd(), scanRoot]) {
      const relative = path.relative(repo, cwd);
      expect(relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))).toBe(false);
    }
    expect(existsSync(cwd)).toBe(false);
    expect(options.env).toMatchObject({ GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never' });

    expect(stdin).toBe('protocol=https\nhost=github.com\n\n');
    for (const [, auth] of authOf(fetch)) expect(auth).toBe(`Bearer ${PASSWORD}`);
  });

  it('adds the path to stdin only when useHttpPath is true', async () => {
    keys({ helpers: [], useHttpPath: 'true' });
    await run(GITLAB_REMOTE, gitlabOk());
    expect(git.calls[0]!.stdin).toBe('protocol=https\nhost=gitlab.com\npath=group/sub/proj\n\n');
  });

  it('runs the request unauthenticated when no helper answers', async () => {
    git.stdout = 'protocol=https\nhost=gitlab.com\n';
    const fetch = gitlabOk();
    expect((await run(GITLAB_REMOTE, fetch)).kind).toBe('OK');
    expect(git.calls).toHaveLength(1);
    for (const [, auth] of authOf(fetch)) expect(auth).toBeNull();
  });
});

describe('the e2e network log', () => {
  let dir = '';

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-host-counts-log-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes one host-only line per request', async () => {
    const file = path.join(dir, 'net.log');
    vi.stubEnv(E2E_NET_LOG, file);
    await getHostCounts(GITLAB_REMOTE, deps(gitlabOk(), { username: 'me', password: PASSWORD }));

    const lines = readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as unknown);
    expect(lines).toEqual(['host-counts-request gitlab.com', 'host-counts-request gitlab.com']);
  });

  it('writes nothing when the setting is off', async () => {
    const file = path.join(dir, 'net.log');
    vi.stubEnv(E2E_NET_LOG, file);
    await getHostCounts(GITLAB_REMOTE, deps(gitlabOk(), null, false));
    expect(existsSync(file)).toBe(false);
  });
});
