// A job that ends runs its plugin's card views once, for the job's repo only,
// with that repo's names from one fresh `readdir` (ADR-0060). The runner, the
// `readdir` and git are stubs, so each test sees every call the step makes.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: vi.fn() },
  dialog: { showMessageBox: vi.fn() },
  shell: { openExternal: vi.fn() },
}));
vi.mock('../../src/main/git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/git/runGit')>()),
  runGit: vi.fn(),
}));

import { runGit } from '../../src/main/git/runGit';
import {
  registerPluginIpc,
  runCardViewsOnJobEnd,
  type JobEndCardViewsDeps,
  type PluginIpcDeps,
} from '../../src/main/plugins/pluginIpc';
import type { PluginRegistry } from '../../src/main/plugins/registry';
import type { FinishedScan } from '../../src/main/scan/ipc';
import { createPool } from '../../src/main/scan/pool';
import type { PluginCardResult, PluginDescribe, PluginRecord, PluginRunResult, PluginStatus } from '../../src/shared/types';

const runGitMock = vi.mocked(runGit);

const PLUGIN = '/plugins/flows';
const OTHER_PLUGIN = '/plugins/other';
const REPO = '/code/app';
const OTHER_REPO = '/code/other';
const SCAN_ID = 7;
const DESCRIBE: PluginDescribe = {
  contributions: [
    // Applies only once the job has written `.flows.yaml`.
    { kind: 'repo.card', id: 'card', view: 'summary', when: { files: ['.flows.yaml'] } },
    { kind: 'repo.card', id: 'always', view: 'plain' },
    // Waits for its page to open, never called when a job ends.
    { kind: 'repo.card', id: 'lazy', view: 'lazy', statusOnRefresh: false },
  ],
};
const STATUS: PluginRunResult<PluginStatus> = {
  ok: true,
  value: { protocolVersion: 0, primitives: [{ type: 'badge', label: 'Flows', tone: 'success' }] },
};

const record = (pluginPath: string): PluginRecord => ({
  path: pluginPath,
  kind: 'folder',
  enabled: true,
  approvedHashes: { command: 'c1', manifest: 'm1' },
  protocolVersion: 1,
});

beforeEach(() => {
  runGitMock.mockReset();
});

function setup(options: { finished?: boolean; describe?: PluginDescribe } = {}) {
  const plugins: PluginRecord[] = [record(PLUGIN), record(OTHER_PLUGIN)];
  const cards: PluginCardResult[] = [];
  const scan: FinishedScan = {
    scanId: SCAN_ID,
    // The scan saw no `.flows.yaml` in either repo.
    repos: [
      { realpath: REPO, topLevelNames: ['.git'] },
      { realpath: OTHER_REPO, topLevelNames: ['.git', '.flows.yaml'] },
    ],
    sendCardResult: (message) => cards.push(message),
  };
  const runPlugin = vi.fn(async (_request: unknown): Promise<PluginRunResult<unknown>> => STATUS);
  const readdir = vi.fn(async (_folder: string) => ['.git', '.flows.yaml']);
  const resolveDescribe = vi.fn<PluginRegistry['resolveDescribe']>(() => ({ ok: true, describe: options.describe ?? DESCRIBE }));
  const deps: JobEndCardViewsDeps = {
    listPlugins: () => plugins,
    resolveDescribe,
    runner: { runPlugin } as unknown as JobEndCardViewsDeps['runner'],
    pool: createPool(2),
    lastFinishedScan: () => (options.finished === false ? null : scan),
    readdir,
  };
  const end = (repo: string | null, pluginPath = PLUGIN) => runCardViewsOnJobEnd(deps, { key: { pluginPath }, repo });
  const requests = () => runPlugin.mock.calls.map(([request]) => request);
  return { plugins, cards, runPlugin, readdir, resolveDescribe, deps, end, requests };
}

describe('runCardViewsOnJobEnd', () => {
  it("calls only that plugin's card views for that repo, matched against fresh names, and sends each to the scan's window", async () => {
    const t = setup();
    await t.end(REPO);

    expect(t.readdir.mock.calls).toEqual([[REPO]]);
    expect(t.requests()).toEqual([
      { pluginPath: PLUGIN, verb: 'status', viewId: 'summary', repoRealpath: REPO },
      { pluginPath: PLUGIN, verb: 'status', viewId: 'plain', repoRealpath: REPO },
    ]);
    expect(t.cards).toEqual([
      { scanId: SCAN_ID, pluginPath: PLUGIN, viewId: 'summary', repoRealpath: REPO, result: STATUS },
      { scanId: SCAN_ID, pluginPath: PLUGIN, viewId: 'plain', repoRealpath: REPO, result: STATUS },
    ]);
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('matches when rules against the names readdir returns, not the names the scan kept', async () => {
    const t = setup();
    t.readdir.mockResolvedValueOnce(['.git']);
    await t.end(OTHER_REPO);
    // The scan saw `.flows.yaml` in this repo, but the job removed it.
    expect(t.requests()).toEqual([{ pluginPath: PLUGIN, verb: 'status', viewId: 'plain', repoRealpath: OTHER_REPO }]);
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('runs no readdir and no call when every card view is statusOnRefresh: false', async () => {
    const t = setup({ describe: { contributions: [DESCRIBE.contributions[2]!] } });
    await t.end(REPO);
    expect(t.readdir).not.toHaveBeenCalled();
    expect(t.runPlugin).not.toHaveBeenCalled();
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it.each<[string, (t: ReturnType<typeof setup>) => Promise<void>]>([
    ['a job with no repo', (t) => t.end(null)],
    ['a repo missing from the last finished scan', (t) => t.end('/code/gone')],
  ])('does nothing for %s', async (_case, run) => {
    const t = setup();
    await run(t);
    expect(t.readdir).not.toHaveBeenCalled();
    expect(t.runPlugin).not.toHaveBeenCalled();
    expect(t.cards).toEqual([]);
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('does nothing when no scan has finished', async () => {
    const t = setup({ finished: false });
    await t.end(REPO);
    expect(t.readdir).not.toHaveBeenCalled();
    expect(t.runPlugin).not.toHaveBeenCalled();
    expect(t.cards).toEqual([]);
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['not stored', (t) => t.plugins.splice(0, 1)],
    ['disabled', (t) => (t.plugins[0] = { ...t.plugins[0]!, enabled: false })],
    ['not approved', (t) => (t.plugins[0] = { ...t.plugins[0]!, approvedHashes: null })],
  ])('does nothing when the plugin is %s', async (_case, change) => {
    const t = setup();
    change(t);
    await t.end(REPO);
    expect(t.readdir).not.toHaveBeenCalled();
    expect(t.runPlugin).not.toHaveBeenCalled();
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('does nothing when resolveDescribe gives no describe', async () => {
    const t = setup();
    t.resolveDescribe.mockReturnValueOnce({ ok: false, kind: 'STALE', message: 'No describe.' });
    await t.end(REPO);
    expect(t.readdir).not.toHaveBeenCalled();
    expect(t.runPlugin).not.toHaveBeenCalled();
  });

  it('does nothing when the readdir fails', async () => {
    const t = setup();
    t.readdir.mockRejectedValueOnce(Object.assign(new Error('gone'), { code: 'ENOENT' }));
    await t.end(REPO);
    expect(t.readdir).toHaveBeenCalledTimes(1);
    expect(t.runPlugin).not.toHaveBeenCalled();
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('calls nothing when the plugin is disabled while the readdir runs', async () => {
    const t = setup();
    t.readdir.mockImplementationOnce(async () => {
      t.plugins[0] = { ...t.plugins[0]!, enabled: false };
      return ['.git'];
    });
    await t.end(REPO);
    expect(t.runPlugin).not.toHaveBeenCalled();
  });

  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['removed', (t) => t.plugins.splice(0, 1)],
    ['disabled', (t) => (t.plugins[0] = { ...t.plugins[0]!, enabled: false })],
    ['approved again at other hashes', (t) => (t.plugins[0] = { ...t.plugins[0]!, approvedHashes: { command: 'c2', manifest: 'm2' } })],
  ])('drops a result that ends after the plugin is %s', async (_case, change) => {
    const t = setup();
    let release!: () => void;
    t.runPlugin.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(STATUS);
        }),
    );
    const done = t.end(REPO);
    await vi.waitFor(() => expect(t.runPlugin).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(t.cards).toHaveLength(1));
    change(t);
    release();
    await done;
    expect(t.cards.map((card) => card.viewId)).toEqual(['plain']);
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('runs its calls in the pool it is given', async () => {
    const t = setup();
    const pool = createPool(1);
    const run = vi.spyOn(pool, 'run');
    await runCardViewsOnJobEnd({ ...t.deps, pool }, { key: { pluginPath: PLUGIN }, repo: REPO });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("the plugin IPC's onJobEnded", () => {
  function wired() {
    const plugins: PluginRecord[] = [record(PLUGIN)];
    const cards: PluginCardResult[] = [];
    let sendFails = false;
    const runPlugin = vi.fn(async (): Promise<PluginRunResult<unknown>> => STATUS);
    const readdir = vi.fn(async () => ['.flows.yaml']);
    const pluginIpc = registerPluginIpc({
      ipcMain: { handle: () => undefined },
      showOpenDialog: vi.fn(),
      registry: { resolveDescribe: () => ({ ok: true, describe: DESCRIBE }) } as unknown as PluginRegistry,
      listPlugins: () => plugins,
      runner: { runPlugin, latestDescribe: () => null, nextDescribe: vi.fn() } as unknown as PluginIpcDeps['runner'],
      scannedRepos: { get: () => undefined },
      runningScan: () => null,
      pool: createPool(2),
      lastFinishedScan: () => ({
        scanId: SCAN_ID,
        repos: [{ realpath: REPO, topLevelNames: [] }],
        sendCardResult: (message) => {
          if (sendFails) throw new Error('send failed');
          cards.push(message);
        },
      }),
      readdir,
    });
    return { pluginIpc, cards, runPlugin, readdir, failSends: () => (sendFails = true) };
  }

  it('runs the card views with the readdir and registry it was given', async () => {
    const t = wired();
    t.pluginIpc.onJobEnded({ key: { pluginPath: PLUGIN }, repo: REPO });
    await t.pluginIpc.jobEndCardsIdle();
    expect(t.readdir.mock.calls).toEqual([[REPO]]);
    expect(t.cards.map((card) => [card.scanId, card.viewId, card.repoRealpath])).toEqual([
      [SCAN_ID, 'summary', REPO],
      [SCAN_ID, 'plain', REPO],
    ]);
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('logs a failed run and does not throw to the poller', async () => {
    const t = wired();
    t.failSends();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => t.pluginIpc.onJobEnded({ key: { pluginPath: PLUGIN }, repo: REPO })).not.toThrow();
      await expect(t.pluginIpc.jobEndCardsIdle()).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledWith('Could not run the card views of a finished job', expect.objectContaining({ message: 'send failed' }));
    } finally {
      error.mockRestore();
    }
  });
});
