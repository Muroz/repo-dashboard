// Drives the real IPC wiring from `appIpc.ts` against stores in a fresh temp
// userData folder and a temp HOME, as on a first launch.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IPC_CHANNELS,
  type HostCountsMessage,
  type PluginCardResult,
  type ScanEvent,
  type Settings,
  type WorktreeInfo,
} from '../../shared/types';
import { registerAppIpc } from '../appIpc';
import { runGit } from '../git/runGit';
import { getHostCounts } from '../hosts/hostCounts';
import type { FolderPickResult } from '../ipc/settingsHandlers';
import { createJobStore } from '../persistence/jobStore';
import { createNotesStore } from '../persistence/notesStore';
import { createSettingsStore } from '../persistence/settingsStore';
import { hashPluginFiles } from '../plugins/pluginHash';
import { ensureShellEnv } from '../plugins/shellEnv';
import type { ScanEventTarget } from '../scan/ipc';
import { runScan as realRunScan, type ScanRequest, type ScanResult } from '../scan/orchestrator';
import { fakeGit } from '../scan/__tests__/fakeGit';

const shell = vi.hoisted(() => ({ openPath: vi.fn(async (_p: string) => ''), openExternal: vi.fn(async () => {}) }));
// `openers.test.ts` covers what the Finder opener starts; here it only records
// the path the channel hands it.
const revealInFinder = vi.hoisted(() => vi.fn(async (_folder: string) => ({ ok: true as const })));
vi.mock('../openers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../openers')>()),
  revealInFinder,
}));
const nativeTheme = vi.hoisted(() => ({ themeSource: 'system' }));
vi.mock('electron', () => ({ shell, nativeTheme }));
vi.mock('../hosts/hostCounts', () => ({ getHostCounts: vi.fn() }));
// No test here runs real git. Most scans are fakes that run none at all.
vi.mock('../git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git/runGit')>()),
  runGit: vi.fn(async () => ({ ok: true, stdout: '' })),
}));
const runGitMock = vi.mocked(runGit);
// The real shell read would start the user's login shell. The runner then
// falls back to `process.env`.
vi.mock('../plugins/shellEnv', () => ({ ensureShellEnv: vi.fn(async () => ({})), getLoadedShellEnv: () => null }));

let base: string;
let userDataDir: string;
let homeDir: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'app-ipc-')));
  userDataDir = path.join(base, 'userData');
  homeDir = path.join(base, 'home');
  mkdirSync(homeDir);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const emptyResult = (roots: readonly string[]): ScanResult => ({
  roots: [...roots],
  repos: [],
  grouped: [],
  rootErrors: [],
  dirErrors: [],
});

async function launch(runScan?: typeof realRunScan) {
  const dirs = { userDataDir, homeDir };
  const settings = createSettingsStore(dirs);
  const notes = createNotesStore(dirs);
  await Promise.all([settings.load(), notes.load()]);

  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const listeners = new Map<string, (event: { sender: ScanEventTarget }) => void>();
  const showOpenDialog = vi.fn(
    async (_event: unknown, _options: unknown): Promise<FolderPickResult> => ({ canceled: true, filePaths: [] }),
  );
  const jobStore = createJobStore(dirs);
  const jobUpdates: unknown[][] = [];
  const window = { send: (...args: unknown[]) => void jobUpdates.push(args), isDestroyed: () => false };
  const scan = registerAppIpc({
    ipcMain: {
      handle: (channel, fn) => handlers.set(channel, fn),
      on: (channel, fn) => listeners.set(channel, fn),
    },
    getSettingsStore: () => settings,
    getNotesStore: () => notes,
    getJobStore: () => jobStore,
    jobUpdateTargets: () => [window],
    showOpenDialog,
    ...(runScan === undefined ? {} : { runScan }),
  });
  const sent: ScanEvent[] = [];
  const sentCounts: HostCountsMessage[] = [];
  const sentCards: PluginCardResult[] = [];
  const sender: ScanEventTarget = {
    send: (channel, message) => {
      if (channel === 'scan:hostCounts') sentCounts.push(message as HostCountsMessage);
      else if (channel === 'plugins:cardResult') sentCards.push(message as PluginCardResult);
      else sent.push(message as ScanEvent);
    },
    isDestroyed: () => false,
  };
  return {
    scan,
    jobStore,
    jobUpdates,
    sent,
    sentCounts,
    sentCards,
    handlers,
    showOpenDialog,
    settings,
    startScan: () => listeners.get(IPC_CHANNELS.scanStart)!({ sender }),
    pickFolder: () => handlers.get(IPC_CHANNELS.settingsAddRootViaPicker)!({ sender }),
    listCommits: (request: unknown) => handlers.get(IPC_CHANNELS.gitCommitsBetween)!({ sender }, request),
    fastForward: (request: unknown) => handlers.get(IPC_CHANNELS.repoFastForward)!({ sender }, request),
    setAllowFastForward: (on: unknown) => handlers.get(IPC_CHANNELS.settingsSetAllowFastForward)!({ sender }, on),
    getSettings: () => handlers.get(IPC_CHANNELS.settingsGet)!({ sender }) as Settings,
    setShowHostCounts: (on: unknown) => handlers.get(IPC_CHANNELS.settingsSetShowHostCounts)!({ sender }, on),
    worktreeDetails: (request: unknown) => handlers.get(IPC_CHANNELS.worktreeDetails)!({ sender }, request),
    cancelWorktreeDetails: (request: unknown) => handlers.get(IPC_CHANNELS.worktreeCancelDetails)!({ sender }, request),
    revealInFinder: (target: unknown) => handlers.get(IPC_CHANNELS.openFinder)!({ sender }, target),
    openNoteLink: (url: unknown) => handlers.get(IPC_CHANNELS.notesOpenExternal)!({ sender }, url),
    updateSettings: (patch: unknown) => handlers.get(IPC_CHANNELS.settingsUpdate)!({ sender }, patch),
  };
}

describe('the settings update channel and the theme', () => {
  it.each(['dark', 'light', 'system'] as const)(
    'saves theme %j and assigns it to nativeTheme.themeSource (ADR-0017 clause 9)',
    async (theme) => {
      const app = await launch();
      nativeTheme.themeSource = 'unset';
      await app.updateSettings({ theme });
      expect(nativeTheme.themeSource).toBe(theme);
      expect(app.settings.get().theme).toBe(theme);
    },
  );
});

describe('the plugin channels', () => {
  it('registers every plugins: channel', async () => {
    const app = await launch();
    const channels = [...app.handlers.keys()].filter((channel) => channel.startsWith('plugins:')).sort();
    expect(channels).toEqual(
      [
        'plugins:approve',
        'plugins:cachedPage',
        'plugins:confirmWarning',
        'plugins:contributions',
        'plugins:disable',
        'plugins:list',
        'plugins:openLink',
        'plugins:openPage',
        'plugins:pick',
        'plugins:remove',
        'plugins:review',
        'plugins:summaries',
      ].sort(),
    );
  });

  it('refuses a non-https plugin link without opening it', async () => {
    const app = await launch();
    shell.openExternal.mockClear();
    await expect(app.handlers.get(IPC_CHANNELS.pluginsOpenLink)!({}, 'http://example.com/')).resolves.toEqual({
      ok: false,
      reason: 'REFUSED',
    });
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it('stores a picked executable as a disabled plugin in settings.json, then removes it', async () => {
    const app = await launch();
    const plugin = path.join(base, 'size-plugin');
    writeFileSync(plugin, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const sender = { id: 'window' };
    app.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [plugin] });

    const record = { path: plugin, kind: 'executable', enabled: false, approvedHashes: null };
    await expect(app.handlers.get(IPC_CHANNELS.pluginsPick)!({ sender })).resolves.toEqual({ ok: true, plugin: record });
    expect(app.showOpenDialog.mock.calls).toEqual([[{ sender }, { properties: ['openFile', 'openDirectory'] }]]);
    expect(app.settings.get().plugins).toEqual([record]);
    expect(await app.handlers.get(IPC_CHANNELS.pluginsList)!({ sender })).toEqual([record]);
    // No describe has run, so the row is named by the file.
    expect(await app.handlers.get(IPC_CHANNELS.pluginsSummaries)!({ sender })).toEqual([
      { path: plugin, kind: 'executable', enabled: false, status: 'Needs review', name: 'size-plugin', version: null, describe: null },
    ]);
    // An executable's review stops at the warning, so nothing runs here.
    await expect(app.handlers.get(IPC_CHANNELS.pluginsReview)!({ sender }, plugin)).resolves.toEqual({
      stage: 'warning',
      path: plugin,
    });

    await expect(app.handlers.get(IPC_CHANNELS.pluginsRemove)!({ sender }, plugin)).resolves.toEqual({ ok: true });
    expect(app.settings.get().plugins).toEqual([]);
  });

  it('runs an action of a plugin approved on the review screen this session, with no describe run first', async () => {
    const app = await launch();
    const folder = path.join(base, 'jobs-plugin');
    mkdirSync(folder);
    const manifest = {
      ...JSON.parse(readFileSync(path.join(import.meta.dirname, '../../../protocol/examples/example-plugin/dashboard-plugin.json'), 'utf8')),
      command: 'plugin',
    };
    writeFileSync(path.join(folder, 'dashboard-plugin.json'), JSON.stringify(manifest));
    const log = path.join(base, 'jobs-plugin.log');
    writeFileSync(
      path.join(folder, 'plugin'),
      `#!/usr/bin/env node
require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.write(JSON.stringify({ protocolVersion: 1, jobId: 'job-1' }));
`,
      { mode: 0o755 },
    );
    await app.settings.addPlugin({ path: folder, kind: 'folder' });
    const invoke = (channel: string, ...args: unknown[]) => app.handlers.get(channel)!({}, ...args);

    const review = (await invoke(IPC_CHANNELS.pluginsReview, folder)) as { stage: string; hashes: unknown };
    expect(review.stage).toBe('review');
    await expect(invoke(IPC_CHANNELS.pluginsApprove, folder, review.hashes)).resolves.toEqual({ ok: true });
    await expect(invoke(IPC_CHANNELS.pluginsContributions)).resolves.toMatchObject([{ path: folder, actions: manifest.actions }]);
    // Settings names the row from the describe the user approved.
    await expect(invoke(IPC_CHANNELS.pluginsSummaries)).resolves.toMatchObject([
      { path: folder, status: 'Enabled', name: manifest.name, version: manifest.version, describe: { actions: manifest.actions } },
    ]);

    const request = { pluginPath: folder, actionId: 'sample-global', repo: null, input: {} };
    await expect(invoke(IPC_CHANNELS.pluginRunAction, request)).resolves.toMatchObject({ ok: true, jobId: 'job-1' });
    app.scan.jobPoller.stop();
    expect(readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).toEqual([
      ['run', 'sample-global', '--input', '{}'],
    ]);
    expect(await app.jobStore.listJobs()).toMatchObject([{ pluginPath: folder, jobId: 'job-1', state: 'running' }]);
  });
});

describe('plugin card views during a scan', () => {
  const DESCRIBE = {
    id: 'stub',
    name: 'Stub',
    version: '1.0.0',
    protocolVersion: 0,
    contributions: [
      { kind: 'repo.card', id: 'card', title: 'Card', view: 'summary' },
      { kind: 'repo.page', id: 'detail', title: 'Detail', view: 'detail-view' },
    ],
    settingsFields: [],
    capabilities: { writesFiles: false, usesNetwork: false, runsCommandsInRepos: false },
  };
  const STATUS = { protocolVersion: 0, primitives: [{ type: 'badge', label: 'ok', tone: 'success' }] };

  /** An executable plugin that logs each argv to a file next to it. */
  function writePlugin(describe: object = DESCRIBE): { file: string; calls(): string[][] } {
    const file = path.join(base, 'plugin');
    const log = `${file}.log`;
    writeFileSync(
      file,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
process.stdout.write(args[0] === 'describe' ? ${JSON.stringify(JSON.stringify(describe))} : ${JSON.stringify(JSON.stringify(STATUS))});
`,
      { mode: 0o755 },
    );
    const calls = () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as string[])
        : [];
    return { file, calls };
  }

  async function launchWithPlugin(enabled: boolean, describe: object = DESCRIBE) {
    const repo = path.join(homeDir, 'Coding', 'app');
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    const plugin = writePlugin(describe);
    vi.mocked(getHostCounts).mockResolvedValue({ kind: 'OFF' });
    const app = await launch((request, emit, deps) => {
      runGitMock.mockImplementation(fakeGit());
      return realRunScan(request, emit, { ...deps, locateGit: () => '/usr/bin/git' });
    });
    await app.settings.addPlugin({ path: plugin.file, kind: 'executable' });
    const { command } = await hashPluginFiles({ path: plugin.file, kind: 'executable' });
    await app.settings.updatePlugin(plugin.file, { enabled, approvedHashes: { command: command! } });
    return { app, repo, plugin };
  }

  it('runs an enabled plugin through the real runner and sends its result to the window that asked', async () => {
    vi.mocked(ensureShellEnv).mockClear();
    const { app, repo, plugin } = await launchWithPlugin(true);

    app.startScan();
    await app.scan.idle();

    const { scanId } = app.sent.find((event) => event.type === 'scanStarted') as { scanId: number };
    expect(app.sentCards).toEqual([
      { scanId, pluginPath: plugin.file, viewId: 'summary', repoRealpath: repo, result: { ok: true, value: STATUS } },
    ]);
    expect(plugin.calls()).toEqual([['describe'], ['status', '--view', 'summary', '--repo', repo]]);
    expect(ensureShellEnv).toHaveBeenCalled();
  });

  it('opens a page with the describe and the scan that launch produced, without a second describe', async () => {
    const { app, repo, plugin } = await launchWithPlugin(true);
    const openPage = (...args: unknown[]) => app.handlers.get(IPC_CHANNELS.pluginsOpenPage)!({}, ...args);

    // Before any scan, main has no describe and no repo, so nothing runs.
    await expect(openPage(plugin.file, 'detail', repo)).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(plugin.calls()).toEqual([]);

    app.startScan();
    await app.scan.idle();
    await expect(openPage(plugin.file, 'detail', repo)).resolves.toEqual({ ok: true, value: STATUS });
    expect(plugin.calls()).toEqual([
      ['describe'],
      ['status', '--view', 'summary', '--repo', repo],
      ['status', '--view', 'detail-view', '--repo', repo],
    ]);

    // The handler passes its fourth argument on as page input, which a
    // version 0 plugin never takes.
    await expect(openPage(plugin.file, 'detail', repo, { task: 't-1' })).resolves.toMatchObject({ ok: false, kind: 'STALE' });
    expect(plugin.calls()).toHaveLength(3);
  });

  it('answers plugins:contributions asked right after scan:start from the describe that scan runs, and starts none itself', async () => {
    const { app, plugin } = await launchWithPlugin(true);
    const contributions = () => app.handlers.get(IPC_CHANNELS.pluginsContributions)!({});

    // With no scan running and no describe yet, it answers at once with nothing.
    await expect(contributions()).resolves.toEqual([]);
    expect(plugin.calls()).toEqual([]);

    app.startScan();
    const answer = contributions();
    await expect(answer).resolves.toEqual([{ path: plugin.file, contributions: DESCRIBE.contributions }]);
    await app.scan.idle();
    expect(plugin.calls().filter(([verb]) => verb === 'describe')).toEqual([['describe']]);
  });

  it("lists the settings section from the describe the scan's runner got, and saves a value against it", async () => {
    const field = { id: 'label', label: 'Label', type: 'text' };
    const describe = {
      ...DESCRIBE,
      contributions: [...DESCRIBE.contributions, { kind: 'settings.section', id: 'prefs', title: 'Stub settings' }],
      settingsFields: [field],
    };
    const { app, plugin } = await launchWithPlugin(true, describe);
    const invoke = async (channel: string, ...args: unknown[]) => app.handlers.get(channel)!({}, ...args);

    // Before any scan, the runner has no describe, so there is no section.
    await expect(invoke(IPC_CHANNELS.settingsGetPluginSections)).resolves.toEqual([]);
    await expect(invoke(IPC_CHANNELS.settingsSetPluginValue, plugin.file, 'label', 'x')).resolves.toEqual({
      ok: false,
      error: 'STALE',
    });

    app.startScan();
    await app.scan.idle();
    await expect(invoke(IPC_CHANNELS.settingsGetPluginSections)).resolves.toEqual([
      { pluginPath: plugin.file, title: 'Stub settings', fields: [field], values: {} },
    ]);
    await expect(invoke(IPC_CHANNELS.settingsSetPluginValue, plugin.file, 'label', 'x')).resolves.toEqual({ ok: true, value: 'x' });
    expect(app.settings.getPluginSettingValues(plugin.file)).toEqual({ label: 'x' });
  });

  it('spawns nothing and sends no card result when the stored plugin is disabled', async () => {
    vi.mocked(ensureShellEnv).mockClear();
    const { app, plugin } = await launchWithPlugin(false);

    app.startScan();
    await app.scan.idle();

    expect(app.sent.some((event) => event.type === 'repoDetails')).toBe(true);
    expect(app.sentCards).toEqual([]);
    expect(plugin.calls()).toEqual([]);
    expect(ensureShellEnv).not.toHaveBeenCalled();
  });
});

describe('the job channels', () => {
  const DESCRIBE_V1 = {
    id: 'jobs',
    name: 'Jobs',
    version: '1.0.0',
    protocolVersion: 1,
    contributions: [{ kind: 'repo.card', id: 'card', title: 'Card', view: 'summary' }],
    settingsFields: [],
    capabilities: { writesFiles: false, usesNetwork: false, runsCommandsInRepos: false },
    actions: [{ id: 'build', label: 'Build', scope: 'none', cancellable: true }],
  };
  const OUTPUT: Record<string, unknown> = {
    describe: DESCRIBE_V1,
    status: { protocolVersion: 1, primitives: [] },
    run: { protocolVersion: 1, jobId: 'job-1' },
    cancel: { protocolVersion: 1, state: 'cancelling' },
  };
  const EVENT = { seq: 1, time: '2026-12-07T10:00:00Z', jobId: 'job-1', kind: 'progress', phase: 'build' };

  /** A version 1 plugin that logs each argv and prints a fixed output per verb. */
  function writeJobPlugin() {
    const file = path.join(base, 'job-plugin');
    const log = `${file}.log`;
    writeFileSync(
      file,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const output = ${JSON.stringify(OUTPUT)};
process.stdout.write(args[0] === 'events' ? ${JSON.stringify(JSON.stringify(EVENT))} + '\\n' : JSON.stringify(output[args[0]]));
`,
      { mode: 0o755 },
    );
    const calls = () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as string[])
        : [];
    return { file, calls };
  }

  it('registers the seven job channels', async () => {
    const app = await launch();
    const channels = [...app.handlers.keys()].filter((channel) => channel.startsWith('plugin:')).sort();
    expect(channels).toEqual(
      [
        'plugin:answer',
        'plugin:cancel',
        'plugin:listJobs',
        'plugin:message',
        'plugin:openJob',
        'plugin:runAction',
        'plugin:setVisibleJobs',
      ].sort(),
    );
  });

  it('runs an action through the job pool, pushes the cancel and the polled events to the window, and stops polling on disable', async () => {
    const repo = path.join(homeDir, 'Coding', 'app');
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    const plugin = writeJobPlugin();
    vi.mocked(getHostCounts).mockResolvedValue({ kind: 'OFF' });
    const app = await launch((request, emit, deps) => {
      runGitMock.mockImplementation(fakeGit());
      return realRunScan(request, emit, { ...deps, locateGit: () => '/usr/bin/git' });
    });
    await app.settings.addPlugin({ path: plugin.file, kind: 'executable' });
    const { command } = await hashPluginFiles({ path: plugin.file, kind: 'executable' });
    await app.settings.updatePlugin(plugin.file, { enabled: true, approvedHashes: { command: command! }, protocolVersion: 1 });
    // The scan's describe gives main the plugin's actions.
    app.startScan();
    await app.scan.idle();
    const invoke = (channel: string, request?: unknown) => app.handlers.get(channel)!({}, request);
    const key = { pluginPath: plugin.file, jobId: 'job-1' };

    const run = await invoke(IPC_CHANNELS.pluginRunAction, { pluginPath: plugin.file, actionId: 'build', repo: null, input: {} });
    expect(run).toMatchObject({ ok: true, jobId: 'job-1', job: { ...key, actionId: 'build', repo: null, state: 'running' } });
    expect(plugin.calls()).toContainEqual(['run', 'build', '--input', '{}']);
    expect(await app.jobStore.listJobs()).toMatchObject([{ ...key, state: 'running' }]);

    await expect(invoke(IPC_CHANNELS.pluginCancel, key)).resolves.toEqual({ ok: true });
    expect(plugin.calls()).toContainEqual(['cancel', '--job', 'job-1']);
    expect(app.jobUpdates).toEqual([['plugin:jobUpdate', { type: 'state', key, state: 'cancelling' }]]);

    // A visible job polls after one second.
    await invoke(IPC_CHANNELS.pluginSetVisibleJobs, { keys: [key] });
    await vi.waitFor(() => expect(app.jobUpdates).toHaveLength(2), { timeout: 5000 });
    expect(app.jobUpdates[1]).toEqual(['plugin:jobUpdate', { type: 'events', key, events: [EVENT], state: 'cancelling' }]);
    expect(plugin.calls()).toContainEqual(['events', '--job', 'job-1', '--after', '0']);
    await expect(invoke(IPC_CHANNELS.pluginOpenJob, key)).resolves.toMatchObject({ ok: true, events: [EVENT] });

    await expect(invoke(IPC_CHANNELS.pluginsDisable, plugin.file)).resolves.toEqual({ ok: true });
    const pollsBefore = plugin.calls().filter(([verb]) => verb === 'events').length;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(plugin.calls().filter(([verb]) => verb === 'events')).toHaveLength(pollsBefore);
    app.scan.jobPoller.stop();
  }, 15000);

  it("runs the plugin's card views for the job's repo when the poller sees the job end, with fresh names and no git", async () => {
    const repo = path.join(homeDir, 'Coding', 'app');
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    const file = path.join(base, 'setup-plugin');
    const log = `${file}.log`;
    const describe = {
      ...DESCRIBE_V1,
      contributions: [{ kind: 'repo.card', id: 'card', title: 'Card', view: 'summary', when: { files: ['.flows.yaml'] } }],
      actions: [{ id: 'setup', label: 'Set up', scope: 'repo' }],
    };
    const output = {
      describe,
      status: { protocolVersion: 1, primitives: [] },
      run: { protocolVersion: 1, jobId: 'job-1' },
    };
    const done = { seq: 1, time: '2026-12-20T10:00:00Z', jobId: 'job-1', kind: 'done', outcome: 'done', summary: 'Set up.' };
    // `events` writes the file the card's `when` rule names, as a setup job would.
    writeFileSync(
      file,
      `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === 'events') {
  fs.writeFileSync(${JSON.stringify(path.join(repo, '.flows.yaml'))}, '');
  process.stdout.write(${JSON.stringify(JSON.stringify(done))} + '\\n');
} else process.stdout.write(JSON.stringify(${JSON.stringify(output)}[args[0]]));
`,
      { mode: 0o755 },
    );
    const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as string[]);
    vi.mocked(getHostCounts).mockResolvedValue({ kind: 'OFF' });
    const app = await launch((request, emit, deps) => {
      runGitMock.mockImplementation(fakeGit());
      return realRunScan(request, emit, { ...deps, locateGit: () => '/usr/bin/git' });
    });
    await app.settings.addPlugin({ path: file, kind: 'executable' });
    const { command } = await hashPluginFiles({ path: file, kind: 'executable' });
    await app.settings.updatePlugin(file, { enabled: true, approvedHashes: { command: command! }, protocolVersion: 1 });
    app.startScan();
    await app.scan.idle();
    const { scanId } = app.sent.find((event) => event.type === 'scanStarted') as { scanId: number };
    // The scan saw no `.flows.yaml`, so it called no card view.
    expect(app.sentCards).toEqual([]);
    runGitMock.mockClear();

    const invoke = (channel: string, request?: unknown) => app.handlers.get(channel)!({}, request);
    const key = { pluginPath: file, jobId: 'job-1' };
    await expect(invoke(IPC_CHANNELS.pluginRunAction, { pluginPath: file, actionId: 'setup', repo, input: {} })).resolves.toMatchObject({ ok: true });
    await invoke(IPC_CHANNELS.pluginSetVisibleJobs, { keys: [key] });
    await vi.waitFor(() => expect(app.sentCards).toHaveLength(1), { timeout: 5000 });
    await app.scan.jobEndCardsIdle();

    expect(app.sentCards).toEqual([
      { scanId, pluginPath: file, viewId: 'summary', repoRealpath: repo, result: { ok: true, value: output.status } },
    ]);
    expect(await app.jobStore.listJobs()).toMatchObject([{ ...key, state: 'done', outcome: 'done', summary: 'Set up.' }]);
    expect(calls().map(([verb]) => verb)).toEqual(['describe', 'run', 'events', 'status']);
    expect(runGitMock).not.toHaveBeenCalled();
    app.scan.jobPoller.stop();
  }, 15000);

  it("recovers a waiting job's open decision from the scan's card result and the page result, without calling events", async () => {
    const repo = path.join(homeDir, 'Coding', 'app');
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    const decision = { type: 'decision', id: 'gate', title: 'Merge?', summary: 'Checks passed.', options: [{ id: 'merge', label: 'Merge' }] };
    const file = path.join(base, 'decision-plugin');
    const log = `${file}.log`;
    const output = {
      describe: { ...DESCRIBE_V1, contributions: [...DESCRIBE_V1.contributions, { kind: 'repo.page', id: 'detail', title: 'Detail', view: 'detail-view' }] },
      status: { protocolVersion: 1, primitives: [], openDecisions: [{ jobId: 'job-1', decision }] },
      answer: { protocolVersion: 1 },
    };
    const decisionEvent = { seq: 3, time: '2026-12-07T10:00:00Z', jobId: 'job-1', kind: 'decision', decision };
    writeFileSync(
      file,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
process.stdout.write(args[0] === 'events' ? ${JSON.stringify(JSON.stringify(decisionEvent))} + '\\n' : JSON.stringify(${JSON.stringify(output)}[args[0]]));
`,
      { mode: 0o755 },
    );
    const verbs = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)[0]) : []);
    vi.mocked(getHostCounts).mockResolvedValue({ kind: 'OFF' });
    const app = await launch((request, emit, deps) => {
      runGitMock.mockImplementation(fakeGit());
      return realRunScan(request, emit, { ...deps, locateGit: () => '/usr/bin/git' });
    });
    await app.settings.addPlugin({ path: file, kind: 'executable' });
    const { command } = await hashPluginFiles({ path: file, kind: 'executable' });
    await app.settings.updatePlugin(file, { enabled: true, approvedHashes: { command: command! }, protocolVersion: 1 });
    // A waiting record, as a launch after a restart finds it.
    const key = { pluginPath: file, jobId: 'job-1' };
    await app.jobStore.startJob({ pluginPath: file, actionId: 'build', repo, input: {} }, async () => 'job-1');
    await app.jobStore.setState(key, 'waiting');
    await app.scan.jobPoller.start();

    app.startScan();
    await app.scan.idle();
    const pushed = ['plugin:jobUpdate', { type: 'decision', key, decision }];
    expect(app.jobUpdates).toEqual([pushed]);

    await app.handlers.get(IPC_CHANNELS.pluginsOpenPage)!({}, file, 'detail', repo);
    expect(app.jobUpdates).toEqual([pushed, pushed]);
    expect(verbs()).toEqual(['describe', 'status', 'status']);

    // The recovered decision is the one an answer is checked against. The
    // answer first reads the job's events once, to learn the decision's seq.
    const answer = { ...key, decisionId: 'gate', choice: 'merge' };
    await expect(app.handlers.get(IPC_CHANNELS.pluginAnswer)!({}, answer)).resolves.toEqual({ ok: true });
    expect(verbs()).toEqual(['describe', 'status', 'status', 'events', 'answer']);
    app.scan.jobPoller.stop();
  }, 15000);
});

describe('the issue and pull request counts setting (ADR-0043 clause 1)', () => {
  it('reads as off through settings:get and saves only a boolean through its own channel', async () => {
    const app = await launch();
    expect(app.getSettings().showHostCounts).toBe(false);
    await expect(app.setShowHostCounts('true')).resolves.toBe(false);
    await expect(app.setShowHostCounts(true)).resolves.toBe(true);
    expect(app.getSettings().showHostCounts).toBe(true);
  });

  it('wires getHostCounts into the scan and its results to the window that asked', async () => {
    const repo = path.join(homeDir, 'Coding', 'app');
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    const git = fakeGit({ remotes: new Map([[repo, 'git@github.com:acme/app.git']]) });
    vi.mocked(getHostCounts).mockResolvedValueOnce({ kind: 'OK', issues: 3, pulls: 1 });
    const app = await launch((request, emit, deps) => {
      runGitMock.mockImplementation(git);
      return realRunScan(request, emit, { ...deps, locateGit: () => '/usr/bin/git' });
    });

    app.startScan();
    await app.scan.idle();
    runGitMock.mockImplementation(async () => ({ ok: true, stdout: '' }));

    await vi.waitFor(() => expect(app.sentCounts).toHaveLength(1));
    expect(app.sentCounts[0]).toMatchObject({
      realpath: repo,
      remoteUrl: 'github.com/acme/app',
      result: { kind: 'OK', issues: 3, pulls: 1 },
    });
    expect(vi.mocked(getHostCounts).mock.calls).toEqual([['git@github.com:acme/app.git']]);
  });
});

describe('the note link channel', () => {
  it('opens only http, https and mailto links with shell.openExternal', async () => {
    const app = await launch();
    shell.openExternal.mockClear();
    await expect(app.openNoteLink('file:///etc/passwd')).resolves.toEqual({ ok: false, code: 'REFUSED' });
    expect(shell.openExternal).not.toHaveBeenCalled();
    await expect(app.openNoteLink('https://example.com/docs')).resolves.toEqual({ ok: true });
    expect(shell.openExternal.mock.calls).toEqual([['https://example.com/docs']]);
  });
});

describe('the commit list channel', () => {
  it('runs git only for a repo path the scan reported', async () => {
    const repo = path.join(base, 'app');
    const runScan = vi.fn(async (request: ScanRequest, emit: (event: ScanEvent) => void) => {
      emit({ type: 'scanStarted', roots: [...request.roots] });
      emit({ type: 'repoFound', id: repo, name: 'app', path: repo, realpath: repo, displayPath: repo, maybeWorktree: false });
      emit({ type: 'scanFinished' });
      return emptyResult(request.roots);
    });
    const app = await launch(runScan);
    runGitMock.mockClear();

    await expect(app.listCommits({ path: path.join(base, 'other'), side: 'ahead' })).resolves.toEqual({
      ok: false,
      code: 'UNKNOWN_PATH',
    });
    await expect(app.listCommits({ path: repo, side: 'ahead' })).resolves.toEqual({
      ok: false,
      code: 'UNKNOWN_PATH',
    });
    expect(runGitMock).not.toHaveBeenCalled();

    app.startScan();
    await app.scan.idle();
    await expect(app.listCommits({ path: repo, side: 'ahead' })).resolves.toEqual({ ok: true, commits: [] });
    expect(runGitMock).toHaveBeenCalledTimes(1);
    expect(runGitMock.mock.calls[0]![0]).toBe(repo);
  });
});

describe('the fast-forward channel', () => {
  it('accepts only a scanned repo, honours the saved setting, and reads status before any merge', async () => {
    const repo = path.join(base, 'app');
    mkdirSync(repo);
    const runScan = vi.fn(async (request: ScanRequest, emit: (event: ScanEvent) => void) => {
      emit({ type: 'scanStarted', roots: [...request.roots] });
      emit({ type: 'repoFound', id: repo, name: 'app', path: repo, realpath: repo, displayPath: repo, maybeWorktree: false });
      emit({ type: 'scanFinished' });
      return emptyResult(request.roots);
    });
    const app = await launch(runScan);
    runGitMock.mockClear();

    await expect(app.fastForward({ realpath: repo })).resolves.toMatchObject({ ok: false, code: 'UNKNOWN_REPO' });
    app.startScan();
    await app.scan.idle();
    await expect(app.fastForward({ realpath: repo })).resolves.toMatchObject({ ok: false, code: 'DISABLED' });
    expect(runGitMock).not.toHaveBeenCalled();

    await app.setAllowFastForward(true);
    expect(app.settings.get().allowFastForward).toBe(true);
    // The fake git names the repo as its work tree, then prints an empty
    // status: no branch or upstream to move.
    runGitMock.mockResolvedValueOnce({ ok: true, stdout: `${repo}\n` });
    await expect(app.fastForward({ realpath: repo })).resolves.toMatchObject({ ok: false, code: 'NOT_ELIGIBLE' });
    expect(runGitMock.mock.calls).toEqual([
      [repo, ['rev-parse', '--show-toplevel']],
      [repo, ['status', '--porcelain=v2', '--branch']],
    ]);
  });
});

describe('the worktree details channel', () => {
  it('runs git only in a worktree the scan listed for that repo, with it as the working folder', async () => {
    const repo = path.join(base, 'app');
    const tree = path.join(base, 'app-feature');
    const gone = path.join(base, 'app-gone');
    mkdirSync(repo);
    mkdirSync(tree);
    const runScan = vi.fn(async (request: ScanRequest, emit: (event: ScanEvent) => void) => {
      emit({ type: 'scanStarted', roots: [...request.roots] });
      emit({ type: 'repoFound', id: repo, name: 'app', path: repo, realpath: repo, displayPath: repo, maybeWorktree: false });
      emit({
        type: 'repoDetails',
        scanId: 1,
        id: repo,
        details: {
          head: { kind: 'branch', name: 'main' },
          changes: { staged: 0, modified: 0, untracked: 0 },
          upstream: null,
          lastCommit: null,
          remoteUrl: null,
          webPageUrl: null,
          normalizedRemoteUrl: null,
          worktrees: [
            { path: tree, branch: 'feature', prunable: false, missing: false },
            { path: gone, branch: 'old', prunable: true, missing: true },
          ],
          projectTypes: [],
        },
      });
      emit({ type: 'scanFinished' });
      return emptyResult(request.roots);
    });
    const app = await launch(runScan);
    runGitMock.mockClear();

    await expect(app.worktreeDetails({ repoId: repo, index: 0 })).resolves.toMatchObject({
      ok: false,
      code: 'UNKNOWN_WORKTREE',
    });
    app.startScan();
    await app.scan.idle();
    await expect(app.worktreeDetails({ repoId: repo, index: 1 })).resolves.toMatchObject({
      ok: false,
      code: 'UNAVAILABLE',
      state: 'prunable',
    });
    await expect(app.worktreeDetails({ repoId: repo, index: 2 })).resolves.toMatchObject({ code: 'UNKNOWN_WORKTREE' });
    expect(runGitMock).not.toHaveBeenCalled();

    // `status --branch` always prints the HEAD commit; without one, no `log` runs.
    runGitMock.mockResolvedValueOnce({ ok: true, stdout: '# branch.oid 1234567890abcdef\n# branch.head feature\n' });
    await expect(app.worktreeDetails({ repoId: repo, index: 0 })).resolves.toMatchObject({ ok: true });
    expect(runGitMock.mock.calls.map(([cwd, args]) => [cwd, args[0]])).toEqual([
      [tree, 'status'],
      [tree, 'log'],
    ]);
  });

  it('cancels a running read through worktree:cancelDetails', async () => {
    const repo = path.join(base, 'app');
    const tree = path.join(base, 'app-feature');
    mkdirSync(repo);
    mkdirSync(tree);
    const app = await launch(scanListing(repo, [{ path: tree, branch: 'feature', prunable: false, missing: false }]));
    app.startScan();
    await app.scan.idle();
    // A git that only ends when its signal aborts, as `runGit` does.
    runGitMock.mockImplementation(
      (_cwd, args, _spawner, _locate, options) =>
        new Promise((resolve) =>
          options?.signal?.addEventListener('abort', () =>
            resolve({ ok: false, error: { kind: 'aborted', message: 'git was cancelled', args, stderr: '', exitCode: null } }),
          ),
        ),
    );

    const call = app.worktreeDetails({ repoId: repo, index: 0 });
    await vi.waitFor(() => expect(runGitMock).toHaveBeenCalled());
    await app.cancelWorktreeDetails({ repoId: repo, index: 0 });
    await expect(call).resolves.toEqual({ cancelled: true });
  });
});

describe('the open channels with a worktree ref', () => {
  it('open the worktree path from the scan, never one the renderer sends', async () => {
    const repo = path.join(base, 'app');
    const tree = path.join(base, 'app-feature');
    mkdirSync(repo);
    mkdirSync(tree);
    const app = await launch(scanListing(repo, [{ path: tree, branch: 'feature', prunable: false, missing: false }]));
    app.startScan();
    await app.scan.idle();
    revealInFinder.mockClear();

    await expect(app.revealInFinder({ repoId: repo, index: 0, path: '/etc' })).resolves.toEqual({ ok: true });
    await expect(app.revealInFinder({ repoId: repo, index: 1 })).resolves.toEqual({ ok: false, code: 'UNKNOWN_PATH' });
    expect(revealInFinder.mock.calls).toEqual([[tree]]);
    expect(shell.openPath).not.toHaveBeenCalled();
  });
});

describe('the fast-forward channel with a worktree', () => {
  it('refuses a listed worktree path or a worktree ref and runs no git', async () => {
    const repo = path.join(base, 'app');
    const tree = path.join(base, 'app-feature');
    mkdirSync(repo);
    mkdirSync(tree);
    const app = await launch(scanListing(repo, [{ path: tree, branch: 'feature', prunable: false, missing: false }]));
    app.startScan();
    await app.scan.idle();
    await app.setAllowFastForward(true);
    runGitMock.mockClear();

    const requests = [{ realpath: tree }, { repoId: repo, index: 0 }, { realpath: repo, index: 0 }, { realpath: repo, repoId: repo }];
    for (const request of requests) {
      await expect(app.fastForward(request)).resolves.toMatchObject({ ok: false, code: 'WORKTREE' });
    }
    expect(runGitMock).not.toHaveBeenCalled();
  });
});

describe('the repo page channels (ADR-0042 clause 6)', () => {
  it("open the page and lists of the scan's remote for a realpath, and answer STALE for any other", async () => {
    const repo = path.join(base, 'app');
    const app = await launch(scanListing(repo, [], 'git@github.com:acme/app.git'));
    app.startScan();
    await app.scan.idle();
    shell.openExternal.mockClear();

    const open = (channel: string, request: unknown) => app.handlers.get(channel)!({}, request);
    await expect(open(IPC_CHANNELS.repoOpenWebPage, { realpath: repo })).resolves.toEqual({ ok: true });
    await expect(open(IPC_CHANNELS.repoOpenHostList, { realpath: repo, kind: 'issues' })).resolves.toEqual({ ok: true });
    await expect(open(IPC_CHANNELS.repoOpenWebPage, { realpath: path.join(base, 'other') })).resolves.toEqual({
      ok: false,
      error: 'STALE',
    });
    expect(shell.openExternal.mock.calls).toEqual([
      ['https://github.com/acme/app'],
      ['https://github.com/acme/app/issues'],
    ]);
  });
});

describe('the group channels (ADR-0040)', () => {
  it('move only a repo the scan found, storing the scan remote without credentials', async () => {
    const repo = path.join(base, 'app');
    const app = await launch(scanListing(repo, [], 'https://user:secret@github.com/acme/app.git'));
    const invoke = (channel: string, ...args: unknown[]) => app.handlers.get(channel)!({}, ...args);

    const changed = { ok: true, changeToken: expect.any(String), undoMs: 10_000 };
    await expect(invoke(IPC_CHANNELS.groupsCreate, 'Work')).resolves.toEqual(changed);
    const { groups } = (await invoke(IPC_CHANNELS.groupsList)) as { groups: { id: string }[] };
    const id = groups[0]!.id;
    await expect(invoke(IPC_CHANNELS.groupsMove, repo, id)).resolves.toEqual({ ok: false, error: 'unknown-repo' });

    app.startScan();
    await app.scan.idle();
    await expect(invoke(IPC_CHANNELS.groupsMove, repo, id)).resolves.toEqual(changed);
    expect(await invoke(IPC_CHANNELS.groupsList)).toEqual({
      groups: [{ id, name: 'Work' }],
      members: [{ realpath: repo, groupId: id }],
    });
    expect(app.settings.listGroups().groupMembers).toEqual([
      { realpath: repo, originUrl: 'https://github.com/acme/app.git', groupId: id },
    ]);
    // settings:get sends the settings only, never stored realpaths or URLs.
    expect(app.getSettings()).not.toHaveProperty('groupMembers');
  });

  it('undo the newest group change through groups:undo', async () => {
    const app = await launch(scanListing(path.join(base, 'app'), []));
    const invoke = (channel: string, ...args: unknown[]) => app.handlers.get(channel)!({}, ...args);

    const created = (await invoke(IPC_CHANNELS.groupsCreate, 'Work')) as { changeToken: string };
    await expect(invoke(IPC_CHANNELS.groupsUndo, created.changeToken)).resolves.toEqual({ ok: true });
    expect(app.settings.listGroups().groups).toEqual([]);
    await expect(invoke(IPC_CHANNELS.groupsUndo, created.changeToken)).resolves.toEqual({ ok: false, error: 'STALE' });
  });

  it('move a membership to the repo a later scan finds at a new realpath with the same remote', async () => {
    const remote = 'git@github.com:acme/app.git';
    const oldPath = path.join(base, 'app');
    const newPath = path.join(base, 'moved');
    let found = oldPath;
    const runScan = vi.fn(async (request: ScanRequest, emit: (event: ScanEvent) => void) => {
      emit({ type: 'scanStarted', roots: [...request.roots] });
      emit({ type: 'repoFound', id: found, name: 'app', path: found, realpath: found, displayPath: found, maybeWorktree: false });
      emit({ type: 'scanFinished' });
      return { ...emptyResult(request.roots), repos: [{ id: found, name: 'app', path: found, realpath: found, remoteUrl: remote }] };
    });
    const app = await launch(runScan);
    await app.settings.createGroup('Work');
    const id = app.settings.listGroups().groups[0]!.id;
    await app.settings.moveRepo(oldPath, remote, id);

    found = newPath;
    app.startScan();
    await app.scan.idle();
    expect(app.settings.listGroups().groupMembers).toEqual([{ realpath: newPath, originUrl: remote, groupId: id }]);
  });
});

/** A fake scan that finds `repo` with these linked worktrees. */
function scanListing(repo: string, worktrees: WorktreeInfo[], remoteUrl: string | null = null) {
  return vi.fn(async (request: ScanRequest, emit: (event: ScanEvent) => void) => {
    emit({ type: 'scanStarted', roots: [...request.roots] });
    emit({ type: 'repoFound', id: repo, name: 'app', path: repo, realpath: repo, displayPath: repo, maybeWorktree: false });
    emit({
      type: 'repoDetails',
      scanId: 1,
      id: repo,
      details: {
        head: { kind: 'branch', name: 'main' },
        changes: { staged: 0, modified: 0, untracked: 0 },
        upstream: null,
        lastCommit: null,
        remoteUrl,
        webPageUrl: null,
        normalizedRemoteUrl: null,
        worktrees,
        projectTypes: [],
      },
    });
    emit({ type: 'scanFinished' });
    return emptyResult(request.roots);
  });
}

describe('first launch', () => {
  it('gives the first scan exactly one root, HOME/Coding', async () => {
    const runScan = vi.fn(async (request: ScanRequest) => emptyResult(request.roots));
    const app = await launch(runScan);
    app.startScan();
    await app.scan.idle();

    expect(runScan).toHaveBeenCalledTimes(1);
    expect(runScan.mock.calls[0]![0].roots).toEqual([path.join(homeDir, 'Coding')]);
  });

  it('finishes the scan with an ENOENT rootError when HOME/Coding is missing, and writes only inside userData', async () => {
    const app = await launch();
    app.startScan();
    await app.scan.idle();

    const coding = path.join(homeDir, 'Coding');
    expect(app.sent).toEqual([
      { type: 'scanStarted', roots: [coding], scanId: expect.any(Number) },
      { type: 'rootError', path: coding, code: 'ENOENT', message: expect.any(String) },
      { type: 'discoveryFinished' },
      { type: 'scanFinished' },
    ]);
    expect(readdirSync(homeDir)).toEqual([]);
    expect(readdirSync(base).sort()).toEqual(['home', 'userData']);
    expect(readdirSync(userDataDir)).toEqual(['settings.json']);
  });
});

describe('adding a root through the picker', () => {
  it('saves the chosen folder and starts a scan of the saved roots for the asking window', async () => {
    const picked = path.join(base, 'work');
    const runScan = vi.fn(async (request: ScanRequest, emit: (event: ScanEvent) => void) => {
      emit({ type: 'scanStarted', roots: [...request.roots] });
      emit({ type: 'scanFinished' });
      return emptyResult(request.roots);
    });
    const app = await launch(runScan);
    app.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [picked] });

    await expect(app.pickFolder()).resolves.toEqual([path.join(homeDir, 'Coding'), picked]);
    await app.scan.idle();

    expect(runScan).toHaveBeenCalledTimes(1);
    expect(runScan.mock.calls[0]![0].roots).toEqual([path.join(homeDir, 'Coding'), picked]);
    expect(app.sent).toEqual([
      { type: 'scanStarted', roots: [path.join(homeDir, 'Coding'), picked] },
      { type: 'scanFinished' },
    ]);
  });

  it('starts no scan when the user cancels the picker', async () => {
    const runScan = vi.fn(async (request: ScanRequest) => emptyResult(request.roots));
    const app = await launch(runScan);

    await expect(app.pickFolder()).resolves.toBeNull();
    await app.scan.idle();

    expect(runScan).not.toHaveBeenCalled();
    expect(app.settings.get().roots).toEqual([path.join(homeDir, 'Coding')]);
  });

  it('drops the scan request while another scan runs (ADR-0003 clause 7)', async () => {
    let finish!: () => void;
    const runScan = vi.fn(
      (request: ScanRequest) =>
        new Promise<ScanResult>((resolve) => {
          finish = () => resolve(emptyResult(request.roots));
        }),
    );
    const app = await launch(runScan);
    app.startScan();
    app.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/work'] });

    await expect(app.pickFolder()).resolves.toEqual([path.join(homeDir, 'Coding'), '/work']);
    finish();
    await app.scan.idle();

    expect(runScan).toHaveBeenCalledTimes(1);
    expect(app.settings.get().roots).toEqual([path.join(homeDir, 'Coding'), '/work']);
  });
});
