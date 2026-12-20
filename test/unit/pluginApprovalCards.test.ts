// Drives `plugins:approve` through the real scan IPC, the real `runScan` and
// the real plugin IPC, with a stubbed walk, a stubbed git and a stubbed
// runner, so each test sees which plugin calls an approval makes and what the
// window that started the last scan is sent (ADR-0059).

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: vi.fn() },
  dialog: { showMessageBox: vi.fn() },
  shell: { openExternal: vi.fn() },
}));
vi.mock('../../src/main/git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/git/runGit')>()),
  runGit: vi.fn(),
  locateGit: () => '/usr/bin/git',
}));

import { runGit } from '../../src/main/git/runGit';
import { registerPluginIpc, type OpenPageDeps, type PluginIpcDeps } from '../../src/main/plugins/pluginIpc';
import type { PluginRegistry } from '../../src/main/plugins/registry';
import { fakeGit } from '../../src/main/scan/__tests__/fakeGit';
import { registerScanIpc, type ScanEventTarget } from '../../src/main/scan/ipc';
import { runScan } from '../../src/main/scan/orchestrator';
import type { walkRoots } from '../../src/main/scan/walker';
import {
  IPC_CHANNELS,
  type PluginApprovedHashes,
  type PluginCardResult,
  type PluginDescribe,
  type PluginRecord,
  type PluginRunResult,
  type PluginStatus,
  type ScanEvent,
} from '../../src/shared/types';

const runGitMock = vi.mocked(runGit);

const PLUGIN = '/plugins/flows';
const FLOWS = '/code/flows';
const OTHER_FLOWS = '/code/flows-2';
const PLAIN = '/code/plain';
const HASHES: PluginApprovedHashes = { command: 'c1', manifest: 'm1' };
const DESCRIBE: PluginDescribe = {
  contributions: [
    { kind: 'repo.card', id: 'card', view: 'summary', when: { files: ['.flows.yaml'] } },
    // Waits for its page to open, never called on approval.
    { kind: 'repo.card', id: 'lazy', view: 'lazy', statusOnRefresh: false },
  ],
};
const STATUS: PluginRunResult<PluginStatus> = {
  ok: true,
  value: { protocolVersion: 0, primitives: [{ type: 'badge', label: 'Example', tone: 'success' }] },
};

type RunPlugin = OpenPageDeps['runner']['runPlugin'];

const found = (realpath: string, entryNames: string[]) => ({
  name: realpath.slice(realpath.lastIndexOf('/') + 1),
  path: realpath,
  realpath,
  gitKind: 'dir' as const,
  entryNames,
});

beforeEach(() => {
  runGitMock.mockReset();
  runGitMock.mockImplementation(fakeGit());
});

function setup(repos = [found(FLOWS, ['.git', '.flows.yaml']), found(PLAIN, ['.git'])]) {
  const plugins: PluginRecord[] = [{ path: PLUGIN, kind: 'folder', enabled: false, approvedHashes: null }];
  const walk = vi.fn<typeof walkRoots>(async (_roots, _options, onRepo) => {
    for (const repo of repos) onRepo(repo);
  });
  const runPlugin = vi.fn<RunPlugin>(async () => STATUS);
  const runner: PluginIpcDeps['runner'] = {
    runPlugin,
    latestDescribe: () => null,
    nextDescribe: () => ({ settled: new Promise(() => {}), cancel: () => {} }),
  };

  let startScan!: (event: { sender: ScanEventTarget }) => void;
  const scan = registerScanIpc({
    ipcMain: { on: (_channel, listener) => (startScan = listener) },
    getSettings: () => ({ roots: ['/code'], skipList: [], ignorePatterns: [] }),
    runScan: (request, emit, deps) => runScan(request, emit, { ...deps, walk, homeDir: '/nonexistent-home' }),
    onScanResult: async () => undefined,
    plugins: { listPlugins: () => plugins, runner, ensureShellEnv: async () => ({}) },
  });

  const registry = {
    addPickedPlugin: vi.fn(),
    getReview: vi.fn(),
    confirmWarning: vi.fn(),
    approve: vi.fn<PluginRegistry['approve']>(async (pluginPath) => {
      plugins[0] = { path: pluginPath, kind: 'folder', enabled: true, approvedHashes: HASHES };
      return { ok: true };
    }),
    disable: vi.fn<PluginRegistry['disable']>(async () => {
      plugins[0] = { ...plugins[0]!, enabled: false };
      return { ok: true };
    }),
    remove: vi.fn<PluginRegistry['remove']>(async () => {
      plugins.splice(0, 1);
      return { ok: true };
    }),
    listSummaries: vi.fn(),
    reviewedDescribe: vi.fn(),
    resolveDescribe: vi.fn<PluginRegistry['resolveDescribe']>(() => ({ ok: true, describe: DESCRIBE })),
  };
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const pluginIpc = registerPluginIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    showOpenDialog: vi.fn(),
    registry: registry as unknown as PluginRegistry,
    listPlugins: () => plugins,
    runner,
    scannedRepos: { get: () => undefined },
    runningScan: scan.running,
    pool: scan.pool,
    lastFinishedScan: scan.lastFinished,
  });

  const events: ScanEvent[] = [];
  const cards: PluginCardResult[] = [];
  let closed = false;
  let sendFails = false;
  const sender: ScanEventTarget = {
    send: (channel, message) => {
      if (channel === IPC_CHANNELS.pluginCardResult && sendFails) throw new Error('send failed');
      if (channel === IPC_CHANNELS.pluginCardResult) cards.push(message as PluginCardResult);
      else events.push(message as ScanEvent);
    },
    isDestroyed: () => closed,
  };
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
  const scanIds = () => events.flatMap((event) => (event.type === 'scanStarted' ? [event.scanId] : []));
  return {
    plugins,
    walk,
    runPlugin,
    registry,
    cards,
    scanIds,
    pluginIpc,
    closeWindow: () => (closed = true),
    failCardSends: () => (sendFails = true),
    startScan: () => startScan({ sender }),
    finishScan: async () => {
      startScan({ sender });
      await scan.idle();
    },
    idle: scan.idle,
    approve: () => invoke(IPC_CHANNELS.pluginsApprove, PLUGIN, HASHES),
    invoke,
  };
}

const statusCalls = (runPlugin: ReturnType<typeof setup>['runPlugin']) => runPlugin.mock.calls.map(([request]) => request);

describe('approving a plugin runs its card views once (ADR-0059)', () => {
  it('calls each applicable view for the last finished scan, sends to its window, and runs no walk and no git', async () => {
    const t = setup();
    await t.finishScan();
    // The plugin was not enabled when the scan ran, so it made no call.
    expect(t.runPlugin).not.toHaveBeenCalled();
    const [scanId] = t.scanIds();
    t.walk.mockClear();
    runGitMock.mockClear();

    await expect(t.approve()).resolves.toEqual({ ok: true });
    await t.pluginIpc.approvalCardsIdle();

    expect(statusCalls(t.runPlugin)).toEqual([{ pluginPath: PLUGIN, verb: 'status', viewId: 'summary', repoRealpath: FLOWS }]);
    expect(t.cards).toEqual([{ scanId, pluginPath: PLUGIN, viewId: 'summary', repoRealpath: FLOWS, result: STATUS }]);
    expect(t.walk).not.toHaveBeenCalled();
    expect(runGitMock).not.toHaveBeenCalled();
    expect(t.scanIds()).toHaveLength(1);
    // The describe is read only once the approval succeeded.
    expect(t.registry.resolveDescribe.mock.invocationCallOrder[0]!).toBeGreaterThan(t.registry.approve.mock.invocationCallOrder[0]!);
  });

  it('waits for a running scan to finish and uses its repos and id, without starting another', async () => {
    const t = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    t.walk.mockImplementationOnce(async (_roots, _options, onRepo) => {
      onRepo(found(OTHER_FLOWS, ['.flows.yaml']));
      await gate;
    });
    t.startScan();

    await t.approve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(t.runPlugin).not.toHaveBeenCalled();

    release();
    await t.idle();
    await t.pluginIpc.approvalCardsIdle();
    const [scanId] = t.scanIds();
    expect(statusCalls(t.runPlugin)).toEqual([{ pluginPath: PLUGIN, verb: 'status', viewId: 'summary', repoRealpath: OTHER_FLOWS }]);
    expect(t.cards.map((card) => [card.scanId, card.repoRealpath])).toEqual([[scanId, OTHER_FLOWS]]);
    expect(t.walk).toHaveBeenCalledTimes(1);
    expect(t.scanIds()).toHaveLength(1);
  });

  it('makes no plugin call and starts no scan when no scan has finished', async () => {
    const t = setup();
    await expect(t.approve()).resolves.toEqual({ ok: true });
    await t.pluginIpc.approvalCardsIdle();
    expect(t.runPlugin).not.toHaveBeenCalled();
    expect(t.walk).not.toHaveBeenCalled();
    expect(t.cards).toEqual([]);
  });

  it('makes no call when the registry refuses the approval', async () => {
    const t = setup();
    await t.finishScan();
    t.registry.approve.mockResolvedValueOnce({ ok: false, error: 'NEEDS_REVIEW', message: 'Changed.' });
    await t.approve();
    await t.pluginIpc.approvalCardsIdle();
    expect(t.registry.resolveDescribe).not.toHaveBeenCalled();
    expect(t.runPlugin).not.toHaveBeenCalled();
  });

  it('makes no call when resolveDescribe gives no describe', async () => {
    const t = setup();
    await t.finishScan();
    t.registry.resolveDescribe.mockReturnValueOnce({ ok: false, kind: 'STALE', message: 'No describe.' });
    await t.approve();
    await t.pluginIpc.approvalCardsIdle();
    expect(t.runPlugin).not.toHaveBeenCalled();
  });

  it('makes no call when the stored plugin is not enabled after the approval', async () => {
    const t = setup();
    await t.finishScan();
    t.registry.approve.mockResolvedValueOnce({ ok: true });
    await t.approve();
    await t.pluginIpc.approvalCardsIdle();
    expect(t.runPlugin).not.toHaveBeenCalled();
  });

  it('makes no call when the plugin is disabled while it waits for the running scan', async () => {
    const t = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    t.walk.mockImplementationOnce(async (_roots, _options, onRepo) => {
      onRepo(found(FLOWS, ['.flows.yaml']));
      await gate;
    });
    t.startScan();
    await t.approve();
    await t.invoke(IPC_CHANNELS.pluginsDisable, PLUGIN);
    release();
    await t.idle();
    await t.pluginIpc.approvalCardsIdle();
    expect(t.runPlugin).not.toHaveBeenCalled();
  });

  it('sends nothing to a window that has closed', async () => {
    const t = setup();
    await t.finishScan();
    t.closeWindow();
    await t.approve();
    await t.pluginIpc.approvalCardsIdle();
    expect(t.runPlugin).toHaveBeenCalledOnce();
    expect(t.cards).toEqual([]);
  });

  it('logs a failed card call run and still reports the approval', async () => {
    const t = setup();
    await t.finishScan();
    t.failCardSends();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(t.approve()).resolves.toEqual({ ok: true });
      await expect(t.pluginIpc.approvalCardsIdle()).resolves.toBeUndefined();
      expect(t.runPlugin).toHaveBeenCalledOnce();
      expect(error).toHaveBeenCalledWith('Could not run the card views of an approved plugin', expect.objectContaining({ message: 'send failed' }));
    } finally {
      error.mockRestore();
    }
  });

  it.each<[string, (t: ReturnType<typeof setup>) => unknown]>([
    ['disabled', (t) => t.invoke(IPC_CHANNELS.pluginsDisable, PLUGIN)],
    ['removed', (t) => t.invoke(IPC_CHANNELS.pluginsRemove, PLUGIN)],
    [
      'approved again at other hashes',
      async (t) => {
        t.plugins[0] = { ...t.plugins[0]!, approvedHashes: { command: 'c2', manifest: 'm2' } };
      },
    ],
  ])('drops the results of calls that end after the plugin is %s', async (_case, change) => {
    const t = setup([found(FLOWS, ['.flows.yaml']), found(OTHER_FLOWS, ['.flows.yaml'])]);
    await t.finishScan();
    const answers = new Map<string, () => void>();
    t.runPlugin.mockImplementation(
      (request) =>
        new Promise((resolve) => {
          answers.set((request as { repoRealpath: string }).repoRealpath, () => resolve(STATUS));
        }),
    );

    await t.approve();
    await vi.waitFor(() => expect(answers.size).toBe(2));
    answers.get(FLOWS)!();
    await vi.waitFor(() => expect(t.cards).toHaveLength(1));

    await change(t);
    answers.get(OTHER_FLOWS)!();
    await t.pluginIpc.approvalCardsIdle();
    expect(t.cards.map((card) => card.repoRealpath)).toEqual([FLOWS]);
  });
});
