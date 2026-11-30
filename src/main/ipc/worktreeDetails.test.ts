import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type ScanEvent, type WorktreeInfo } from '../../shared/types';
import { runGit, type GitResult } from '../git/runGit';
import { createScannedRepos } from '../scannedRepos';
import { handleWorktreeDetails, registerWorktreeDetailsIpc, WORKTREE_DETAILS_MESSAGES } from './worktreeDetails';

vi.mock('../git/runGit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../git/runGit')>()),
  runGit: vi.fn(),
}));
const runGitMock = vi.mocked(runGit);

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
      id: repo,
      details: {
        head: { kind: 'branch', name: 'main' },
        changes: { staged: 0, modified: 0, untracked: 0 },
        upstream: null,
        lastCommit: null,
        remoteUrl: null,
        worktrees,
        projectTypes: [],
      },
    },
    { type: 'scanFinished' },
  ];
  for (const event of events) scannedRepos.observe(event);
  return { scannedRepos };
}

describe('handleWorktreeDetails', () => {
  it('reads status and the last commit with the listed worktree as the working folder', async () => {
    const result = await handleWorktreeDetails(scanned([worktree(tree)]), { repoPath: repo, worktreePath: tree });

    expect(result).toEqual({
      ok: true,
      details: {
        head: { kind: 'branch', name: 'feature' },
        changes: { staged: 0, modified: 1, untracked: 0 },
        upstream: { name: 'origin/feature', ahead: 2, behind: 0 },
        lastCommit: { subject: 'Fix it', author: 'Tester', date: '2026-01-01T00:00:00+00:00' },
      },
    });
    expect(runGitMock.mock.calls).toEqual([
      [tree, ['status', '--porcelain=v2', '--branch']],
      [tree, ['log', '-1', '--format=%s%x00%an%x00%aI']],
    ]);
  });

  it.each([
    { name: 'a path not in the list', request: () => ({ repoPath: repo, worktreePath: path.join(base, 'other') }) },
    { name: 'a listed path under another repo', request: () => ({ repoPath: path.join(base, 'x'), worktreePath: tree }) },
    { name: 'the main repo itself', request: () => ({ repoPath: repo, worktreePath: repo }) },
    { name: 'a relative path', request: () => ({ repoPath: repo, worktreePath: 'app-feature' }) },
    { name: 'a path that is not a string', request: () => ({ repoPath: repo, worktreePath: [tree] }) },
    { name: 'no request', request: () => undefined },
  ])('refuses $name with UNKNOWN_WORKTREE and runs no git', async ({ request }) => {
    const result = await handleWorktreeDetails(scanned([worktree(tree)]), request());
    expect(result).toEqual({
      ok: false,
      code: 'UNKNOWN_WORKTREE',
      message: WORKTREE_DETAILS_MESSAGES.UNKNOWN_WORKTREE,
    });
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'a number', repoPath: 1 },
    { name: 'an array', repoPath: ['x'] },
    { name: 'an object', repoPath: { toString: () => 'x' } },
    { name: 'null', repoPath: null },
    { name: 'a missing value', repoPath: undefined },
  ])('refuses a repo path that is $name before it looks up the scan', async ({ repoPath }) => {
    const get = vi.fn(() => ({ path: 'x', remoteUrl: null, worktrees: [worktree(tree)] }));
    const result = await handleWorktreeDetails({ scannedRepos: { get } }, { repoPath, worktreePath: tree });
    expect(result).toEqual({
      ok: false,
      code: 'UNKNOWN_WORKTREE',
      message: WORKTREE_DETAILS_MESSAGES.UNKNOWN_WORKTREE,
    });
    expect(get).not.toHaveBeenCalled();
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('matches a listed path spelled with a trailing slash or a dot segment', async () => {
    const deps = scanned([worktree(tree)]);
    await expect(handleWorktreeDetails(deps, { repoPath: repo, worktreePath: `${tree}/` })).resolves.toMatchObject({
      ok: true,
    });
    await expect(
      handleWorktreeDetails(deps, { repoPath: repo, worktreePath: path.join(base, '.', 'app-feature') }),
    ).resolves.toMatchObject({ ok: true });
  });

  it.each([
    { name: 'prunable', flags: { prunable: true } },
    { name: 'missing', flags: { missing: true } },
  ])('refuses a worktree the scan marked $name and runs no git', async ({ flags }) => {
    const result = await handleWorktreeDetails(scanned([worktree(tree, flags)]), { repoPath: repo, worktreePath: tree });
    expect(result).toEqual({ ok: false, code: 'UNAVAILABLE', message: WORKTREE_DETAILS_MESSAGES.UNAVAILABLE });
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('refuses a worktree whose folder went away after the scan', async () => {
    const deps = scanned([worktree(tree)]);
    rmSync(tree, { recursive: true });
    await expect(handleWorktreeDetails(deps, { repoPath: repo, worktreePath: tree })).resolves.toMatchObject({
      ok: false,
      code: 'UNAVAILABLE',
    });
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('refuses a worktree whose folder became a symlink after the scan', async () => {
    const deps = scanned([worktree(tree)]);
    rmSync(tree, { recursive: true });
    symlinkSync(repo, tree);
    await expect(handleWorktreeDetails(deps, { repoPath: repo, worktreePath: tree })).resolves.toMatchObject({
      ok: false,
      code: 'UNAVAILABLE',
    });
    expect(runGitMock).not.toHaveBeenCalled();
  });

  it('reports a failed git call as FAILED without git stderr', async () => {
    runGitMock.mockImplementation(async (_repoPath, args) => ({
      ok: false,
      error: { kind: 'exit', message: 'git exited with code 128', args, stderr: 'secret value', exitCode: 128 },
    }));
    const result = await handleWorktreeDetails(scanned([worktree(tree)]), { repoPath: repo, worktreePath: tree });
    expect(result).toEqual({ ok: false, code: 'FAILED', message: 'git status failed: git exited with code 128' });
  });

  it('reports a reader that throws a non-Error as FAILED', async () => {
    const deps = { ...scanned([worktree(tree)]), readDetails: () => Promise.reject('boom') };
    await expect(handleWorktreeDetails(deps, { repoPath: repo, worktreePath: tree })).resolves.toEqual({
      ok: false,
      code: 'FAILED',
      message: 'boom',
    });
  });
});

describe('registerWorktreeDetailsIpc', () => {
  it('answers worktree:details through the handler', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    registerWorktreeDetailsIpc({
      ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
      ...scanned([worktree(tree)]),
    });
    const handler = handlers.get(IPC_CHANNELS.worktreeDetails)!;
    await expect(handler({}, { repoPath: repo, worktreePath: tree })).resolves.toMatchObject({ ok: true });
  });
});
