// Drives the `plugins:*` handlers with a fake `ipcMain`, a fake picker and a
// mocked registry, so each test sees exactly which registry calls a request
// reaches. `plugins:openLink` runs the real openPluginLink on a mocked Electron.
// The `jobs:markOpened` cases use the real jobStore in a temp folder.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  getFocusedWindow: vi.fn(),
  showMessageBox: vi.fn(),
  openExternal: vi.fn(),
  invoke: vi.fn(),
  exposeInMainWorld: vi.fn(),
}));

// `ipcRenderer` and `contextBridge` serve the preload, which one test loads.
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: electron.getFocusedWindow },
  dialog: { showMessageBox: electron.showMessageBox },
  shell: { openExternal: electron.openExternal },
  ipcRenderer: { invoke: electron.invoke, send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
}));

beforeEach(() => {
  vi.clearAllMocks();
});
import type { FolderPickResult } from '../../src/main/ipc/settingsHandlers';
import { createJobStore } from '../../src/main/persistence/jobStore';
import { JobPoller, type JobPollerDeps } from '../../src/main/plugins/jobPoller';
import { SETTINGS_LIST_CAP, SettingsListCapError } from '../../src/main/persistence/settingsStore';
import {
  registerPluginIpc,
  registerPluginJobIpc,
  type OpenPageDeps,
  type PluginIpcDeps,
  type PluginJobIpcDeps,
} from '../../src/main/plugins/pluginIpc';
import type { PluginRegistry } from '../../src/main/plugins/registry';
import type { ScannedRepo } from '../../src/main/scannedRepos';
import { createPool } from '../../src/main/scan/pool';
import * as pageInputCache from '../../src/main/plugins/pageInputCache';
import * as statusCache from '../../src/main/plugins/statusCache';
import {
  IPC_CHANNELS,
  type PageInputCacheEntry,
  type PluginDescribe,
  type PluginJobRecord,
  type PluginRecord,
  type PluginReview,
  type RepoDashboardApi,
} from '../../src/shared/types';

// Taken from the IPC deps, because only the runner's own test may import the runner (ADR-0047 clause 9).
type NextDescribe = PluginIpcDeps['runner']['nextDescribe'];

const STALE_CHANGE ={ ok: false, error: 'STALE', message: 'No plugin is stored at that path.' };
const staleReview = (path: string) => ({ stage: 'refused', path, error: 'STALE', message: 'No plugin is stored at that path.' });

function setup(initial: PluginRecord[] = []) {
  const plugins = [...initial];
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const showOpenDialog = vi.fn(
    async (_event: unknown, _options: unknown): Promise<FolderPickResult> => ({ canceled: true, filePaths: [] }),
  );
  const reviewedDescribe = vi.fn<PluginRegistry['reviewedDescribe']>(() => null);
  const registry = {
    addPickedPlugin: vi.fn<PluginRegistry['addPickedPlugin']>(async (absPath) => {
      plugins.push({ path: absPath, kind: 'folder', enabled: false, approvedHashes: null });
      return { ok: true, kind: 'folder' };
    }),
    getReview: vi.fn<PluginRegistry['getReview']>(),
    confirmWarning: vi.fn<PluginRegistry['confirmWarning']>(),
    approve: vi.fn<PluginRegistry['approve']>(),
    disable: vi.fn<PluginRegistry['disable']>(async () => ({ ok: true })),
    remove: vi.fn<PluginRegistry['remove']>(async () => ({ ok: true })),
    listSummaries: vi.fn<PluginRegistry['listSummaries']>(async () => []),
    reviewedDescribe,
    // Follows the real rule from the two mocks: the runner's describe, else
    // the reviewed one at the stored hashes. `pluginRegistry.test.ts` covers
    // the real one.
    resolveDescribe: vi.fn<PluginRegistry['resolveDescribe']>((pluginPath) => {
      const hashes = plugins.find((plugin) => plugin.path === pluginPath)?.approvedHashes ?? null;
      const describe: PluginDescribe | null =
        runner.latestDescribe(pluginPath) ?? (hashes === null ? null : reviewedDescribe(pluginPath, hashes));
      return describe === null ? { ok: false, kind: 'STALE', message: 'No describe.' } : { ok: true, describe };
    }),
  };
  const runner = {
    runPlugin: vi.fn<OpenPageDeps['runner']['runPlugin']>(async () => PAGE_STATUS),
    latestDescribe: vi.fn<OpenPageDeps['runner']['latestDescribe']>(() => PAGE_DESCRIBE),
    nextDescribe: vi.fn<NextDescribe>(() => ({ settled: new Promise(() => {}), cancel: () => {} })),
  };
  const scannedRepos = { get: vi.fn((realpath: unknown) => (realpath === '/repos/a' ? ({} as ScannedRepo) : undefined)) };
  const runningScan = vi.fn<() => Promise<unknown> | null>(() => null);
  registerPluginIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    showOpenDialog,
    registry,
    listPlugins: () => plugins,
    runner,
    scannedRepos,
    runningScan,
    pool: createPool(),
    lastFinishedScan: () => null,
  });
  const event = { sender: 'window' };
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!(event, ...args);
  const registryCalls = () => Object.values(registry).reduce((sum, fn) => sum + fn.mock.calls.length, 0);
  return { plugins, handlers, showOpenDialog, registry, runner, runningScan, event, invoke, registryCalls };
}

const PAGE_DESCRIBE = {
  contributions: [
    { kind: 'repo.page', id: 'detail', view: 'detail-view' },
    { kind: 'nav.page', id: 'home', view: 'home-view' },
  ],
};
const PAGE_STATUS = { ok: true as const, value: { protocolVersion: 0 as const, primitives: [] } };

const GUARDED = [
  { channel: IPC_CHANNELS.pluginsReview, stale: staleReview },
  { channel: IPC_CHANNELS.pluginsConfirmWarning, stale: staleReview },
  { channel: IPC_CHANNELS.pluginsApprove, stale: () => STALE_CHANGE },
  { channel: IPC_CHANNELS.pluginsDisable, stale: () => STALE_CHANGE },
  { channel: IPC_CHANNELS.pluginsRemove, stale: () => STALE_CHANGE },
];

describe('plugins:pick', () => {
  it('opens a picker that takes a file or a folder, on the asking window', async () => {
    const { invoke, showOpenDialog, event } = setup();
    await invoke(IPC_CHANNELS.pluginsPick);
    expect(showOpenDialog.mock.calls).toEqual([[event, { properties: ['openFile', 'openDirectory'] }]]);
  });

  it.each([
    { name: 'a cancelled dialog', result: { canceled: true, filePaths: ['/ghost'] } },
    { name: 'a dialog with no path', result: { canceled: false, filePaths: [] } },
  ])('stores nothing after $name', async ({ result }) => {
    const { invoke, showOpenDialog, registryCalls, plugins } = setup();
    showOpenDialog.mockResolvedValueOnce(result);
    await expect(invoke(IPC_CHANNELS.pluginsPick)).resolves.toEqual({ canceled: true });
    expect(registryCalls()).toBe(0);
    expect(plugins).toEqual([]);
  });

  it('returns the refusal message and nothing else when the registry refuses the path', async () => {
    const { invoke, showOpenDialog, registry } = setup();
    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/tmp/notes.txt'] });
    registry.addPickedPlugin.mockResolvedValueOnce({ ok: false, message: 'Pick a folder.' });
    await expect(invoke(IPC_CHANNELS.pluginsPick)).resolves.toEqual({ ok: false, message: 'Pick a folder.' });
    expect(registry.addPickedPlugin.mock.calls).toEqual([['/tmp/notes.txt']]);
  });

  it('turns a full plugin list into a message', async () => {
    const { invoke, showOpenDialog, registry } = setup();
    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/p/one-more'] });
    registry.addPickedPlugin.mockRejectedValueOnce(new SettingsListCapError());
    await expect(invoke(IPC_CHANNELS.pluginsPick)).resolves.toEqual({
      ok: false,
      message: `You can add at most ${SETTINGS_LIST_CAP} plugins.`,
    });
  });

  it('passes on any other registry error', async () => {
    const { invoke, showOpenDialog, registry } = setup();
    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/p/lint'] });
    registry.addPickedPlugin.mockRejectedValueOnce(new Error('disk full'));
    await expect(invoke(IPC_CHANNELS.pluginsPick)).rejects.toThrow('disk full');
  });

  it('returns a message when the added plugin is gone before main reads it back', async () => {
    const { invoke, showOpenDialog, registry } = setup();
    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/p/lint'] });
    registry.addPickedPlugin.mockResolvedValueOnce({ ok: true, kind: 'folder' });
    await expect(invoke(IPC_CHANNELS.pluginsPick)).resolves.toEqual({
      ok: false,
      message: 'No plugin is stored at that path.',
    });
  });
});

describe('the channels that take a plugin path (ADR-0047 clause 8)', () => {
  const stored: PluginRecord = { path: '/p/lint', kind: 'folder', enabled: false, approvedHashes: null };

  it.each(GUARDED.flatMap(({ channel, stale }) =>
    [undefined, 42, null, { path: '/p/lint' }, ['/p/lint']].map((value) => ({ channel, stale, value })),
  ))('$channel returns STALE for the non-string $value and calls no registry function', async ({ channel, stale, value }) => {
    const { invoke, registryCalls } = setup([stored]);
    await expect(invoke(channel, value, { command: 'c1' })).resolves.toEqual(stale(''));
    expect(registryCalls()).toBe(0);
  });

  it.each(GUARDED)('$channel returns STALE for a path that is not stored and calls no registry function', async ({ channel, stale }) => {
    const { invoke, registryCalls } = setup([stored]);
    await expect(invoke(channel, '/p/other', { command: 'c1' })).resolves.toEqual(stale('/p/other'));
    expect(registryCalls()).toBe(0);
  });

  it('disable and remove reach the registry for a stored path', async () => {
    const { invoke, registry } = setup([stored]);
    await expect(invoke(IPC_CHANNELS.pluginsDisable, '/p/lint')).resolves.toEqual({ ok: true });
    await expect(invoke(IPC_CHANNELS.pluginsRemove, '/p/lint')).resolves.toEqual({ ok: true });
    expect(registry.disable.mock.calls).toEqual([['/p/lint']]);
    expect(registry.remove.mock.calls).toEqual([['/p/lint']]);
  });
});

describe('plugins:openLink', () => {
  it('opens a confirmed https link through the real openPluginLink, with no registry call', async () => {
    const { invoke, registryCalls } = setup();
    electron.getFocusedWindow.mockReturnValueOnce(null);
    electron.showMessageBox.mockResolvedValueOnce({ response: 1 });
    await expect(invoke(IPC_CHANNELS.pluginsOpenLink, 'https://user:pw@host/')).resolves.toEqual({ ok: true });
    expect(electron.showMessageBox.mock.calls[0]![0].message).toContain('https://user:pw@host/');
    expect(electron.openExternal.mock.calls).toEqual([['https://user:pw@host/']]);
    expect(registryCalls()).toBe(0);
  });

  it('refuses a non-https link without a dialog', async () => {
    const { invoke } = setup();
    await expect(invoke(IPC_CHANNELS.pluginsOpenLink, 'file:///etc/passwd')).resolves.toEqual({
      ok: false,
      reason: 'REFUSED',
    });
    expect(electron.showMessageBox).not.toHaveBeenCalled();
    expect(electron.openExternal).not.toHaveBeenCalled();
  });
});

describe('plugins:openPage', () => {
  const enabled: PluginRecord = { path: '/p/lint', kind: 'executable', enabled: true, approvedHashes: { command: 'c1' } };

  it.each([
    { name: 'a non-string path', args: [42, 'detail', '/repos/a'] },
    { name: 'a non-string page id', args: ['/p/lint', { id: 'detail' }, '/repos/a'] },
    { name: 'a missing page id', args: ['/p/lint'] },
    { name: 'a non-string repo', args: ['/p/lint', 'detail', ['/repos/a']] },
    { name: 'a null repo', args: ['/p/lint', 'detail', null] },
  ])('returns STALE for $name and calls no runner', async ({ args }) => {
    const { invoke, runner } = setup([enabled]);
    await expect(invoke(IPC_CHANNELS.pluginsOpenPage, ...args)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(runner.runPlugin).not.toHaveBeenCalled();
    expect(runner.latestDescribe).not.toHaveBeenCalled();
  });

  it('runs a repo.page view through the runner it was given, against the scan it was given', async () => {
    const { invoke, runner } = setup([enabled]);
    await expect(invoke(IPC_CHANNELS.pluginsOpenPage, '/p/lint', 'detail', '/repos/a')).resolves.toEqual(PAGE_STATUS);
    expect(runner.runPlugin.mock.calls).toEqual([
      [{ pluginPath: '/p/lint', verb: 'status', viewId: 'detail-view', repoRealpath: '/repos/a' }],
    ]);
    await expect(invoke(IPC_CHANNELS.pluginsOpenPage, '/p/lint', 'detail', '/repos/b')).resolves.toMatchObject({ kind: 'STALE' });
    expect(runner.runPlugin).toHaveBeenCalledTimes(1);
  });

  it('stores card results in the real statusCache', async () => {
    const { invoke, runner } = setup([enabled]);
    runner.latestDescribe.mockReturnValue({
      contributions: [...PAGE_DESCRIBE.contributions, { kind: 'repo.card', id: 'slow', view: 'slow-view', statusOnRefresh: false }],
    });
    statusCache.clear();
    await invoke(IPC_CHANNELS.pluginsOpenPage, '/p/lint', 'detail', '/repos/a');
    expect(statusCache.get({ pluginPath: '/p/lint', viewId: 'slow-view', repoRealpath: '/repos/a' })?.result).toEqual(PAGE_STATUS);
    statusCache.clear();
  });
});

describe('pages opened with input and the real pageInputCache (ADR-0069 clauses 5, 9 and 10)', () => {
  const HASHES = { command: 'c1', manifest: 'm1' };
  const TASKS: PluginRecord = { path: '/p/tasks', kind: 'folder', enabled: true, approvedHashes: HASHES, protocolVersion: 1 };
  const TASKS_DESCRIBE: PluginDescribe = {
    contributions: [
      { kind: 'repo.page', id: 'task', view: 'task-view', inputs: ['task', 'mode'] },
      { kind: 'nav.page', id: 'find', view: 'find-view', inputs: ['q'] },
      { kind: 'repo.card', id: 'slow', view: 'slow-view', statusOnRefresh: false },
    ],
  } as PluginDescribe;
  const OK = { ok: true as const, value: { protocolVersion: 1 as const, primitives: [{ type: 'badge', label: 'Task t-1' }] } } as PageResultFixture;
  type PageResultFixture = Awaited<ReturnType<OpenPageDeps['runner']['runPlugin']>>;
  const ctx = { hashes: HASHES, enabled: true, declaredInputs: ['task', 'mode', 'q'] };
  const taskArgs = (input: Record<string, string>) => ({ pluginPath: TASKS.path, viewId: 'task-view', repoRealpath: '/repos/a', input });

  function pageSetup() {
    const t = setup([{ ...TASKS }]);
    t.runner.latestDescribe.mockReturnValue(TASKS_DESCRIBE);
    t.runner.runPlugin.mockImplementation(async () => OK);
    return t;
  }

  beforeEach(() => {
    pageInputCache.__resetPageInputCache();
    statusCache.clear();
  });

  afterEach(() => {
    pageInputCache.__resetPageInputCache();
    statusCache.clear();
  });

  describe('disable and remove', () => {
    it.each([IPC_CHANNELS.pluginsDisable, IPC_CHANNELS.pluginsRemove])('%s clears the cached inputs of that plugin only', async (channel) => {
      const { invoke } = pageSetup();
      const entry = { result: OK as PageInputCacheEntry['result'], cachedAt: 1, hashes: HASHES, inputKeys: ['task'] };
      pageInputCache.putCachedPageResult(TASKS.path, 'task-view', '/repos/a', { task: 't-1' }, entry);
      pageInputCache.putCachedPageResult('/p/other', 'task-view', '/repos/a', { task: 't-1' }, entry);
      await expect(invoke(channel, TASKS.path)).resolves.toEqual({ ok: true });
      expect(pageInputCache.getCachedPageResult(taskArgs({ task: 't-1' }), ctx)).toBeUndefined();
      expect(pageInputCache.getCachedPageResult({ ...taskArgs({ task: 't-1' }), pluginPath: '/p/other' }, ctx)).toEqual(entry);
    });

    it.each([
      [IPC_CHANNELS.pluginsDisable, 'disable'],
      [IPC_CHANNELS.pluginsRemove, 'remove'],
    ] as const)('%s keeps the cached inputs when the registry refuses', async (channel, call) => {
      const { invoke, registry } = pageSetup();
      registry[call].mockResolvedValueOnce({ ok: false, error: 'STALE', message: 'gone' } as never);
      const entry = { result: OK as PageInputCacheEntry['result'], cachedAt: 1, hashes: HASHES, inputKeys: ['task'] };
      pageInputCache.putCachedPageResult(TASKS.path, 'task-view', '/repos/a', { task: 't-1' }, entry);
      await invoke(channel, TASKS.path);
      expect(pageInputCache.getCachedPageResult(taskArgs({ task: 't-1' }), ctx)).toEqual(entry);
    });
  });

  describe('plugins:openPage', () => {
    it('puts an ok repo.page result with the time in ms, the stored hashes and the input keys', async () => {
      const { invoke, runner } = pageSetup();
      const before = Date.now();
      await expect(invoke(IPC_CHANNELS.pluginsOpenPage, TASKS.path, 'task', '/repos/a', { task: 't-1', mode: 'x' })).resolves.toEqual(OK);
      const after = Date.now();
      const cached = pageInputCache.getCachedPageResult(taskArgs({ mode: 'x', task: 't-1' }), ctx);
      expect(cached).toEqual({ result: OK, cachedAt: expect.any(Number), hashes: HASHES, inputKeys: ['task', 'mode'] });
      expect(cached!.cachedAt).toBeGreaterThanOrEqual(before);
      expect(cached!.cachedAt).toBeLessThanOrEqual(after);
      // The card view ran with no input and went only to statusCache.
      expect(runner.runPlugin).toHaveBeenCalledTimes(2);
      expect(pageInputCache.getCachedPageResult({ ...taskArgs({ task: 't-1', mode: 'x' }), viewId: 'slow-view' }, ctx)).toBeUndefined();
      expect(statusCache.get({ pluginPath: TASKS.path, viewId: 'slow-view', repoRealpath: '/repos/a' })?.result).toEqual(OK);
    });

    it('puts an ok nav.page result under no repo', async () => {
      const { invoke } = pageSetup();
      await invoke(IPC_CHANNELS.pluginsOpenPage, TASKS.path, 'find', undefined, { q: 'bug' });
      expect(pageInputCache.getCachedPageResult({ pluginPath: TASKS.path, viewId: 'find-view', repoRealpath: null, input: { q: 'bug' } }, ctx)).toMatchObject({
        result: OK,
        inputKeys: ['q'],
      });
    });

    it.each([
      ['an error result', { ok: false, kind: 'TIMEOUT', message: 'slow', stderr: '' }],
      ['a STALE result', { ok: false, kind: 'STALE', message: 'gone', stderr: '' }],
      ['a NEEDS_REVIEW result', { ok: false, kind: 'NEEDS_REVIEW', message: 'hashes', stderr: '' }],
    ] as const)('puts nothing for %s', async (_, failure) => {
      const { invoke, runner } = pageSetup();
      runner.runPlugin.mockImplementation(async () => failure);
      await expect(invoke(IPC_CHANNELS.pluginsOpenPage, TASKS.path, 'task', '/repos/a', { task: 't-1' })).resolves.toEqual(failure);
      expect(pageInputCache.getCachedPageResult(taskArgs({ task: 't-1' }), ctx)).toBeUndefined();
    });

    it('puts nothing when the runner rejects', async () => {
      const { invoke, runner } = pageSetup();
      runner.runPlugin.mockRejectedValue(new Error('bug'));
      await expect(invoke(IPC_CHANNELS.pluginsOpenPage, TASKS.path, 'task', '/repos/a', { task: 't-1' })).resolves.toMatchObject({ ok: false, kind: 'SPAWN' });
      expect(pageInputCache.getCachedPageResult(taskArgs({ task: 't-1' }), ctx)).toBeUndefined();
    });

    it.each([
      ['empty input', {}],
      ['no input', undefined],
    ])('puts nothing for %s', async (_, input) => {
      const { invoke } = pageSetup();
      await expect(invoke(IPC_CHANNELS.pluginsOpenPage, TASKS.path, 'task', '/repos/a', input)).resolves.toEqual(OK);
      expect(pageInputCache.getCachedPageResult(taskArgs({}), ctx)).toBeUndefined();
    });

    it.each([
      ['disabled', (record: PluginRecord) => ({ ...record, enabled: false })],
      ['approved at other hashes', (record: PluginRecord) => ({ ...record, approvedHashes: { command: 'c2', manifest: 'm1' } })],
      ['left with no approved hashes', (record: PluginRecord) => ({ ...record, approvedHashes: null })],
    ])('puts nothing when the plugin is %s while the call runs', async (_, change) => {
      const t = pageSetup();
      t.runner.runPlugin.mockImplementation(async (call) => {
        if ('viewId' in call && call.viewId === 'task-view') t.plugins[0] = change(t.plugins[0]!);
        return OK;
      });
      await expect(t.invoke(IPC_CHANNELS.pluginsOpenPage, TASKS.path, 'task', '/repos/a', { task: 't-1' })).resolves.toEqual(OK);
      // Asked with the hashes of the open, so only a missing put explains `undefined`.
      expect(pageInputCache.getCachedPageResult(taskArgs({ task: 't-1' }), ctx)).toBeUndefined();
    });

    it('puts nothing when the plugin is removed while the call runs', async () => {
      const t = pageSetup();
      t.runner.runPlugin.mockImplementation(async () => {
        t.plugins.length = 0;
        return OK;
      });
      await t.invoke(IPC_CHANNELS.pluginsOpenPage, TASKS.path, 'task', '/repos/a', { task: 't-1' });
      expect(pageInputCache.getCachedPageResult(taskArgs({ task: 't-1' }), ctx)).toBeUndefined();
    });
  });

  describe('plugins:cachedPage', () => {
    async function cachedSetup() {
      const t = pageSetup();
      await t.invoke(IPC_CHANNELS.pluginsOpenPage, TASKS.path, 'task', '/repos/a', { task: 't-1', mode: 'x' });
      t.runner.runPlugin.mockClear();
      const ask = async (request: unknown) => t.invoke(IPC_CHANNELS.pluginsCachedPage, request);
      const request = { pluginPath: TASKS.path, pageId: 'task', repoRealpath: '/repos/a', input: { mode: 'x', task: 't-1' } };
      return { ...t, ask, request };
    }

    it('returns the cached entry when every check passes, and spawns nothing', async () => {
      const { ask, request, runner } = await cachedSetup();
      await expect(ask(request)).resolves.toEqual({
        entry: { result: OK, cachedAt: expect.any(Number), hashes: HASHES, inputKeys: ['task', 'mode'] },
      });
      expect(runner.runPlugin).not.toHaveBeenCalled();
    });

    it('returns a nav.page entry for a request with no repo', async () => {
      const t = pageSetup();
      await t.invoke(IPC_CHANNELS.pluginsOpenPage, TASKS.path, 'find', undefined, { q: 'bug' });
      t.runner.runPlugin.mockClear();
      const reply = await t.invoke(IPC_CHANNELS.pluginsCachedPage, { pluginPath: TASKS.path, pageId: 'find', input: { q: 'bug' } });
      expect(reply).toMatchObject({
        entry: { result: OK, inputKeys: ['q'] },
      });
      expect(t.runner.runPlugin).not.toHaveBeenCalled();
    });

    it.each([
      ['a request that is not an object', () => 'nope'],
      ['a request with no plugin path', (r: Record<string, unknown>) => ({ ...r, pluginPath: 7 })],
      ['a request with a non-string page id', (r: Record<string, unknown>) => ({ ...r, pageId: ['task'] })],
      ['a request with a non-string repo', (r: Record<string, unknown>) => ({ ...r, repoRealpath: ['/repos/a'] })],
      ['a plugin that is not stored', (r: Record<string, unknown>) => ({ ...r, pluginPath: '/p/ghost' })],
      ['a page the describe does not declare', (r: Record<string, unknown>) => ({ ...r, pageId: 'gone' })],
      ['a card id in place of a page id', (r: Record<string, unknown>) => ({ ...r, pageId: 'slow' })],
      ['a repo not in the latest scan', (r: Record<string, unknown>) => ({ ...r, repoRealpath: '/repos/b' })],
      ['a repo.page with no repo', (r: Record<string, unknown>) => ({ ...r, repoRealpath: undefined })],
      ['a key the page does not declare', (r: Record<string, unknown>) => ({ ...r, input: { task: 't-1', mode: 'x', other: 'y' } })],
      ['a non-string input value', (r: Record<string, unknown>) => ({ ...r, input: { task: 1, mode: 'x' } })],
      ['an input that is an array', (r: Record<string, unknown>) => ({ ...r, input: ['t-1', 'x'] })],
      ['an input that is a string', (r: Record<string, unknown>) => ({ ...r, input: 't-1' })],
      ['a value past the length limit', (r: Record<string, unknown>) => ({ ...r, input: { task: 'x'.repeat(201), mode: 'x' } })],
      ['an input of another value', (r: Record<string, unknown>) => ({ ...r, input: { task: 't-2', mode: 'x' } })],
      ['empty input', (r: Record<string, unknown>) => ({ ...r, input: {} })],
    ])('returns no entry for %s, and spawns nothing', async (_, change) => {
      const { ask, request, runner } = await cachedSetup();
      await expect(ask(change(request))).resolves.toEqual({ entry: null });
      expect(runner.runPlugin).not.toHaveBeenCalled();
      // A refused request leaves the entry of the real request alone.
      await expect(ask(request)).resolves.toMatchObject({ entry: { result: OK } });
    });

    it('returns no entry for a nav.page asked with a repo, and spawns nothing', async () => {
      const t = pageSetup();
      await t.invoke(IPC_CHANNELS.pluginsOpenPage, TASKS.path, 'find', undefined, { q: 'bug' });
      t.runner.runPlugin.mockClear();
      const request = { pluginPath: TASKS.path, pageId: 'find', input: { q: 'bug' } };
      const ask = async (r: unknown) => t.invoke(IPC_CHANNELS.pluginsCachedPage, r);
      await expect(ask({ ...request, repoRealpath: '/repos/a' })).resolves.toEqual({ entry: null });
      expect(t.runner.runPlugin).not.toHaveBeenCalled();
      await expect(ask(request)).resolves.toMatchObject({ entry: { result: OK } });
    });

    it.each([
      ['the plugin has no describe this session', (t: Awaited<ReturnType<typeof cachedSetup>>) => t.runner.latestDescribe.mockReturnValue(null)],
      [
        'the plugin is stored as version 0',
        (t: Awaited<ReturnType<typeof cachedSetup>>) => {
          t.plugins[0] = { ...t.plugins[0]!, protocolVersion: 0 };
        },
      ],
    ])('returns no entry when %s, spawns nothing, and keeps the entry', async (_, change) => {
      const t = await cachedSetup();
      change(t);
      await expect(t.ask(t.request)).resolves.toEqual({ entry: null });
      expect(t.runner.runPlugin).not.toHaveBeenCalled();
      t.plugins[0] = { ...TASKS };
      t.runner.latestDescribe.mockReturnValue(TASKS_DESCRIBE);
      await expect(t.ask(t.request)).resolves.toMatchObject({ entry: { result: OK } });
    });

    it('returns no entry, and drops it, when the plugin has no approved hashes', async () => {
      const { ask, request, plugins, runner } = await cachedSetup();
      plugins[0] = { ...plugins[0]!, approvedHashes: null };
      await expect(ask(request)).resolves.toEqual({ entry: null });
      plugins[0] = { ...plugins[0]!, approvedHashes: HASHES };
      await expect(ask(request)).resolves.toEqual({ entry: null });
      expect(runner.runPlugin).not.toHaveBeenCalled();
    });

    it('returns no entry, and drops it, when the plugin is no longer enabled', async () => {
      const { ask, request, plugins, runner } = await cachedSetup();
      plugins[0] = { ...plugins[0]!, enabled: false };
      await expect(ask(request)).resolves.toEqual({ entry: null });
      plugins[0] = { ...plugins[0]!, enabled: true };
      await expect(ask(request)).resolves.toEqual({ entry: null });
      expect(runner.runPlugin).not.toHaveBeenCalled();
    });

    it('returns no entry, and drops it, when the stored hashes changed', async () => {
      const { ask, request, plugins, runner } = await cachedSetup();
      plugins[0] = { ...plugins[0]!, approvedHashes: { command: 'c2', manifest: 'm1' } };
      await expect(ask(request)).resolves.toEqual({ entry: null });
      plugins[0] = { ...plugins[0]!, approvedHashes: HASHES };
      await expect(ask(request)).resolves.toEqual({ entry: null });
      expect(runner.runPlugin).not.toHaveBeenCalled();
    });

    it('returns no entry, and drops it, when the page no longer declares a key of the cached input', async () => {
      const { ask, request, runner } = await cachedSetup();
      const withoutMode = {
        contributions: TASKS_DESCRIBE.contributions.map((page) => (page.id === 'task' ? { ...page, inputs: ['task'] } : page)),
      } as PluginDescribe;
      runner.latestDescribe.mockReturnValue(withoutMode);
      await expect(ask(request)).resolves.toEqual({ entry: null });
      runner.latestDescribe.mockReturnValue(TASKS_DESCRIBE);
      await expect(ask(request)).resolves.toEqual({ entry: null });
      expect(runner.runPlugin).not.toHaveBeenCalled();
    });

    it('the preload exposes cachedPage, which sends plugins:cachedPage with a copy of the request and returns the reply', async () => {
      // A fresh import, so the preload calls exposeInMainWorld after the
      // `beforeEach` cleared the mocks, and again for the next test that loads it.
      vi.resetModules();
      await import('../../src/preload/preload');
      vi.resetModules();
      const [, api] = electron.exposeInMainWorld.mock.calls.at(-1) as [string, RepoDashboardApi];
      electron.invoke.mockResolvedValueOnce({ entry: null });
      const request = { pluginPath: TASKS.path, pageId: 'task', repoRealpath: '/repos/a', input: { task: 't-1' }, extra: 'dropped' };
      await expect(api.plugins.cachedPage(request)).resolves.toEqual({ entry: null });
      expect(electron.invoke.mock.calls).toEqual([
        ['plugins:cachedPage', { pluginPath: TASKS.path, pageId: 'task', repoRealpath: '/repos/a', input: { task: 't-1' } }],
      ]);
    });
  });
});

describe('plugins:contributions', () => {
  const LINT: PluginRecord = { path: '/p/lint', kind: 'folder', enabled: true, approvedHashes: { command: 'c1', manifest: 'm1' } };
  const SIZE: PluginRecord = { path: '/p/size', kind: 'executable', enabled: true, approvedHashes: { command: 'c2' } };
  const lintDescribe: PluginDescribe = { contributions: [{ kind: 'repo.card', id: 'card', title: 'Lint', view: 'summary' }] };
  const sizeDescribe: PluginDescribe = { contributions: [{ kind: 'nav.page', id: 'sizes', title: 'Sizes', view: 'sizes' }] };

  /** A `nextDescribe` whose waits the test settles by hand. */
  function manualDescribe() {
    const settle: ((describe: PluginDescribe | null) => void)[] = [];
    const cancel = vi.fn();
    const nextDescribe = vi.fn<NextDescribe>(() => ({
      settled: new Promise((resolve) => settle.push(resolve)),
      cancel,
    }));
    return { nextDescribe, cancel, settle: (describe: PluginDescribe | null) => settle.shift()!(describe) };
  }

  it('leaves out a disabled plugin and one never approved, and spawns nothing', async () => {
    const { invoke, runner } = setup([
      { ...LINT, enabled: false },
      { path: '/p/new', kind: 'folder', enabled: true, approvedHashes: null },
      SIZE,
    ]);
    runner.latestDescribe.mockImplementation((path) => (path === SIZE.path ? sizeDescribe : lintDescribe));
    await expect(invoke(IPC_CHANNELS.pluginsContributions)).resolves.toEqual([
      { path: SIZE.path, contributions: sizeDescribe.contributions },
    ]);
    expect(runner.latestDescribe.mock.calls).toEqual([[SIZE.path]]);
    expect(runner.runPlugin).not.toHaveBeenCalled();
  });

  it('uses the latest describe when the runner has one, in stored order, and spawns nothing', async () => {
    const { invoke, runner, registry } = setup([SIZE, LINT]);
    runner.latestDescribe.mockImplementation((path) => (path === SIZE.path ? sizeDescribe : lintDescribe));
    registry.reviewedDescribe.mockReturnValue({ contributions: [] });
    await expect(invoke(IPC_CHANNELS.pluginsContributions)).resolves.toEqual([
      { path: SIZE.path, contributions: sizeDescribe.contributions },
      { path: LINT.path, contributions: lintDescribe.contributions },
    ]);
    expect(registry.reviewedDescribe).not.toHaveBeenCalled();
    expect(runner.runPlugin).not.toHaveBeenCalled();
  });

  it('falls back to the describe approved at the stored hashes, and spawns nothing', async () => {
    const { invoke, runner, registry } = setup([LINT]);
    runner.latestDescribe.mockReturnValue(null);
    registry.reviewedDescribe.mockImplementation((_path, hashes) =>
      hashes.command === 'c1' && hashes.manifest === 'm1' ? lintDescribe : null,
    );
    await expect(invoke(IPC_CHANNELS.pluginsContributions)).resolves.toEqual([
      { path: LINT.path, contributions: lintDescribe.contributions },
    ]);
    expect(registry.reviewedDescribe.mock.calls).toEqual([[LINT.path, LINT.approvedHashes]]);
    expect(runner.runPlugin).not.toHaveBeenCalled();
  });

  it('leaves out a plugin whose stored hashes no longer match its approved describe, and spawns nothing', async () => {
    const { invoke, runner, registry } = setup([{ ...LINT, approvedHashes: { command: 'c9', manifest: 'm1' } }]);
    runner.latestDescribe.mockReturnValue(null);
    registry.reviewedDescribe.mockImplementation((_path, hashes) => (hashes.command === 'c1' ? lintDescribe : null));
    await expect(invoke(IPC_CHANNELS.pluginsContributions)).resolves.toEqual([]);
    expect(runner.nextDescribe).not.toHaveBeenCalled();
    expect(runner.runPlugin).not.toHaveBeenCalled();
  });

  it('waits for the describe the running scan settles, and never starts one', async () => {
    const { invoke, runner, runningScan } = setup([LINT, SIZE]);
    const manual = manualDescribe();
    runner.nextDescribe.mockImplementation(manual.nextDescribe);
    runner.latestDescribe.mockImplementation((path) => (path === SIZE.path ? sizeDescribe : null));
    runningScan.mockReturnValue(new Promise(() => {}));

    let answer: unknown;
    const reply = Promise.resolve(invoke(IPC_CHANNELS.pluginsContributions)).then((value) => (answer = value));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answer).toBeUndefined();
    expect(manual.nextDescribe.mock.calls).toEqual([[LINT.path]]);

    manual.settle(lintDescribe);
    await reply;
    expect(answer).toEqual([
      { path: LINT.path, contributions: lintDescribe.contributions },
      { path: SIZE.path, contributions: sizeDescribe.contributions },
    ]);
    expect(manual.cancel).toHaveBeenCalledTimes(1);
    expect(runner.runPlugin).not.toHaveBeenCalled();
  });

  it('leaves out a plugin whose describe fails while the scan runs, and spawns nothing', async () => {
    const { invoke, runner, runningScan } = setup([LINT]);
    const manual = manualDescribe();
    runner.nextDescribe.mockImplementation(manual.nextDescribe);
    runner.latestDescribe.mockReturnValue(null);
    runningScan.mockReturnValue(new Promise(() => {}));
    const reply = invoke(IPC_CHANNELS.pluginsContributions);
    await new Promise((resolve) => setTimeout(resolve, 0));
    manual.settle(null);
    await expect(reply).resolves.toEqual([]);
    expect(manual.cancel).toHaveBeenCalledTimes(1);
    expect(runner.runPlugin).not.toHaveBeenCalled();
  });

  it('stops waiting when the scan ends with no describe for the plugin', async () => {
    const { invoke, runner, runningScan } = setup([LINT]);
    const manual = manualDescribe();
    runner.nextDescribe.mockImplementation(manual.nextDescribe);
    runner.latestDescribe.mockReturnValue(null);
    let endScan: () => void = () => {};
    runningScan.mockReturnValue(new Promise<void>((resolve) => (endScan = resolve)));
    const reply = invoke(IPC_CHANNELS.pluginsContributions);
    await new Promise((resolve) => setTimeout(resolve, 0));
    endScan();
    await expect(reply).resolves.toEqual([]);
    expect(manual.cancel).toHaveBeenCalledTimes(1);
    expect(runner.runPlugin).not.toHaveBeenCalled();
  });

  it('answers at once, with no wait, when no scan runs', async () => {
    const { invoke, runner } = setup([LINT]);
    runner.latestDescribe.mockReturnValue(null);
    await expect(invoke(IPC_CHANNELS.pluginsContributions)).resolves.toEqual([]);
    expect(runner.nextDescribe).not.toHaveBeenCalled();
    expect(runner.runPlugin).not.toHaveBeenCalled();
  });
});

describe('plugins:list', () => {
  it('returns the stored plugin records', async () => {
    const records: PluginRecord[] = [
      { path: '/p/lint', kind: 'folder', enabled: true, approvedHashes: { command: 'c1', manifest: 'm1' } },
      { path: '/p/size', kind: 'executable', enabled: false, approvedHashes: null },
    ];
    const { invoke } = setup(records);
    expect(await invoke(IPC_CHANNELS.pluginsList)).toEqual(records);
  });

  it('sends no settings values, declared or not, and leaves every other field as stored', async () => {
    const lint: PluginRecord = { path: '/p/lint', kind: 'folder', enabled: true, approvedHashes: { command: 'c1', manifest: 'm1' } };
    const size: PluginRecord = { path: '/p/size', kind: 'executable', enabled: false, approvedHashes: null };
    const { invoke } = setup([
      { ...lint, settings: { declared: 'a', undeclared: 'b' } },
      { ...size, settings: { declared: true } },
    ]);
    const listed = (await invoke(IPC_CHANNELS.pluginsList)) as PluginRecord[];
    expect(listed.some((record) => Object.hasOwn(record, 'settings'))).toBe(false);
    expect(listed).toEqual([lint, size]);
  });
});

describe('adding an executable', () => {
  it('picks, reviews, confirms the warning and approves with the reviewed hashes', async () => {
    const { invoke, showOpenDialog, registry, plugins } = setup();
    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/p/size'] });
    registry.addPickedPlugin.mockImplementationOnce(async (absPath) => {
      plugins.push({ path: absPath, kind: 'executable', enabled: false, approvedHashes: null });
      return { ok: true, kind: 'executable' };
    });
    const added: PluginRecord = { path: '/p/size', kind: 'executable', enabled: false, approvedHashes: null };
    await expect(invoke(IPC_CHANNELS.pluginsPick)).resolves.toEqual({ ok: true, plugin: added });

    registry.getReview.mockResolvedValueOnce({ stage: 'warning', path: '/p/size' });
    await expect(invoke(IPC_CHANNELS.pluginsReview, '/p/size')).resolves.toEqual({ stage: 'warning', path: '/p/size' });
    // The review step must not run the plugin: only the warning confirmation does.
    expect(registry.confirmWarning).not.toHaveBeenCalled();

    const review: PluginReview = {
      stage: 'review',
      path: '/p/size',
      kind: 'executable',
      commandPath: '/p/size',
      result: { ok: true, value: { contributions: [] } },
      hashes: { command: 'c2' },
    };
    registry.confirmWarning.mockResolvedValueOnce(review);
    await expect(invoke(IPC_CHANNELS.pluginsConfirmWarning, '/p/size')).resolves.toEqual(review);

    registry.approve.mockImplementationOnce(async (pluginPath) => {
      plugins[0] = { path: pluginPath, kind: 'executable', enabled: true, approvedHashes: { command: 'c2' } };
      return { ok: true };
    });
    await expect(invoke(IPC_CHANNELS.pluginsApprove, '/p/size', { command: 'c2' })).resolves.toEqual({ ok: true });
    expect(registry.approve.mock.calls).toEqual([['/p/size', { command: 'c2' }]]);
    expect(await invoke(IPC_CHANNELS.pluginsList)).toEqual([
      { path: '/p/size', kind: 'executable', enabled: true, approvedHashes: { command: 'c2' } },
    ]);
  });

  it('picks, reviews and approves a folder', async () => {
    const { invoke, showOpenDialog, registry } = setup();
    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/p/lint'] });
    await expect(invoke(IPC_CHANNELS.pluginsPick)).resolves.toEqual({
      ok: true,
      plugin: { path: '/p/lint', kind: 'folder', enabled: false, approvedHashes: null },
    });
    const hashes = { command: 'c1', manifest: 'm1' };
    const review: PluginReview = {
      stage: 'review',
      path: '/p/lint',
      kind: 'folder',
      commandPath: '/p/lint/bin/lint',
      result: { ok: true, value: { contributions: [] } },
      hashes,
    };
    registry.getReview.mockResolvedValueOnce(review);
    await expect(invoke(IPC_CHANNELS.pluginsReview, '/p/lint')).resolves.toEqual(review);
    registry.approve.mockResolvedValueOnce({ ok: true });
    await expect(invoke(IPC_CHANNELS.pluginsApprove, '/p/lint', hashes)).resolves.toEqual({ ok: true });
    expect(registry.getReview.mock.calls).toEqual([['/p/lint']]);
    expect(registry.approve.mock.calls).toEqual([['/p/lint', { command: 'c1', manifest: 'm1' }]]);
  });
});

describe('jobs:markOpened (ADR-0063 clauses 6, 9 and 10)', () => {
  const NOW = 1_767_000_000_000;
  const JOB_PLUGIN = '/p/jobs';
  let userDataDir: string;

  beforeEach(() => {
    userDataDir = mkdtempSync(path.join(os.tmpdir(), 'mark-opened-'));
  });

  afterEach(() => {
    rmSync(userDataDir, { recursive: true, force: true });
  });

  const record = (jobId: string): PluginJobRecord => ({
    pluginPath: JOB_PLUGIN,
    jobId,
    actionId: 'build',
    input: {},
    repo: null,
    startedAt: '2026-01-01T00:00:00.000Z',
    state: 'done',
    outcome: 'done',
    summary: 'Built.',
    history: { entries: [], dropped: 0 },
    lastOpenedAt: null,
  });

  /**
   * Registers the job channels with the real jobStore. Only a version 0
   * plugin is stored and enabled, and the job's own plugin is not stored at
   * all, so no plugin gate could let the request through.
   */
  function jobSetup() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const jobStore = createJobStore({ userDataDir });
    const submitJobCall = vi.fn();
    const v0: PluginRecord = { path: '/p/v0', kind: 'executable', enabled: true, approvedHashes: { command: 'c0' }, protocolVersion: 0 };
    const store = { get: () => ({ plugins: [v0] }), updatePlugin: vi.fn() };
    const resolveDescribe = () => ({ ok: false, kind: 'STALE', message: 'none' }) as const;
    // The real poller, so the read requests below go through the code the app runs.
    const jobPoller = new JobPoller({
      jobPool: { submitJobCall } as unknown as JobPollerDeps['jobPool'],
      jobStore,
      plugins: { getStore: () => store, resolveDescribe } as unknown as JobPollerDeps['plugins'],
      onUpdate: vi.fn(),
    });
    registerPluginJobIpc({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      getStore: (() => store) as unknown as PluginJobIpcDeps['getStore'],
      resolveDescribe,
      scannedRepos: { get: () => undefined },
      jobStore,
      jobPool: { submitJobCall } as unknown as PluginJobIpcDeps['jobPool'],
      jobPoller,
      sendJobUpdate: vi.fn(),
      now: () => NOW,
    });
    const invokeOn = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    const invoke = (...args: unknown[]) => invokeOn(IPC_CHANNELS.jobsMarkOpened, ...args);
    return { invoke, invokeOn, jobPoller, jobStore, submitJobCall, file: jobStore.file };
  }

  it('writes no file and calls no plugin for the job read requests, with only a version 0 plugin enabled', async () => {
    writeFileSync(path.join(userDataDir, 'jobs.json'), JSON.stringify([record('job-1'), { ...record('job-2'), state: 'running' }]));
    const t = jobSetup();
    const before = readFileSync(t.file);
    const key = { pluginPath: JOB_PLUGIN, jobId: 'job-1' };
    await t.jobPoller.start();
    await expect(t.invokeOn(IPC_CHANNELS.pluginListJobs)).resolves.toHaveLength(2);
    await expect(t.invokeOn(IPC_CHANNELS.pluginOpenJob, key)).resolves.toEqual({ ok: true, job: record('job-1'), events: [] });
    await expect(t.invokeOn(IPC_CHANNELS.pluginOpenJob, { ...key, jobId: 'job-9' })).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    await t.invokeOn(IPC_CHANNELS.pluginSetVisibleJobs, { keys: [key, { ...key, jobId: 'job-2' }] });
    t.jobPoller.stop();

    expect(readFileSync(t.file).equals(before)).toBe(true);
    expect(t.submitJobCall).not.toHaveBeenCalled();
  });

  it('sets the time from the app clock on a record jobs.json holds, with only a version 0 plugin enabled', async () => {
    writeFileSync(path.join(userDataDir, 'jobs.json'), JSON.stringify([record('job-1'), record('job-2')]));
    const t = jobSetup();
    const markOpened = vi.spyOn(t.jobStore, 'markOpened');
    await expect(t.invoke(JOB_PLUGIN, 'job-1')).resolves.toBe('OK');
    expect(markOpened.mock.calls).toEqual([[{ pluginPath: JOB_PLUGIN, jobId: 'job-1' }, NOW]]);
    expect(await t.jobStore.listJobs()).toEqual([{ ...record('job-1'), lastOpenedAt: NOW }, record('job-2')]);
    expect(t.submitJobCall).not.toHaveBeenCalled();
  });

  it.each([
    ['a job id', JOB_PLUGIN, 'job-9'],
    ['a plugin path', '/p/other', 'job-1'],
  ])('returns STALE and writes no file for %s that jobs.json no longer holds', async (_, pluginPath, jobId) => {
    writeFileSync(path.join(userDataDir, 'jobs.json'), JSON.stringify([record('job-1')]));
    const t = jobSetup();
    const before = readFileSync(t.file);
    await expect(t.invoke(pluginPath, jobId)).resolves.toBe('STALE');
    expect(readFileSync(t.file).equals(before)).toBe(true);
  });

  it('returns STALE and creates no jobs.json when there is none', async () => {
    const t = jobSetup();
    await expect(t.invoke(JOB_PLUGIN, 'job-1')).resolves.toBe('STALE');
    expect(existsSync(t.file)).toBe(false);
  });

  it.each([
    ['no arguments', []],
    ['a plugin path that is not text', [1, 'job-1']],
    ['a job id that is not text', [JOB_PLUGIN, { jobId: 'job-1' }]],
  ])('returns STALE and calls no markOpened for %s', async (_, args) => {
    writeFileSync(path.join(userDataDir, 'jobs.json'), JSON.stringify([record('job-1')]));
    const t = jobSetup();
    const markOpened = vi.spyOn(t.jobStore, 'markOpened');
    await expect(t.invoke(...args)).resolves.toBe('STALE');
    expect(markOpened).not.toHaveBeenCalled();
  });

  it('the preload exposes markJobOpened, which sends jobs:markOpened with the path and id and returns the reply', async () => {
    await import('../../src/preload/preload');
    const [, api] = electron.exposeInMainWorld.mock.calls.at(-1) as [string, RepoDashboardApi];
    electron.invoke.mockResolvedValueOnce('OK');
    await expect(api.jobs.markJobOpened(JOB_PLUGIN, 'job-1')).resolves.toBe('OK');
    expect(electron.invoke.mock.calls).toEqual([['jobs:markOpened', JOB_PLUGIN, 'job-1']]);
  });
});
