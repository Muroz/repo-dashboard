// Drives the real IPC wiring from `appIpc.ts` against stores in a fresh temp
// userData folder and a temp HOME, as on a first launch.

import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type ScanEvent } from '../../shared/types';
import { registerAppIpc } from '../appIpc';
import { runGit } from '../git/runGit';
import type { FolderPickResult } from '../ipc/settingsHandlers';
import { createNotesStore } from '../persistence/notesStore';
import { createSettingsStore } from '../persistence/settingsStore';
import type { ScanEventTarget } from '../scan/ipc';
import type { ScanRequest, ScanResult } from '../scan/orchestrator';

const shell = vi.hoisted(() => ({ showItemInFolder: vi.fn(), openExternal: vi.fn(async () => {}) }));
const nativeTheme = vi.hoisted(() => ({ themeSource: 'system' }));
vi.mock('electron', () => ({ shell, nativeTheme }));
// The scans here are fakes, so the only git call is the commit list's.
vi.mock('../git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git/runGit')>()),
  runGit: vi.fn(async () => ({ ok: true, stdout: '' })),
}));
const runGitMock = vi.mocked(runGit);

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

async function launch(runScan?: (request: ScanRequest, emit: (event: ScanEvent) => void) => Promise<ScanResult>) {
  const dirs = { userDataDir, homeDir };
  const settings = createSettingsStore(dirs);
  const notes = createNotesStore(dirs);
  await Promise.all([settings.load(), notes.load()]);

  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const listeners = new Map<string, (event: { sender: ScanEventTarget }) => void>();
  const showOpenDialog = vi.fn(
    async (_event: unknown, _options: unknown): Promise<FolderPickResult> => ({ canceled: true, filePaths: [] }),
  );
  const scan = registerAppIpc({
    ipcMain: {
      handle: (channel, fn) => handlers.set(channel, fn),
      on: (channel, fn) => listeners.set(channel, fn),
    },
    getSettingsStore: () => settings,
    getNotesStore: () => notes,
    showOpenDialog,
    ...(runScan === undefined ? {} : { runScan }),
  });
  const sent: ScanEvent[] = [];
  const sender: ScanEventTarget = { send: (_channel, event) => sent.push(event), isDestroyed: () => false };
  return {
    scan,
    sent,
    showOpenDialog,
    settings,
    startScan: () => listeners.get(IPC_CHANNELS.scanStart)!({ sender }),
    pickFolder: () => handlers.get(IPC_CHANNELS.settingsAddRootViaPicker)!({ sender }),
    listCommits: (request: unknown) => handlers.get(IPC_CHANNELS.gitCommitsBetween)!({ sender }, request),
    fastForward: (request: unknown) => handlers.get(IPC_CHANNELS.repoFastForward)!({ sender }, request),
    setAllowFastForward: (on: unknown) => handlers.get(IPC_CHANNELS.settingsSetAllowFastForward)!({ sender }, on),
    worktreeDetails: (request: unknown) => handlers.get(IPC_CHANNELS.worktreeDetails)!({ sender }, request),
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
        id: repo,
        details: {
          head: { kind: 'branch', name: 'main' },
          changes: { staged: 0, modified: 0, untracked: 0 },
          upstream: null,
          lastCommit: null,
          remoteUrl: null,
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

    await expect(app.worktreeDetails({ repoPath: repo, worktreePath: tree })).resolves.toMatchObject({
      ok: false,
      code: 'UNKNOWN_WORKTREE',
    });
    app.startScan();
    await app.scan.idle();
    await expect(app.worktreeDetails({ repoPath: repo, worktreePath: gone })).resolves.toMatchObject({
      ok: false,
      code: 'UNAVAILABLE',
    });
    expect(runGitMock).not.toHaveBeenCalled();

    await expect(app.worktreeDetails({ repoPath: repo, worktreePath: tree })).resolves.toMatchObject({ ok: true });
    expect(runGitMock.mock.calls.map(([cwd, args]) => [cwd, args[0]])).toEqual([
      [tree, 'status'],
      [tree, 'log'],
    ]);
  });
});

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
      { type: 'scanStarted', roots: [coding] },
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
