// Settings edits made through the IPC handlers reach the next scan, and only
// the next scan. Drives the real settings store, the real settings handlers,
// the real scan IPC and the real orchestrator; only the walk is a spy. A
// separate case scans a real linked worktree with the real walk and real git.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type ScanEvent } from '../../shared/types';
import { gitEnv } from '../git/runGit';
import { registerSettingsHandlers, type FolderPickResult } from '../ipc/settingsHandlers';
import { createSettingsStore, DEFAULT_SKIP_LIST, type SettingsStore } from '../persistence/settingsStore';
import { registerScanIpc, type ScanEventTarget } from './ipc';
import { runScan } from './orchestrator';
import { walkRoots, type WalkOptions } from './walker';

let base: string;

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'settings-scan-'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

type Handler = (event: unknown, ...args: unknown[]) => unknown;

async function setup() {
  const store: SettingsStore = createSettingsStore({ userDataDir: path.join(base, 'userData'), homeDir: base });
  await store.load();

  const handlers = new Map<string, Handler>();
  let scanListener: ((event: { sender: ScanEventTarget }) => void) | undefined;
  const ipcMain = {
    handle: (channel: string, listener: Handler) => handlers.set(channel, listener),
    on: (_channel: string, listener: typeof scanListener) => {
      scanListener = listener;
    },
  };
  const showOpenDialog = vi.fn(async (): Promise<FolderPickResult> => ({ canceled: true, filePaths: [] }));

  // Records what the orchestrator hands the walker, and can hold the walk open.
  let hold: Promise<void> | null = null;
  const walkCalls: { roots: string[]; options: WalkOptions }[] = [];
  const walk = vi.fn<typeof walkRoots>(async (roots, options) => {
    walkCalls.push({
      roots: [...roots],
      options: { skipList: [...options.skipList], ignorePatterns: [...options.ignorePatterns] },
    });
    await hold;
  });
  const scan = vi.fn<typeof runScan>((request, emit) => runScan(request, emit, { walk }));
  const ipc = registerScanIpc({
    ipcMain,
    getSettings: () => store.get(),
    runScan: scan,
    onScanResult: async () => undefined,
  });

  const sent: ScanEvent[] = [];
  const sender: ScanEventTarget = { send: (_channel, event) => sent.push(event as ScanEvent), isDestroyed: () => false };
  registerSettingsHandlers({
    ipcMain,
    getStore: () => store,
    showOpenDialog,
    startScan: (event) => ipc.start((event as { sender: ScanEventTarget }).sender),
    scannedRepos: { get: () => undefined },
    latestDescribe: () => null,
  });
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender }, ...args) as Promise<unknown>;

  return {
    store,
    invoke,
    showOpenDialog,
    walk,
    walkCalls,
    scan,
    sent,
    idle: () => ipc.idle(),
    /** Sends `scan:start`, the way both the launch scan and Refresh do. */
    startScan: () => scanListener!({ sender }),
    holdWalk: () => {
      let release!: () => void;
      hold = new Promise((resolve) => (release = resolve));
      return () => {
        hold = null;
        release();
      };
    },
  };
}

describe('a real linked worktree whose main repo is outside the roots', () => {
  it('shows its worktree list, branch, changes, last commit and remote', async () => {
    const real = realpathSync(base);
    const main = path.join(real, 'elsewhere', 'main');
    const worktree = path.join(real, 'root', 'wt');
    mkdirSync(main, { recursive: true });
    mkdirSync(path.join(real, 'root'));
    // The test builds these repos itself, so it may run git directly.
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv(), encoding: 'utf8' });
    git(main, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(main, 'a.txt'), 'a\n');
    git(main, 'add', '.');
    git(main, '-c', 'user.name=Tester', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'First commit');
    git(main, 'remote', 'add', 'origin', 'https://example.com/team/app.git');
    git(main, 'worktree', 'add', '-q', '-b', 'feature', worktree);
    writeFileSync(path.join(worktree, 'b.txt'), 'b\n');

    const events: ScanEvent[] = [];
    await runScan({ roots: [path.join(real, 'root')], skipList: [], ignorePatterns: [] }, (event) => events.push(event));

    expect(events.filter((event) => event.type === 'repoError')).toEqual([]);
    const details = events.flatMap((event) => (event.type === 'repoDetails' ? [event] : []));
    expect(details.map((event) => event.id)).toEqual([worktree]);
    expect(details[0]!.details).toMatchObject({
      head: { kind: 'branch', name: 'feature' },
      changes: { staged: 0, modified: 0, untracked: 1 },
      lastCommit: { subject: 'First commit', author: 'Tester' },
      remoteUrl: 'https://example.com/team/app.git',
      worktrees: [{ path: worktree, branch: 'feature', prunable: false, missing: false }],
    });
  });
});

describe('settings edits and the next scan', () => {
  it('passes the updated roots, ignore patterns and skip list to the orchestrator and walker', async () => {
    const t = await setup();
    t.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/work'] });
    await t.invoke(IPC_CHANNELS.settingsAddRootViaPicker);
    await t.idle();
    // Adding a root through the picker scans the saved roots right away.
    expect(t.scan).toHaveBeenCalledTimes(1);
    expect(t.scan.mock.calls[0]![0].roots).toEqual([path.join(base, 'Coding'), '/work']);
    expect(t.sent[0]).toMatchObject({ type: 'scanStarted', roots: [path.join(base, 'Coding'), '/work'] });

    await t.invoke(IPC_CHANNELS.settingsRemoveRoot, path.join(base, 'Coding'));
    await t.invoke(IPC_CHANNELS.settingsAddIgnorePattern, '**/archive');
    await t.invoke(IPC_CHANNELS.settingsAddSkipEntry, 'tmp');
    await t.invoke(IPC_CHANNELS.settingsRemoveSkipEntry, 'vendor');

    // No other edit starts a scan.
    expect(t.scan).toHaveBeenCalledTimes(1);

    t.startScan();
    await t.idle();

    const skipList = [...DEFAULT_SKIP_LIST.filter((entry) => entry !== 'vendor'), 'tmp'];
    expect(t.scan).toHaveBeenCalledTimes(2);
    expect(t.scan.mock.calls[1]![0]).toEqual({
      roots: ['/work'],
      ignorePatterns: ['**/archive'],
      skipList,
      fetchOnRefresh: false,
    });
    expect(t.walkCalls[1]).toEqual({ roots: ['/work'], options: { ignorePatterns: ['**/archive'], skipList } });
  });

  it('passes Fetch on refresh to the next scan only after the user turns it on, and ignores a non-boolean', async () => {
    const t = await setup();
    t.startScan();
    await t.idle();

    await expect(t.invoke(IPC_CHANNELS.settingsSetFetchOnRefresh, 'yes')).resolves.toBe(false);
    t.startScan();
    await t.idle();

    await expect(t.invoke(IPC_CHANNELS.settingsSetFetchOnRefresh, true)).resolves.toBe(true);
    // Turning it on starts no scan by itself.
    expect(t.scan).toHaveBeenCalledTimes(2);
    t.startScan();
    await t.idle();

    expect(t.scan.mock.calls.map(([request]) => request.fetchOnRefresh)).toEqual([false, false, true]);
  });

  it('reads the settings again for every scan instead of keeping the first ones', async () => {
    const t = await setup();
    t.startScan();
    await t.idle();

    await t.invoke(IPC_CHANNELS.settingsResetSkipList);
    await t.invoke(IPC_CHANNELS.settingsRemoveSkipEntry, 'node_modules');
    await t.invoke(IPC_CHANNELS.settingsAddIgnorePattern, 'clients/*/old');
    t.startScan();
    await t.idle();

    expect(t.walkCalls.map((call) => call.options)).toEqual([
      { ignorePatterns: [], skipList: [...DEFAULT_SKIP_LIST] },
      { ignorePatterns: ['clients/*/old'], skipList: DEFAULT_SKIP_LIST.filter((entry) => entry !== 'node_modules') },
    ]);
  });

  it('leaves a running scan alone, drops a request made during it, and applies the edit to the scan after', async () => {
    const t = await setup();
    const release = t.holdWalk();
    t.startScan();

    await t.invoke(IPC_CHANNELS.settingsAddIgnorePattern, '**/late');
    // ADR-0003 clause 7: a request during a scan is ignored, not queued.
    t.startScan();
    release();
    await t.idle();
    expect(t.scan).toHaveBeenCalledTimes(1);
    expect(t.walkCalls[0]!.options.ignorePatterns).toEqual([]);

    t.startScan();
    await t.idle();
    expect(t.scan).toHaveBeenCalledTimes(2);
    expect(t.walkCalls[1]!.options.ignorePatterns).toEqual(['**/late']);
  });

  it('does not pass a rejected pattern to the scan', async () => {
    const t = await setup();
    await expect(t.invoke(IPC_CHANNELS.settingsAddIgnorePattern, '**/[oops')).resolves.toMatchObject({ ok: false });
    t.startScan();
    await t.idle();
    expect(t.walkCalls[0]!.options.ignorePatterns).toEqual([]);
  });

  it('the real walker skips what the saved settings name, relative to each root', async () => {
    const t = await setup();
    const rootA = path.join(base, 'a');
    const rootB = path.join(base, 'b');
    for (const repo of ['keep', 'clients/x/old/repo', 'tmp/repo', 'node_modules/repo']) {
      mkdirSync(path.join(rootA, repo, '.git'), { recursive: true });
    }
    // Under root B, `old` sits at the top level, so `clients/*/old` must not match it.
    mkdirSync(path.join(rootB, 'old', '.git'), { recursive: true });

    await t.invoke(IPC_CHANNELS.settingsRemoveRoot, path.join(base, 'Coding'));
    for (const root of [rootA, rootB]) {
      t.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [root] });
      await t.invoke(IPC_CHANNELS.settingsAddRootViaPicker);
      await t.idle();
    }
    await t.invoke(IPC_CHANNELS.settingsAddIgnorePattern, 'clients/*/old');
    await t.invoke(IPC_CHANNELS.settingsAddSkipEntry, 'tmp');

    // Walk with the settings the store hands a scan, collecting names only, so
    // no git command runs.
    const found: string[] = [];
    const { roots, ignorePatterns, skipList } = t.store.get();
    await walkRoots(roots, { ignorePatterns, skipList }, (repo) => found.push(repo.path), () => undefined);

    expect(found.sort()).toEqual([path.join(rootA, 'keep'), path.join(rootB, 'old')].sort());
  });
});
