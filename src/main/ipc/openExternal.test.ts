import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type ScanEvent } from '../../shared/types';
import { createScannedRepos } from '../scannedRepos';
import { registerOpenExternalIpc, registerRepoPageIpc, type RepoPageIpcDeps } from './openExternal';

const shell = vi.hoisted(() => ({ openExternal: vi.fn(async () => {}) }));
vi.mock('electron', () => ({ shell }));

beforeEach(() => {
  shell.openExternal.mockReset();
  shell.openExternal.mockResolvedValue(undefined);
});

function register(openExternal?: (url: string) => Promise<void>) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  registerOpenExternalIpc({
    ipcMain: { handle: (channel, listener) => handlers.set(channel, listener) },
    ...(openExternal === undefined ? {} : { openExternal }),
  });
  expect([...handlers.keys()]).toEqual(['notes:openExternal']);
  return (url: unknown) => handlers.get(IPC_CHANNELS.notesOpenExternal)!({}, url);
}

describe('notes:openExternal', () => {
  it.each([
    { url: 'https://example.com/a?b=1', opened: 'https://example.com/a?b=1' },
    { url: 'http://example.com', opened: 'http://example.com/' },
    { url: 'mailto:me@example.com', opened: 'mailto:me@example.com' },
    { url: 'HTTPS://Example.COM/x', opened: 'https://example.com/x' },
  ])('opens $url with shell.openExternal', async ({ url, opened }) => {
    const open = register();
    await expect(open(url)).resolves.toEqual({ ok: true });
    expect(shell.openExternal.mock.calls).toEqual([[opened]]);
  });

  it.each([
    'javascript:alert(1)',
    'file:///Applications/Calculator.app',
    'vscode://file/etc/passwd',
    'ftp://example.com',
    'tel:123',
    'app://bundle/index.html',
    'data:text/html,hi',
    '/relative',
    'not a url',
    '',
    null,
    42,
    { href: 'https://example.com' },
  ])('refuses %s and opens nothing', async (url) => {
    const open = register();
    await expect(open(url)).resolves.toEqual({ ok: false, code: 'REFUSED' });
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it('answers FAILED when the system cannot open the URL', async () => {
    const open = register(async () => {
      throw new Error('no handler');
    });
    await expect(open('https://example.com')).resolves.toEqual({ ok: false, code: 'FAILED' });
  });
});

const APP = '/code/app';
const STALE = { ok: false, error: 'STALE' };

function scanWith(remotes: Record<string, string | null>): ScanEvent[] {
  return [
    { type: 'scanStarted', roots: ['/code'] },
    ...Object.entries(remotes).flatMap(([realpath, remoteUrl]): ScanEvent[] => [
      { type: 'repoFound', id: realpath, name: 'app', path: realpath, realpath, displayPath: realpath, maybeWorktree: false },
      {
        type: 'repoDetails',
        scanId: 1,
        id: realpath,
        details: {
          head: { kind: 'branch', name: 'main' },
          changes: { staged: 0, modified: 0, untracked: 0 },
          upstream: null,
          lastCommit: null,
          remoteUrl,
          webPageUrl: null,
          normalizedRemoteUrl: null,
          worktrees: [],
          projectTypes: [],
        },
      },
    ]),
    { type: 'scanFinished' },
  ];
}

/** Registers the repo page channels against a real scan index fed with `scans`, in order. */
function repoPages(scans: ScanEvent[][], overrides: Partial<Omit<RepoPageIpcDeps, 'ipcMain' | 'scannedRepos'>> = {}) {
  const scannedRepos = createScannedRepos();
  for (const event of scans.flat()) scannedRepos.observe(event);
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  registerRepoPageIpc({ ipcMain: { handle: (channel, listener) => handlers.set(channel, listener) }, scannedRepos, ...overrides });
  expect([...handlers.keys()]).toEqual(['repo:openWebPage', 'repo:openHostList']);
  return {
    scannedRepos,
    webPage: (request: unknown) => handlers.get(IPC_CHANNELS.repoOpenWebPage)!({}, request),
    hostList: (request: unknown) => handlers.get(IPC_CHANNELS.repoOpenHostList)!({}, request),
  };
}

describe('repo:openWebPage and repo:openHostList (ADR-0042 clauses 5 and 6, ADR-0043 clause 9)', () => {
  it('opens the web page of the remote the latest scan read', async () => {
    const { webPage } = repoPages([scanWith({ [APP]: 'git@github.com:o/r.git' })]);
    await expect(webPage({ realpath: APP })).resolves.toEqual({ ok: true });
    expect(shell.openExternal.mock.calls).toEqual([['https://github.com/o/r']]);
  });

  it('answers STALE and opens nothing for a realpath that is not in the latest scan', async () => {
    const { webPage, hostList } = repoPages([
      scanWith({ '/code/gone': 'git@github.com:o/gone.git' }),
      scanWith({ [APP]: 'git@github.com:o/r.git' }),
    ]);
    await expect(webPage({ realpath: '/code/gone' })).resolves.toEqual(STALE);
    await expect(hostList({ realpath: '/code/gone', kind: 'issues' })).resolves.toEqual(STALE);
    await expect(webPage({ realpath: '/code/never' })).resolves.toEqual(STALE);
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it("answers STALE and opens nothing when the repo's remote changed between scans to file:///x", async () => {
    const { webPage, hostList } = repoPages([
      scanWith({ [APP]: 'git@github.com:o/r.git' }),
      scanWith({ [APP]: 'file:///x' }),
    ]);
    await expect(webPage({ realpath: APP })).resolves.toEqual(STALE);
    await expect(hostList({ realpath: APP, kind: 'issues' })).resolves.toEqual(STALE);
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it("opens the new repo's pages when the remote changed between scans to another github.com repo", async () => {
    const { webPage, hostList } = repoPages([
      scanWith({ [APP]: 'git@github.com:o/r.git' }),
      scanWith({ [APP]: 'https://github.com/o2/r2.git' }),
    ]);
    await expect(webPage({ realpath: APP })).resolves.toEqual({ ok: true });
    await expect(hostList({ realpath: APP, kind: 'pulls' })).resolves.toEqual({ ok: true });
    expect(shell.openExternal.mock.calls).toEqual([['https://github.com/o2/r2'], ['https://github.com/o2/r2/pulls']]);
  });

  it.each([
    { remote: 'git@github.com:o/r.git', kind: 'issues', opened: 'https://github.com/o/r/issues' },
    { remote: 'git@github.com:o/r.git', kind: 'pulls', opened: 'https://github.com/o/r/pulls' },
    { remote: 'git@gitlab.com:g/sub/r.git', kind: 'issues', opened: 'https://gitlab.com/g/sub/r/-/issues' },
    { remote: 'git@gitlab.com:g/sub/r.git', kind: 'pulls', opened: 'https://gitlab.com/g/sub/r/-/merge_requests' },
  ])('opens $opened for $remote and kind $kind', async ({ remote, kind, opened }) => {
    const { hostList } = repoPages([scanWith({ [APP]: remote })]);
    await expect(hostList({ realpath: APP, kind })).resolves.toEqual({ ok: true });
    expect(shell.openExternal.mock.calls).toEqual([[opened]]);
  });

  it('answers STALE from repo:openHostList for a host other than github.com or gitlab.com', async () => {
    const { webPage, hostList } = repoPages([scanWith({ [APP]: 'git@git.example.com:o/r.git' })]);
    await expect(hostList({ realpath: APP, kind: 'issues' })).resolves.toEqual(STALE);
    await expect(hostList({ realpath: APP, kind: 'pulls' })).resolves.toEqual(STALE);
    expect(shell.openExternal).not.toHaveBeenCalled();
    // The web page itself still opens: any DNS host has one.
    await expect(webPage({ realpath: APP })).resolves.toEqual({ ok: true });
    expect(shell.openExternal.mock.calls).toEqual([['https://git.example.com/o/r']]);
  });

  it('answers STALE for a repo with no remote, or one whose details have not arrived', async () => {
    const pending: ScanEvent[] = [
      { type: 'scanStarted', roots: ['/code'] },
      { type: 'repoFound', id: '/code/new', name: 'new', path: '/code/new', realpath: '/code/new', displayPath: '/code/new', maybeWorktree: false },
    ];
    const { webPage, hostList } = repoPages([scanWith({ [APP]: null }), pending]);
    await expect(webPage({ realpath: APP })).resolves.toEqual(STALE);
    await expect(hostList({ realpath: APP, kind: 'issues' })).resolves.toEqual(STALE);
    await expect(webPage({ realpath: '/code/new' })).resolves.toEqual(STALE);
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'a bare realpath string', request: APP },
    { name: 'null', request: null },
    { name: 'a realpath that is not a string', request: { realpath: ['/code/app'] } },
    { name: 'a URL in place of the realpath', request: { url: 'https://github.com/o/r' } },
  ])('answers STALE and opens nothing for $name', async ({ request }) => {
    const { webPage, hostList } = repoPages([scanWith({ [APP]: 'git@github.com:o/r.git' })]);
    await expect(webPage(request)).resolves.toEqual(STALE);
    await expect(hostList(request)).resolves.toEqual(STALE);
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it('answers STALE from repo:openHostList for a kind other than issues or pulls', async () => {
    const buildHostListUrl = vi.fn(() => 'https://github.com/o/r/issues');
    const { hostList } = repoPages([scanWith({ [APP]: 'git@github.com:o/r.git' })], { buildHostListUrl });
    for (const kind of ['merge_requests', 'ISSUES', undefined, 1]) {
      await expect(hostList({ realpath: APP, kind })).resolves.toEqual(STALE);
    }
    expect(buildHostListUrl).not.toHaveBeenCalled();
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it.each(['http://x', 'javascript:x', 'file:///etc/passwd', 'not a url'])(
    'answers STALE and opens nothing when a builder returns %s',
    async (url) => {
      const { webPage, hostList } = repoPages([scanWith({ [APP]: 'git@github.com:o/r.git' })], {
        buildWebPageUrl: () => url,
        buildHostListUrl: () => url,
      });
      await expect(webPage({ realpath: APP })).resolves.toEqual(STALE);
      await expect(hostList({ realpath: APP, kind: 'issues' })).resolves.toEqual(STALE);
      expect(shell.openExternal).not.toHaveBeenCalled();
    },
  );

  it('hands the builders the remote from the latest scan and the requested kind', async () => {
    const buildWebPageUrl = vi.fn(() => 'https://example.com/page');
    const buildHostListUrl = vi.fn(() => 'https://example.com/list');
    const { webPage, hostList } = repoPages([scanWith({ [APP]: 'git@github.com:o/r.git' })], {
      buildWebPageUrl,
      buildHostListUrl,
    });
    await webPage({ realpath: APP });
    await hostList({ realpath: APP, kind: 'pulls' });
    expect(buildWebPageUrl.mock.calls).toEqual([['git@github.com:o/r.git']]);
    expect(buildHostListUrl.mock.calls).toEqual([['git@github.com:o/r.git', 'pulls']]);
    expect(shell.openExternal.mock.calls).toEqual([['https://example.com/page'], ['https://example.com/list']]);
  });

  it.each([
    ['repo:openWebPage', 'webPage', { realpath: APP }],
    ['repo:openHostList', 'hostList', { realpath: APP, kind: 'issues' }],
  ] as const)('%s returns STALE when the system cannot open the page', async (_channel, handler, request) => {
    shell.openExternal.mockRejectedValue(new Error('no handler'));
    const handlers = repoPages([scanWith({ [APP]: 'git@github.com:o/r.git' })]);
    await expect(handlers[handler](request)).resolves.toEqual({ ok: false, error: 'STALE' });
    expect(shell.openExternal).toHaveBeenCalledTimes(1);
  });
});
