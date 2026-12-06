import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type OpenResult, type RepoDetails, type ScanEvent, type WorktreeInfo } from '../../shared/types';
import { createKnownPaths } from '../knownPaths';
import { registerOpenIpc } from '../openIpc';
import { registerScanIpc, type ScanEventTarget } from '../scan/ipc';
import { createScannedRepos } from '../scannedRepos';

vi.mock('electron', () => ({ shell: { openPath: vi.fn() } }));

const REPO = '/code/app';
const REPO_REAL = '/Volumes/disk/code/app';
const WORKTREE = '/code/app-feature';

function details(worktreePaths: string[]): RepoDetails {
  return {
    head: { kind: 'branch', name: 'main' },
    changes: { staged: 0, modified: 0, untracked: 0 },
    upstream: null,
    lastCommit: null,
    remoteUrl: null,
    webPageUrl: null,
    normalizedRemoteUrl: null,
    worktrees: worktreePaths.map((p) => ({ path: p, branch: 'feature', prunable: false, missing: false })),
    projectTypes: [],
  };
}

const found = (p: string, realpath = p): ScanEvent => ({
  type: 'repoFound',
  id: realpath,
  name: 'app',
  path: p,
  realpath,
  displayPath: p,
  maybeWorktree: false,
});

const scanOf = (...events: ScanEvent[]): ScanEvent[] => [
  { type: 'scanStarted', roots: ['/code'] },
  ...events,
  { type: 'scanFinished' },
];

const CHANNELS = [
  { channel: IPC_CHANNELS.openVSCode, opener: 'openInVSCode' },
  { channel: IPC_CHANNELS.openFinder, opener: 'revealInFinder' },
  { channel: IPC_CHANNELS.openTerminal, opener: 'openTerminal' },
] as const;

function setup(
  events: ScanEvent[] = scanOf(found(REPO, REPO_REAL), { type: 'repoDetails', scanId: 1, id: REPO_REAL, details: details([WORKTREE]) }),
  // The fake paths above do not exist on disk. Pass `null` to check the real disk.
  isDirectory: ((folder: string) => boolean) | null = () => true,
) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const knownPaths = createKnownPaths();
  const scannedRepos = createScannedRepos();
  for (const event of events) {
    knownPaths.observe(event);
    scannedRepos.observe(event);
  }
  const openers = {
    openInVSCode: vi.fn(async (_p: string): Promise<OpenResult> => ({ ok: true })),
    revealInFinder: vi.fn(async (_p: string): Promise<OpenResult> => ({ ok: true })),
    openTerminal: vi.fn(async (_p: string): Promise<OpenResult> => ({ ok: true })),
  };
  registerOpenIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    knownPaths,
    scannedRepos,
    openers,
    // With fake paths, the worktree path check passes each path through.
    ...(isDirectory === null ? {} : { isDirectory, checkWorktreePath: async (p: string) => p }),
  });
  const invoke = (channel: string, arg: unknown) => handlers.get(channel)!({}, arg);
  const nothingOpened = () => {
    for (const fn of Object.values(openers)) expect(fn).not.toHaveBeenCalled();
  };
  return { handlers, knownPaths, openers, invoke, nothingOpened };
}

describe('open IPC handlers', () => {
  it('registers the three channels with the names the preload uses', () => {
    expect([...setup().handlers.keys()]).toEqual(['open:vscode', 'open:finder', 'open:terminal']);
  });

  describe.each(CHANNELS)('$channel', ({ channel, opener }) => {
    it.each([REPO, REPO_REAL, WORKTREE])('accepts the known path %s and opens it', async (p) => {
      const t = setup();
      await expect(t.invoke(channel, p)).resolves.toEqual({ ok: true });
      expect(t.openers[opener]).toHaveBeenCalledWith(p);
    });

    it('passes on the opener result, such as ENOENT', async () => {
      const t = setup();
      t.openers[opener].mockResolvedValueOnce({ ok: false, code: 'ENOENT' });
      await expect(t.invoke(channel, REPO)).resolves.toEqual({ ok: false, code: 'ENOENT' });
    });

    it.each([
      ['an arbitrary folder', '/etc'],
      ['a traversal out of a known repo', '/code/app/../../etc'],
      ['a child of a known repo', '/code/app/src'],
      ['a prefix of a known repo', '/code/ap'],
      ['a relative spelling', 'code/app'],
      ['an option-like string', '--install-extension=evil'],
      ['an empty string', ''],
      ['a number', 42],
      ['null', null],
      ['an array', [REPO]],
      ['an object', { path: REPO }],
    ])('rejects %s without starting anything', async (_name, arg) => {
      const t = setup();
      await expect(t.invoke(channel, arg)).resolves.toEqual({ ok: false, code: 'UNKNOWN_PATH' });
      t.nothingOpened();
    });

    it('opens the normalized path when a known path is spelled with a trailing slash or dot segment', async () => {
      const t = setup();
      await t.invoke(channel, '/code/./app/');
      expect(t.openers[opener]).toHaveBeenCalledWith(REPO);
    });

    describe('with a known worktree path on the real disk', () => {
      let root: string;
      beforeAll(async () => {
        // realpath: the temp folder sits under a symlink on macOS.
        root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'open-ipc-')));
        await mkdir(path.join(root, 'folder'));
        await writeFile(path.join(root, 'x.command'), '#!/bin/sh\n', { mode: 0o755 });
        await symlink(path.join(root, 'x.command'), path.join(root, 'link-to-file'));
        await symlink(path.join(root, 'folder'), path.join(root, 'link-to-folder'));
        await symlink(path.join(root, 'nowhere'), path.join(root, 'dangling'));
      });
      afterAll(() => rm(root, { recursive: true, force: true }));

      const known = (name: string) => {
        const worktree = path.join(root, name);
        const t = setup(scanOf(found(REPO), { type: 'repoDetails', scanId: 1, id: REPO, details: details([worktree]) }), null);
        return { t, worktree };
      };

      // A symlink fails the worktree path check (ADR-0020 clause 8), even to a folder.
      it.each(['x.command', 'link-to-file', 'link-to-folder', 'dangling', 'missing'])(
        'refuses %s, which is not a plain folder, and starts nothing',
        async (name) => {
          const { t, worktree } = known(name);
          await expect(t.invoke(channel, worktree)).resolves.toEqual({ ok: false, code: 'FAILED' });
          t.nothingOpened();
        },
      );

      it('opens a plain folder', async () => {
        const { t, worktree } = known('folder');
        await expect(t.invoke(channel, worktree)).resolves.toEqual({ ok: true });
        expect(t.openers[opener]).toHaveBeenCalledWith(worktree);
      });

      it('opens a repo through a symlinked root, which is no worktree', async () => {
        const repo = path.join(root, 'link-to-folder');
        const t = setup(scanOf(found(repo, path.join(root, 'folder'))), null);
        await expect(t.invoke(channel, repo)).resolves.toEqual({ ok: true });
        expect(t.openers[opener]).toHaveBeenCalledWith(repo);
      });
    });

    describe('with a worktree named by repo id and index (ADR-0020 clause 8)', () => {
      let root: string;
      beforeAll(async () => {
        // realpath: the temp folder sits under a symlink on macOS.
        root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'open-ref-')));
        await mkdir(path.join(root, 'tree'));
        await mkdir(path.join(root, 'stale'));
        await writeFile(path.join(root, 'x.command'), '#!/bin/sh\n', { mode: 0o755 });
        await symlink(path.join(root, 'tree'), path.join(root, 'link'));
      });
      afterAll(() => rm(root, { recursive: true, force: true }));

      const scanWith = (...worktrees: WorktreeInfo[]) => {
        const info = details([]);
        return setup(scanOf(found(REPO), { type: 'repoDetails', scanId: 1, id: REPO, details: { ...info, worktrees } }), null);
      };
      const listed = (name: string, flags: Partial<WorktreeInfo> = {}): WorktreeInfo => ({
        path: path.join(root, name),
        branch: 'feature',
        prunable: false,
        missing: false,
        ...flags,
      });

      it('opens the realpath the scan listed at that index', async () => {
        const t = scanWith(listed('x.command'), listed('tree'));
        await expect(t.invoke(channel, { repoId: REPO, index: 1 })).resolves.toEqual({ ok: true });
        expect(t.openers[opener].mock.calls).toEqual([[path.join(root, 'tree')]]);
      });

      it('opens a prunable worktree whose folder is still there', async () => {
        const t = scanWith(listed('stale', { prunable: true }));
        await expect(t.invoke(channel, { repoId: REPO, index: 0 })).resolves.toEqual({ ok: true });
        expect(t.openers[opener]).toHaveBeenCalledWith(path.join(root, 'stale'));
      });

      it.each([
        ['an unknown repo id', { repoId: '/code/other', index: 0 }],
        ['an index past the end', { repoId: REPO, index: 1 }],
        ['a negative index', { repoId: REPO, index: -1 }],
        ['a fractional index', { repoId: REPO, index: 0.5 }],
        ['an index given as a string', { repoId: REPO, index: '0' }],
        ['a worktree path in place of the repo id', { repoId: WORKTREE, index: 0 }],
      ])('refuses %s with UNKNOWN_PATH and starts nothing', async (_name, ref) => {
        const t = scanWith(listed('tree'));
        await expect(t.invoke(channel, ref)).resolves.toEqual({ ok: false, code: 'UNKNOWN_PATH' });
        t.nothingOpened();
      });

      it.each(['link', 'gone', 'x.command'])('refuses a listed %s that fails the path check, and starts nothing', async (name) => {
        const t = scanWith(listed(name));
        await expect(t.invoke(channel, { repoId: REPO, index: 0 })).resolves.toEqual({ ok: false, code: 'FAILED' });
        t.nothingOpened();
      });
    });
  });
});

describe('knownPaths', () => {
  it('knows nothing before any scan', async () => {
    const t = setup([]);
    await expect(t.invoke(IPC_CHANNELS.openVSCode, REPO)).resolves.toEqual({ ok: false, code: 'UNKNOWN_PATH' });
    t.nothingOpened();
  });

  it('does not resolve symlinks, so only the spellings the scan sent match', () => {
    const known = createKnownPaths();
    for (const event of scanOf(found(REPO, REPO_REAL))) known.observe(event);
    expect(known.isKnownPath(REPO)).toBe(true);
    expect(known.isKnownPath(REPO_REAL)).toBe(true);
    expect(known.isKnownPath('/private/code/app')).toBe(false);
  });

  it('accepts a path as soon as the running scan reports it', () => {
    const known = createKnownPaths();
    known.observe({ type: 'scanStarted', roots: ['/code'] });
    known.observe(found(REPO));
    expect(known.isKnownPath(REPO)).toBe(true);
    known.observe({ type: 'repoDetails', scanId: 1, id: REPO, details: details([WORKTREE]) });
    expect(known.isKnownPath(WORKTREE)).toBe(true);
  });

  it("keeps the last scan's paths while the next scan runs, then drops the ones it did not find", () => {
    const known = createKnownPaths();
    for (const event of scanOf(found(REPO), { type: 'repoDetails', scanId: 1, id: REPO, details: details([WORKTREE]) })) {
      known.observe(event);
    }
    known.observe({ type: 'scanStarted', roots: ['/code'] });
    known.observe(found('/code/other'));
    expect(known.isKnownPath(REPO)).toBe(true);
    expect(known.isKnownPath(WORKTREE)).toBe(true);

    known.observe({ type: 'scanFinished' });
    expect(known.isKnownPath(REPO)).toBe(false);
    expect(known.isKnownPath(WORKTREE)).toBe(false);
    expect(known.isKnownPath('/code/other')).toBe(true);
  });

  it('keeps an entry that failed or was grouped, and ignores root and folder errors', () => {
    const known = createKnownPaths();
    for (const event of scanOf(
      found(REPO),
      { type: 'repoError', id: REPO, message: 'git status failed' },
      found(WORKTREE),
      { type: 'repoGrouped', id: WORKTREE, mainId: REPO },
      { type: 'rootError', path: '/missing', code: 'ENOENT', message: 'no such folder' },
      { type: 'dirError', path: '/code/locked', code: 'EACCES', message: 'denied' },
    )) {
      known.observe(event);
    }
    expect(known.isKnownPath(REPO)).toBe(true);
    expect(known.isKnownPath(WORKTREE)).toBe(true);
    expect(known.isKnownPath('/missing')).toBe(false);
    expect(known.isKnownPath('/code/locked')).toBe(false);
  });
});

describe('scan IPC feeds knownPaths', () => {
  it('passes every scan event to onScanEvent, even after the window closes', async () => {
    let listener: ((event: { sender: ScanEventTarget }) => void) | undefined;
    const known = createKnownPaths();
    const send = vi.fn();
    const ipc = registerScanIpc({
      ipcMain: { on: (_channel, fn) => (listener = fn) },
      getSettings: () => ({ roots: ['/code'], skipList: [], ignorePatterns: [] }),
      runScan: async (_request, emit) => {
        for (const event of scanOf(found(REPO), { type: 'repoDetails', scanId: 1, id: REPO, details: details([WORKTREE]) })) {
          emit(event);
        }
        return { roots: ['/code'], repos: [], grouped: [], rootErrors: [], dirErrors: [] };
      },
      onScanEvent: known.observe,
      onScanResult: async () => undefined,
    });
    listener!({ sender: { send, isDestroyed: () => true } });
    await ipc.idle();

    expect(send).not.toHaveBeenCalled();
    expect(known.isKnownPath(REPO)).toBe(true);
    expect(known.isKnownPath(WORKTREE)).toBe(true);
  });
});
