import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type ScanEvent } from '../../shared/types';
import { registerOpenIpc } from '../openIpc';
import { EXTRA_DIRS } from '../programPath';
import { createScannedRepos } from '../scannedRepos';
import { fakeProgramFs } from './fakeProgramFs';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn(),
  exec: vi.fn(),
  execSync: vi.fn(),
  execFileSync: vi.fn(),
  spawnSync: vi.fn(),
  openPath: vi.fn(),
}));

vi.mock('node:child_process', () => ({
  spawn: mocks.spawn,
  execFile: mocks.execFile,
  exec: mocks.exec,
  execSync: mocks.execSync,
  execFileSync: mocks.execFileSync,
  spawnSync: mocks.spawnSync,
}));
vi.mock('electron', () => ({ shell: { openPath: mocks.openPath } }));

const { VSCODE_BUNDLED_CODE, openInVSCode, openTerminal, resolveCodeBinary, revealInFinder } = await import('../openers');

const FOLDER = '/Users/bob/Coding/app';

/** A fake child that emits `event` on the next tick, as Node does. */
function fakeChild(event: 'spawn' | 'error', error?: NodeJS.ErrnoException) {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  setTimeout(() => (event === 'spawn' ? child.emit('spawn') : child.emit('error', error)));
  return child;
}

const FINDER_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

/** Options for an app opened from Finder, where only `executables` exist. */
const only = (...executables: string[]) => ({
  env: { PATH: FINDER_PATH },
  fs: fakeProgramFs({ dirs: ['/usr/bin', '/bin'], executables }),
});

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe('resolveCodeBinary', () => {
  it('takes the first PATH folder that has an executable code', () => {
    const fs = fakeProgramFs({ executables: ['/b/code', '/c/code', '/usr/local/bin/code'] });
    expect(resolveCodeBinary({ env: { PATH: '/a:/b:/c' }, fs })).toBe('/b/code');
  });

  it.each(EXTRA_DIRS)('finds code in %s when it is not on PATH', (dir) => {
    expect(resolveCodeBinary(only(`${dir}/code`))).toBe(`${dir}/code`);
  });

  it('prefers Homebrew on Apple silicon to /usr/local/bin', () => {
    expect(resolveCodeBinary(only('/opt/homebrew/bin/code', '/usr/local/bin/code'))).toBe('/opt/homebrew/bin/code');
  });

  it('falls back to the copy inside VS Code.app', () => {
    expect(resolveCodeBinary(only(VSCODE_BUNDLED_CODE))).toBe(VSCODE_BUNDLED_CODE);
  });

  it('prefers code on the search path to the copy inside VS Code.app', () => {
    expect(resolveCodeBinary(only(VSCODE_BUNDLED_CODE, '/usr/local/bin/code'))).toBe('/usr/local/bin/code');
  });

  it('returns null when no folder has it', () => {
    expect(resolveCodeBinary(only())).toBeNull();
  });

  it('by default accepts only an executable regular file', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'openers-'));
    try {
      const [good, plain, folder] = ['good', 'plain', 'folder'].map((name) => path.join(root, name));
      await mkdir(good!);
      await writeFile(path.join(good!, 'code'), '#!/bin/sh\n', { mode: 0o755 });
      await mkdir(plain!);
      await writeFile(path.join(plain!, 'code'), '#!/bin/sh\n', { mode: 0o644 });
      await mkdir(path.join(folder!, 'code'), { recursive: true });

      const env = (...dirs: string[]) => ({ env: { PATH: dirs.join(path.delimiter) } });
      expect(resolveCodeBinary(env(plain!, folder!, good!))).toBe(path.join(good!, 'code'));
      // This machine may have a real `code` in a Homebrew folder or VS Code.app, so accept that or `null`, but never a file from the temp folders.
      const found = resolveCodeBinary(env(plain!, folder!));
      expect(found === null || !found.startsWith(root)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('openInVSCode', () => {
  it('spawns the resolved code with the path as its only argument and no shell', async () => {
    const child = fakeChild('spawn');
    mocks.spawn.mockReturnValue(child);

    await expect(openInVSCode(FOLDER, only('/opt/homebrew/bin/code'))).resolves.toEqual({ ok: true });

    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(mocks.spawn).toHaveBeenCalledWith('/opt/homebrew/bin/code', [FOLDER], {
      shell: false,
      detached: true,
      stdio: 'ignore',
    });
    expect(child.unref).toHaveBeenCalled();
  });

  it('returns ENOENT without spawning when no code binary exists', async () => {
    await expect(openInVSCode(FOLDER, only())).resolves.toEqual({
      ok: false,
      code: 'ENOENT',
    });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('maps an ENOENT error event to the ENOENT result', async () => {
    mocks.spawn.mockReturnValue(fakeChild('error', Object.assign(new Error('spawn code ENOENT'), { code: 'ENOENT' })));
    await expect(openInVSCode(FOLDER, only('/usr/local/bin/code'))).resolves.toEqual({ ok: false, code: 'ENOENT' });
  });

  it('maps any other error event to FAILED', async () => {
    mocks.spawn.mockReturnValue(fakeChild('error', Object.assign(new Error('spawn code EACCES'), { code: 'EACCES' })));
    await expect(openInVSCode(FOLDER, only('/usr/local/bin/code'))).resolves.toEqual({ ok: false, code: 'FAILED' });
  });

  it('maps a synchronous spawn throw to FAILED', async () => {
    mocks.spawn.mockImplementation(() => {
      throw new TypeError('bad argument');
    });
    await expect(openInVSCode(FOLDER, only('/usr/local/bin/code'))).resolves.toEqual({ ok: false, code: 'FAILED' });
  });
});

/** A fake child that exits with `code` on the next tick. */
function exitingChild(code: number) {
  const child = new EventEmitter();
  setTimeout(() => child.emit('exit', code));
  return child;
}

describe('revealInFinder', () => {
  // Folder names macOS opens as an app, installer or plug-in rather than as a folder.
  it.each([
    `${FOLDER}/wt.app`,
    `${FOLDER}/wt.pkg`,
    `${FOLDER}/wt.mpkg`,
    `${FOLDER}/wt.workflow`,
    `${FOLDER}/wt.prefPane`,
    `${FOLDER}/wt.command`,
    FOLDER,
  ])('reveals %s with open -R and never opens it', async (folder) => {
    mocks.spawn.mockReturnValue(exitingChild(0));
    await expect(revealInFinder(folder)).resolves.toEqual({ ok: true });
    expect(mocks.spawn.mock.calls).toEqual([['/usr/bin/open', ['-R', folder], { shell: false, stdio: 'ignore' }]]);
    expect(mocks.openPath).not.toHaveBeenCalled();
  });

  it('returns FAILED when open exits non-zero', async () => {
    mocks.spawn.mockReturnValue(exitingChild(1));
    await expect(revealInFinder(FOLDER)).resolves.toEqual({ ok: false, code: 'FAILED' });
  });

  it('maps an ENOENT error event to ENOENT', async () => {
    mocks.spawn.mockReturnValue(fakeChild('error', Object.assign(new Error('spawn open ENOENT'), { code: 'ENOENT' })));
    await expect(revealInFinder(FOLDER)).resolves.toEqual({ ok: false, code: 'ENOENT' });
  });

  it('maps a synchronous spawn throw to FAILED', async () => {
    mocks.spawn.mockImplementation(() => {
      throw new TypeError('bad argument');
    });
    await expect(revealInFinder(FOLDER)).resolves.toEqual({ ok: false, code: 'FAILED' });
  });
});

describe('openTerminal', () => {
  it('spawns open -a Terminal with the path as one argument and no shell', async () => {
    mocks.spawn.mockReturnValue(exitingChild(0));
    await expect(openTerminal(FOLDER)).resolves.toEqual({ ok: true });
    expect(mocks.spawn.mock.calls).toEqual([['/usr/bin/open', ['-a', 'Terminal', FOLDER], { shell: false, stdio: 'ignore' }]]);
  });

  it('returns FAILED when open exits non-zero', async () => {
    mocks.spawn.mockReturnValue(exitingChild(1));
    await expect(openTerminal(FOLDER)).resolves.toEqual({ ok: false, code: 'FAILED' });
  });

  it('maps an ENOENT error event to ENOENT', async () => {
    mocks.spawn.mockReturnValue(fakeChild('error', Object.assign(new Error('spawn open ENOENT'), { code: 'ENOENT' })));
    await expect(openTerminal(FOLDER)).resolves.toEqual({ ok: false, code: 'ENOENT' });
  });

  it('maps a synchronous spawn throw to FAILED', async () => {
    mocks.spawn.mockImplementation(() => {
      throw new TypeError('bad argument');
    });
    await expect(openTerminal(FOLDER)).resolves.toEqual({ ok: false, code: 'FAILED' });
  });
});

describe('a hostile worktree path from git (ADR-0020 clause 8)', () => {
  let root: string;
  let hostile: string;
  beforeAll(async () => {
    // realpath: the temp folder sits under a symlink on macOS.
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'openers-hostile-')));
    hostile = path.join(root, '-rf ; $(touch pwned) `id` a b');
    await mkdir(hostile);
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  function openWorktree(channel: string) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const scannedRepos = createScannedRepos();
    const repo = path.join(root, 'app');
    const events: ScanEvent[] = [
      { type: 'scanStarted', roots: [root] },
      { type: 'repoFound', id: repo, name: 'app', path: repo, realpath: repo, displayPath: repo, maybeWorktree: false },
      {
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
          worktrees: [{ path: hostile, branch: '$(reboot)', prunable: false, missing: false }],
          projectTypes: [],
        },
      },
      { type: 'scanFinished' },
    ];
    for (const event of events) scannedRepos.observe(event);
    registerOpenIpc({
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      knownPaths: { isKnownPath: (_p: unknown): _p is string => false },
      scannedRepos,
      openers: {
        openInVSCode: (folder) => openInVSCode(folder, only('/usr/local/bin/code')),
        revealInFinder,
        openTerminal,
      },
    });
    return handlers.get(channel)!({}, { repoId: repo, index: 0 });
  }

  it('reaches spawn for VS Code as one unchanged argument, with no shell', async () => {
    // Built at spawn time: the path check runs first, and the event must not fire before then.
    mocks.spawn.mockImplementation(() => fakeChild('spawn'));
    await expect(openWorktree(IPC_CHANNELS.openVSCode)).resolves.toEqual({ ok: true });
    expect(mocks.spawn.mock.calls).toEqual([['/usr/local/bin/code', [hostile], expect.objectContaining({ shell: false })]]);
  });

  it('reaches spawn for Finder as one unchanged argument after -R, with no shell', async () => {
    mocks.spawn.mockImplementation(() => exitingChild(0));
    await expect(openWorktree(IPC_CHANNELS.openFinder)).resolves.toEqual({ ok: true });
    expect(mocks.spawn.mock.calls).toEqual([['/usr/bin/open', ['-R', hostile], expect.objectContaining({ shell: false })]]);
    expect(mocks.openPath).not.toHaveBeenCalled();
  });

  it('reaches spawn for Terminal as one unchanged argument, with no shell', async () => {
    mocks.spawn.mockImplementation(() => exitingChild(0));
    await expect(openWorktree(IPC_CHANNELS.openTerminal)).resolves.toEqual({ ok: true });
    expect(mocks.spawn.mock.calls).toEqual([['/usr/bin/open', ['-a', 'Terminal', hostile], expect.objectContaining({ shell: false })]]);
  });

  it('starts nothing through a shell or exec', async () => {
    mocks.spawn.mockImplementation(() => exitingChild(0));
    await openWorktree(IPC_CHANNELS.openTerminal);
    for (const mock of [mocks.exec, mocks.execSync, mocks.execFile, mocks.execFileSync, mocks.spawnSync]) {
      expect(mock).not.toHaveBeenCalled();
    }
  });
});

describe('no git', () => {
  it('never starts git from any opener', async () => {
    mocks.spawn
      .mockReturnValueOnce(fakeChild('spawn'))
      .mockReturnValueOnce(exitingChild(0))
      .mockReturnValueOnce(exitingChild(0));
    await openInVSCode(FOLDER, only('/usr/local/bin/code'));
    await revealInFinder(FOLDER);
    await openTerminal(FOLDER);

    const commands = [mocks.spawn, mocks.execFile].flatMap((mock) => mock.mock.calls.map((call) => String(call[0])));
    expect(commands).toEqual(['/usr/local/bin/code', '/usr/bin/open', '/usr/bin/open']);
    expect(commands.some((command) => /(^|\/)git$/.test(command))).toBe(false);
    for (const mock of [mocks.exec, mocks.execSync, mocks.execFileSync, mocks.spawnSync]) {
      expect(mock).not.toHaveBeenCalled();
    }
  });
});
