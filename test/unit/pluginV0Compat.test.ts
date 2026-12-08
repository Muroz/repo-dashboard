// With no plugin enabled, or only version 0 plugins, the main process starts
// no job poller timer, spawns no job verb and never creates or writes
// `jobs.json` (ADR-0057 clause 15, ADR-0056 clause 4, ADR-0055 clause 7).
//
// The test runs main's real wiring: `registerAppIpc` and `openWhenStoresLoad`
// as `main.ts` calls them, the real stores from `stores.ts` in a temp userData
// folder, and the real runner, job pool and poller. Only the child process is
// fake: `spawn` returns a child that prints the version 0 fixture for
// `describe` or `status` and fails any other verb. git runs through the fake
// `runGit` of the scan tests, and the login shell read is stubbed, so every
// recorded spawn is a plugin call.

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerAppIpc } from '../../src/main/appIpc';
import { runGit } from '../../src/main/git/runGit';
import { getHostCounts } from '../../src/main/hosts/hostCounts';
import { jobsJsonPath } from '../../src/main/persistence/paths';
import type { SettingsStore } from '../../src/main/persistence/settingsStore';
import { hashPluginFiles, MANIFEST_FILE } from '../../src/main/plugins/pluginHash';
import { runScan } from '../../src/main/scan/orchestrator';
import { fakeGit } from '../../src/main/scan/__tests__/fakeGit';
import type { ScanEventTarget } from '../../src/main/scan/ipc';
import { openWhenStoresLoad } from '../../src/main/startup';
import { IPC_CHANNELS } from '../../src/shared/types';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn() };
});
vi.mock('electron', () => ({ shell: { openPath: vi.fn(), openExternal: vi.fn() }, nativeTheme: { themeSource: 'system' } }));
vi.mock('../../src/main/hosts/hostCounts', () => ({ getHostCounts: vi.fn() }));
vi.mock('../../src/main/git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/git/runGit')>()),
  runGit: vi.fn(),
}));
// The real read starts the user's login shell. `pluginShellEnv.test.ts` covers it.
vi.mock('../../src/main/plugins/shellEnv', () => ({ ensureShellEnv: vi.fn(async () => ({})), getLoadedShellEnv: () => null }));

const FIXTURES = path.join(__dirname, '../../protocol/fixtures/valid');
const fixture = (name: string): string => readFileSync(path.join(FIXTURES, name), 'utf8');
const DESCRIBE_OUTPUT = fixture('describe.full.json');
const STATUS_OUTPUT = fixture('status.all-primitives.json');
const JOB_VERBS = ['run', 'events', 'cancel', 'answer', 'message'];

/** A child that prints the fixture for its verb on the next turn and exits, or exits 1 for any other verb. */
class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn(() => true);

  constructor(verb: string | undefined) {
    super();
    const output = verb === 'describe' ? DESCRIBE_OUTPUT : verb === 'status' ? STATUS_OUTPUT : null;
    setImmediate(() => {
      this.stdout.end(output ?? '');
      this.stderr.end();
      this.emit('close', output === null ? 1 : 0, null);
    });
  }
}

const spawnMock = vi.mocked(spawn);
let spawns: { command: string; args: string[] }[] = [];
/** The stack of each `setTimeout` or `setInterval` call, to find the ones `jobPoller.ts` starts. */
let timerStacks: string[] = [];

let base: string;
let userDataDir: string;
let homeDir: string;
let repo: string;
let pluginFolder: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  for (const name of ['setTimeout', 'setInterval'] as const) {
    const fake = globalThis[name] as (...args: unknown[]) => unknown;
    vi.spyOn(globalThis, name).mockImplementation(((...args: unknown[]) => {
      timerStacks.push(new Error().stack ?? '');
      return fake(...args);
    }) as unknown as typeof setTimeout);
  }
  // `stores.ts` holds its stores in module state and refuses a second init,
  // so each test loads it afresh.
  vi.resetModules();

  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'plugin-v0-compat-')));
  userDataDir = path.join(base, 'userData');
  homeDir = path.join(base, 'home');
  repo = path.join(homeDir, 'Coding', 'app');
  mkdirSync(path.join(repo, '.git'), { recursive: true });
  // The fixture's `repo.card` applies only to a repo with this file.
  writeFileSync(path.join(repo, '.flows.yaml'), '');

  pluginFolder = path.join(base, 'flows-plugin');
  mkdirSync(path.join(pluginFolder, 'bin'), { recursive: true });
  writeFileSync(path.join(pluginFolder, MANIFEST_FILE), fixture('manifest.folder.json'));
  writeFileSync(path.join(pluginFolder, 'bin', 'flows-plugin'), '#!/bin/sh\n');
  chmodSync(path.join(pluginFolder, 'bin', 'flows-plugin'), 0o755);

  spawns = [];
  timerStacks = [];
  spawnMock.mockReset();
  spawnMock.mockImplementation(((command: string, args: string[]) => {
    spawns.push({ command, args: [...args] });
    return new FakeChild(args[0]);
  }) as unknown as typeof spawn);
  vi.mocked(runGit).mockImplementation(fakeGit());
  vi.mocked(getHostCounts).mockResolvedValue({ kind: 'OFF' });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(base, { recursive: true, force: true });
});

/** Stores the plugin folder as an enabled version 0 plugin, approved at its current hashes. */
async function storeV0Plugin(settings: SettingsStore): Promise<void> {
  await settings.addPlugin({ path: pluginFolder, kind: 'folder' });
  const { command, manifest } = await hashPluginFiles({ path: pluginFolder, kind: 'folder' });
  if (command === null || typeof manifest !== 'string') throw new Error('plugin files missing');
  await settings.updatePlugin(pluginFolder, { enabled: true, approvedHashes: { command, manifest }, protocolVersion: 0 });
}

/**
 * Wires IPC and runs startup as `main.ts` does, with `seed` run on the
 * settings store between loading the stores and the startup checks that read
 * the stored plugins.
 */
async function launch(seed?: (settings: SettingsStore) => Promise<void>) {
  const stores = await import('../../src/main/persistence/stores');
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const listeners = new Map<string, (event: { sender: ScanEventTarget }) => void>();
  const app = registerAppIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: (channel, fn) => listeners.set(channel, fn) },
    getSettingsStore: stores.getSettingsStore,
    getNotesStore: stores.getNotesStore,
    getJobStore: stores.getJobStore,
    jobUpdateTargets: () => [],
    showOpenDialog: vi.fn(),
    runScan: (request, emit, deps) => runScan(request, emit, { ...deps, locateGit: () => '/usr/bin/git' }),
  });
  const opened = await openWhenStoresLoad({
    dirs: { userDataDir, homeDir },
    initStores: async (dirs) => {
      await stores.initStores(dirs);
      if (seed !== undefined) await seed(stores.getSettingsStore());
    },
    getTheme: () => stores.getSettingsStore().get().theme,
    getPlugins: () => stores.getSettingsStore().get().plugins,
    applyTheme: vi.fn(),
    startJobPoller: () => app.jobPoller.start(),
    createWindow: vi.fn(),
    showErrorBox: vi.fn(),
    quit: vi.fn(),
  });
  expect(opened).toBe(true);
  const cards: unknown[] = [];
  const sender: ScanEventTarget = {
    send: (channel, message) => void (channel === 'plugins:cardResult' && cards.push(message)),
    isDestroyed: () => false,
  };
  /** The scan the window starts once it opens, which makes the launch plugin calls. */
  const launchScan = async () => {
    listeners.get(IPC_CHANNELS.scanStart)!({ sender });
    await app.idle();
  };
  const invoke = (channel: string, request?: unknown) => handlers.get(channel)!({}, request);
  return { app, cards, launchScan, invoke };
}

const jobsJson = (): string => jobsJsonPath(userDataDir);
const runningRecord = () => ({
  pluginPath: pluginFolder,
  jobId: 'job-1',
  actionId: 'build',
  input: {},
  repo: null,
  startedAt: '2026-01-01T00:00:00.000Z',
  state: 'running',
});
const pollerTimers = (): string[] => timerStacks.filter((stack) => stack.includes(`${path.sep}jobPoller.ts`));
const verbs = (): string[] => spawns.map(({ args }) => args[0]!);

describe('the timer check', () => {
  it('sees the timer the poller starts for a running job of an enabled version 1 plugin', async () => {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(jobsJson(), JSON.stringify([runningRecord()]));
    await launch(async (settings) => {
      await storeV0Plugin(settings);
      await settings.updatePlugin(pluginFolder, { protocolVersion: 1 });
    });
    await vi.waitFor(() => expect(pollerTimers()).not.toEqual([]));
  });
});

describe('with only version 0 plugins enabled, main never touches jobs (ADR-0057 clause 15)', () => {
  it('no plugin enabled: no spawn, no jobs.json and no poller timer after 60 seconds', async () => {
    const t = await launch();
    await t.launchScan();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(existsSync(jobsJson())).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();
    expect(pollerTimers()).toEqual([]);
  });

  it('only a version 0 plugin enabled: launch calls only describe and status, and jobs.json never appears', async () => {
    const t = await launch(storeV0Plugin);
    await t.launchScan();
    await vi.advanceTimersByTimeAsync(60_000);

    // The launch status call ran and reached the window.
    expect(spawns).toContainEqual({ command: path.join(pluginFolder, 'bin', 'flows-plugin'), args: ['status', '--view', 'summary', '--repo', repo] });
    expect(t.cards).toMatchObject([{ pluginPath: pluginFolder, viewId: 'summary', repoRealpath: repo, result: { ok: true } }]);
    for (const verb of verbs()) expect(['describe', 'status']).toContain(verb);
    for (const verb of JOB_VERBS) expect(verbs()).not.toContain(verb);
    expect(existsSync(jobsJson())).toBe(false);
    expect(pollerTimers()).toEqual([]);
  });

  it('job IPC on a version 0 plugin: run, answer, cancel and message return NEEDS_REVIEW and list-jobs returns []', async () => {
    const t = await launch(storeV0Plugin);
    await t.launchScan();
    const before = spawns.length;

    const key = { pluginPath: pluginFolder, jobId: 'job-1' };
    const requests: [string, unknown][] = [
      [IPC_CHANNELS.pluginRunAction, { pluginPath: pluginFolder, actionId: 'build', repo: null, input: {} }],
      [IPC_CHANNELS.pluginAnswer, { ...key, decisionId: 'gate', choice: 'merge' }],
      [IPC_CHANNELS.pluginCancel, key],
      [IPC_CHANNELS.pluginMessage, { ...key, text: 'hello' }],
    ];
    for (const [channel, request] of requests) {
      await expect(t.invoke(channel, request), channel).resolves.toMatchObject({ ok: false, kind: 'NEEDS_REVIEW' });
    }
    await expect(t.invoke(IPC_CHANNELS.pluginListJobs)).resolves.toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(spawns).toHaveLength(before);
    expect(existsSync(jobsJson())).toBe(false);
    expect(pollerTimers()).toEqual([]);
  });

  it('a version 0 plugin with a leftover running record: no events call, and jobs.json keeps its bytes', async () => {
    mkdirSync(userDataDir, { recursive: true });
    writeFileSync(jobsJson(), `${JSON.stringify([runningRecord()], null, 2)}\n`);
    const bytes = readFileSync(jobsJson());

    const t = await launch(storeV0Plugin);
    await t.launchScan();
    // Startup never starts the poller here. A later approval of the plugin
    // calls `onPluginEnabled`, so these two calls test the poller's own
    // version check as well as startup's.
    await t.app.jobPoller.start();
    await t.app.jobPoller.onPluginEnabled(pluginFolder);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(verbs()).not.toContain('events');
    expect(pollerTimers()).toEqual([]);
    expect(readFileSync(jobsJson()).equals(bytes)).toBe(true);
  });
});
