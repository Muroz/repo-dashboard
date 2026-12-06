import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type ScanEvent, type WorktreeInfo } from '../../shared/types';
import { runGit, type GitResult, type Spawner } from '../git/runGit';
import { createScannedRepos } from '../scannedRepos';
import { createWorktreeDetailsHandlers, registerWorktreeDetailsIpc, WORKTREE_DETAILS_MESSAGES } from './worktreeDetails';

vi.mock('../git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git/runGit')>()),
  runGit: vi.fn(),
}));
const runGitMock = vi.mocked(runGit);
const actual = await vi.importActual<typeof import('../git/runGit')>('../git/runGit');

const STATUS = '# branch.oid 1234567890abcdef\n# branch.head feature\n# branch.upstream origin/feature\n# branch.ab +2 -0\n1 .M N... 100644 100644 100644 a a f.txt\n';
const LOG = 'Fix it\0Tester\x002026-01-01T00:00:00+00:00\n';

function fakeGit(repoPath: string, args: readonly string[]): Promise<GitResult> {
  if (args[0] === 'status') return Promise.resolve({ ok: true, stdout: STATUS });
  if (args[0] === 'log') return Promise.resolve({ ok: true, stdout: LOG });
  return Promise.reject(new Error(`unexpected git ${args.join(' ')} in ${repoPath}`));
}

let base: string;
let repo: string;
let tree: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'wt-details-')));
  repo = path.join(base, 'app');
  tree = path.join(base, 'app-feature');
  mkdirSync(repo);
  mkdirSync(tree);
  runGitMock.mockReset();
  runGitMock.mockImplementation(fakeGit);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const worktree = (p: string, flags: Partial<WorktreeInfo> = {}): WorktreeInfo => ({
  path: p,
  branch: 'feature',
  prunable: false,
  missing: false,
  ...flags,
});

function scanned(worktrees: WorktreeInfo[]) {
  const scannedRepos = createScannedRepos();
  const events: ScanEvent[] = [
    { type: 'scanStarted', roots: [base] },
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
        worktrees,
        projectTypes: [],
      },
    },
    { type: 'scanFinished' },
  ];
  for (const event of events) scannedRepos.observe(event);
  return { scannedRepos };
}

const LOADED = {
  ok: true,
  details: {
    head: { kind: 'branch', name: 'feature' },
    changes: { staged: 0, modified: 1, untracked: 0 },
    upstream: { name: 'origin/feature', ahead: 2, behind: 0 },
    lastCommit: { subject: 'Fix it', author: 'Tester', date: '2026-01-01T00:00:00+00:00' },
  },
};

describe('getWorktreeDetails', () => {
  it('reads status and the last commit with the worktree at that index as the working folder', async () => {
    const handlers = createWorktreeDetailsHandlers(scanned([worktree(path.join(base, 'other')), worktree(tree)]));
    await expect(handlers.getDetails({ repoId: repo, index: 1 })).resolves.toEqual(LOADED);
    expect(runGitMock.mock.calls.map(([cwd, args, , , options]) => [cwd, args, options?.signal instanceof AbortSignal])).toEqual([
      [tree, ['status', '--porcelain=v2', '--branch'], true],
      [tree, ['log', '-1', '--format=%s%x00%an%x00%aI'], true],
    ]);
  });

  it('runs git in the realpath of a worktree whose path holds spaces, ;, $(...) and a leading -', async () => {
    const hostile = path.join(base, '-rf ; $(touch pwned) `id` a b');
    mkdirSync(hostile);
    const handlers = createWorktreeDetailsHandlers(scanned([worktree(hostile)]));
    await expect(handlers.getDetails({ repoId: repo, index: 0 })).resolves.toEqual(LOADED);
    expect(runGitMock.mock.calls.map(([cwd]) => cwd)).toEqual([realpathSync(hostile), realpathSync(hostile)]);
  });

  it.each([
    { name: 'an unknown repo id', request: () => ({ repoId: path.join(base, 'x'), index: 0 }) },
    { name: 'an index past the end', request: () => ({ repoId: repo, index: 1 }) },
    { name: 'a negative index', request: () => ({ repoId: repo, index: -1 }) },
    { name: 'a fractional index', request: () => ({ repoId: repo, index: 0.5 }) },
    { name: 'an index that is a string', request: () => ({ repoId: repo, index: '0' }) },
    { name: 'a worktree path in place of the repo id', request: () => ({ repoId: tree, index: 0 }) },
    { name: 'the old path-based request', request: () => ({ repoPath: repo, worktreePath: tree }) },
    { name: 'a repo id that is not a string', request: () => ({ repoId: [repo], index: 0 }) },
    { name: 'no request', request: () => undefined },
  ])('refuses $name with UNKNOWN_WORKTREE and runs no git', async ({ request }) => {
    const result = await createWorktreeDetailsHandlers(scanned([worktree(tree)])).getDetails(request());
    expect(result).toEqual({
      ok: false,
      code: 'UNKNOWN_WORKTREE',
      message: WORKTREE_DETAILS_MESSAGES.UNKNOWN_WORKTREE,
    });
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it.each([
    { state: 'prunable', flags: { prunable: true } },
    { state: 'missing', flags: { missing: true } },
    { state: 'prunable', flags: { prunable: true, missing: true } },
  ] as const)('returns state $state for a worktree the scan marked so, and runs no git', async ({ state, flags }) => {
    const result = await createWorktreeDetailsHandlers(scanned([worktree(tree, flags)])).getDetails({
      repoId: repo,
      index: 0,
    });
    expect(result).toEqual({ ok: false, code: 'UNAVAILABLE', state, message: WORKTREE_DETAILS_MESSAGES[state] });
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('returns missing for a worktree whose folder went away after the scan', async () => {
    const handlers = createWorktreeDetailsHandlers(scanned([worktree(tree)]));
    rmSync(tree, { recursive: true });
    await expect(handlers.getDetails({ repoId: repo, index: 0 })).resolves.toMatchObject({
      code: 'UNAVAILABLE',
      state: 'missing',
    });
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('returns missing for a worktree whose folder became a symlink after the scan', async () => {
    const handlers = createWorktreeDetailsHandlers(scanned([worktree(tree)]));
    rmSync(tree, { recursive: true });
    symlinkSync(repo, tree);
    await expect(handlers.getDetails({ repoId: repo, index: 0 })).resolves.toMatchObject({ state: 'missing' });
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('reports a failed git call as FAILED without git stderr', async () => {
    runGitMock.mockImplementation(async (_repoPath, args) => ({
      ok: false,
      error: { kind: 'exit', message: 'git exited with code 128', args, stderr: 'secret value', exitCode: 128 },
    }));
    const result = await createWorktreeDetailsHandlers(scanned([worktree(tree)])).getDetails({ repoId: repo, index: 0 });
    expect(result).toEqual({ ok: false, code: 'FAILED', message: 'git status failed: git exited with code 128' });
  });

  it('reports a path check that throws a non-Error as FAILED', async () => {
    const deps = { ...scanned([worktree(tree)]), checkWorktreePath: () => Promise.reject('boom') };
    await expect(createWorktreeDetailsHandlers(deps).getDetails({ repoId: repo, index: 0 })).resolves.toEqual({
      ok: false,
      code: 'FAILED',
      message: 'boom',
    });
  });
});

describe('cancelWorktreeDetails', () => {
  const longRunningGit = () => longRunningGitFor(tree);

  it('kills the running git child and resolves the call with { cancelled: true }', async () => {
    const git = longRunningGit();
    const handlers = createWorktreeDetailsHandlers(scanned([worktree(tree)]));
    const call = handlers.getDetails({ repoId: repo, index: 0 });
    await vi.waitFor(() => expect(git.started()).toBe(true));
    expect(git.kill).not.toHaveBeenCalled();

    handlers.cancel({ repoId: repo, index: 0 });

    await expect(call).resolves.toEqual({ cancelled: true });
    expect(git.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    // The aborted read never goes on to `git log`.
    expect(runGitMock.mock.calls.map(([, args]) => args[0])).toEqual(['status']);
  });

  it('cancels only the named worktree', async () => {
    const git = longRunningGit();
    const handlers = createWorktreeDetailsHandlers(scanned([worktree(tree)]));
    const call = handlers.getDetails({ repoId: repo, index: 0 });
    await vi.waitFor(() => expect(git.started()).toBe(true));
    for (const other of [{ repoId: repo, index: 1 }, { repoId: path.join(base, 'x'), index: 0 }, null, 'junk']) {
      handlers.cancel(other);
    }
    expect(git.kill).not.toHaveBeenCalled();
    handlers.cancel({ repoId: repo, index: 0 });
    await expect(call).resolves.toEqual({ cancelled: true });
  });

  it('cancels a read still in its path check, before any git runs', async () => {
    let release!: (p: string) => void;
    const deps = {
      ...scanned([worktree(tree)]),
      checkWorktreePath: () => new Promise<string>((resolve) => (release = resolve)),
    };
    const handlers = createWorktreeDetailsHandlers(deps);
    const call = handlers.getDetails({ repoId: repo, index: 0 });
    handlers.cancel({ repoId: repo, index: 0 });
    release(tree);
    await expect(call).resolves.toEqual({ cancelled: true });
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('a newer read of the same worktree cancels the older one', async () => {
    const git = longRunningGit();
    const handlers = createWorktreeDetailsHandlers(scanned([worktree(tree)]));
    const first = handlers.getDetails({ repoId: repo, index: 0 });
    await vi.waitFor(() => expect(git.started()).toBe(true));
    runGitMock.mockImplementation(fakeGit);
    const second = handlers.getDetails({ repoId: repo, index: 0 });
    await expect(first).resolves.toEqual({ cancelled: true });
    await expect(second).resolves.toEqual(LOADED);
    expect(git.kill).toHaveBeenCalledOnce();
  });

  it('reports a read that finished as the cancel arrived as cancelled', async () => {
    let finish!: (result: GitResult) => void;
    runGitMock.mockImplementation(async (_cwd, args) =>
      args[0] === 'log' ? new Promise<GitResult>((resolve) => (finish = resolve)) : fakeGit(_cwd, args),
    );
    const handlers = createWorktreeDetailsHandlers(scanned([worktree(tree)]));
    const call = handlers.getDetails({ repoId: repo, index: 0 });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    handlers.cancel({ repoId: repo, index: 0 });
    finish({ ok: true, stdout: LOG });
    await expect(call).resolves.toEqual({ cancelled: true });
  });

  it('does nothing after the read has finished', async () => {
    const handlers = createWorktreeDetailsHandlers(scanned([worktree(tree)]));
    await expect(handlers.getDetails({ repoId: repo, index: 0 })).resolves.toEqual(LOADED);
    expect(() => handlers.cancel({ repoId: repo, index: 0 })).not.toThrow();
    await expect(handlers.getDetails({ repoId: repo, index: 0 })).resolves.toEqual(LOADED);
  });
});

describe('registerWorktreeDetailsIpc', () => {
  it('answers worktree:details and worktree:cancelDetails through one set of handlers', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    registerWorktreeDetailsIpc({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      ...scanned([worktree(tree)]),
    });
    expect([...handlers.keys()]).toEqual(['worktree:details', 'worktree:cancelDetails']);
    await expect(handlers.get(IPC_CHANNELS.worktreeDetails)!({}, { repoId: repo, index: 0 })).resolves.toEqual(LOADED);

    const git = longRunningGitFor(tree);
    const call = handlers.get(IPC_CHANNELS.worktreeDetails)!({}, { repoId: repo, index: 0 });
    await vi.waitFor(() => expect(git.started()).toBe(true));
    expect(handlers.get(IPC_CHANNELS.worktreeCancelDetails)!({}, { repoId: repo, index: 0 })).toBeUndefined();
    await expect(call).resolves.toEqual({ cancelled: true });
    expect(git.kill).toHaveBeenCalledOnce();
  });
});

/**
 * Runs the real `runGit` with a fake git: `rev-parse` answers at once, and
 * `status` starts a child that never exits until it is killed.
 */
function longRunningGitFor(cwd: string) {
  const kill = vi.fn();
  let started = false;
  const spawner: Spawner = (_file, argv, _options, callback) => {
    if (argv.includes('status')) {
      started = true;
      return { kill };
    }
    callback(null, `${cwd}/.git\n${cwd}/.git\n`, '');
    return {};
  };
  runGitMock.mockImplementation((repoPath, args, _spawner, _locate, options) =>
    actual.runGit(repoPath, args, spawner, () => '/usr/bin/git', options),
  );
  return { kill, started: () => started };
}
