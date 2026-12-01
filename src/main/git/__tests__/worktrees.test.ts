import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseWorktreePorcelain } from '../parseWorktreePorcelain';
import { runGit, type GitResult } from '../runGit';
import { getWorktrees, isLinkedWorktree, isLocalAbsolutePath } from '../worktrees';

vi.mock('../runGit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../runGit')>();
  return { ...actual, runGit: vi.fn() };
});

// Spies on lstat so tests can check which paths getWorktrees touches.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const mocked = { ...actual, lstat: vi.fn(actual.lstat), realpath: vi.fn(actual.realpath) };
  return { ...mocked, default: mocked };
});

const runGitMock = vi.mocked(runGit);
const lstatMock = vi.mocked(lstat);
const realpathMock = vi.mocked(realpath);
const ok = (stdout: string): GitResult => ({ ok: true, stdout });
const failed = (args: readonly string[]): GitResult => ({
  ok: false,
  error: { kind: 'exit', message: 'git exited with code 128', args, stderr: '', exitCode: 128 },
});

// The fixtures replace the temp folder they were recorded in with `@ROOT@`
// (see scripts/record-worktree-fixtures.mts).
const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, '..', '__fixtures__', 'worktree', `${name}.txt`), 'utf8');

const HEAD = 'HEAD 1111111111111111111111111111111111111111';
/** Porcelain output with a main worktree at /r/main and one linked worktree. */
const listWith = (worktreePath: string) =>
  ['worktree /r/main', HEAD, 'branch refs/heads/main', '', `worktree ${worktreePath}`, HEAD, 'detached', ''].join(
    '\n',
  );

let root: string;
const at = (name: string) => path.join(root, name);

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-worktrees-')));
  // The folders the fixtures expect to exist. `old` and `usb` stay missing.
  for (const dir of ['main', 'login', 'detached', 'checkout', 'bare.git']) mkdirSync(at(dir));
  writeFileSync(at('file'), '');
  symlinkSync(at('login'), at('link'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  runGitMock.mockReset();
  lstatMock.mockClear();
  realpathMock.mockClear();
});

async function worktreesFrom(stdout: string) {
  runGitMock.mockResolvedValueOnce(ok(stdout));
  const result = await getWorktrees(at('main'));
  expect(runGitMock).toHaveBeenCalledExactlyOnceWith(at('main'), ['worktree', 'list', '--porcelain']);
  if (!result.ok) throw new Error(result.error.message);
  return result.worktrees;
}

const worktreesFromFixture = (name: string) => worktreesFrom(fixture(name).split('@ROOT@').join(root));

describe('getWorktrees', () => {
  it('reads a worktree on a branch', async () => {
    expect(await worktreesFromFixture('branch')).toEqual([
      { path: at('login'), branch: 'feature/login', detached: false, prunable: false, missing: false },
    ]);
  });

  it('reads a detached worktree', async () => {
    expect(await worktreesFromFixture('detached')).toEqual([
      { path: at('detached'), branch: null, detached: true, prunable: false, missing: false },
    ]);
  });

  it('reads a prunable worktree', async () => {
    expect(await worktreesFromFixture('prunable')).toEqual([
      { path: at('old'), branch: 'old', detached: false, prunable: true, missing: true },
    ]);
  });

  it('marks a locked worktree whose folder is gone as missing but not prunable', async () => {
    expect(await worktreesFromFixture('missing')).toEqual([
      { path: at('usb'), branch: 'usb', detached: false, prunable: false, missing: true },
    ]);
  });

  it('returns an empty array when there are no linked worktrees', async () => {
    expect(await worktreesFromFixture('main-only')).toEqual([]);
  });

  it('drops a bare main repo', async () => {
    expect(await worktreesFromFixture('bare')).toEqual([
      { path: at('checkout'), branch: 'main', detached: false, prunable: false, missing: false },
    ]);
  });

  it('passes a runGit error through unchanged', async () => {
    const failure = failed([]);
    runGitMock.mockResolvedValueOnce(failure);
    expect(await getWorktrees(at('main'))).toBe(failure);
  });

  it.each([
    ['ENOENT', () => at('gone'), null, true],
    ['ENOTDIR', () => at('file/wt'), null, true],
    ['EACCES', () => at('login'), 'EACCES', false],
    ['EIO', () => at('login'), 'EIO', false],
  ] as const)('treats lstat %s as missing: %#', async (_, worktreePath, mockCode, missing) => {
    if (mockCode) lstatMock.mockRejectedValueOnce(Object.assign(new Error(mockCode), { code: mockCode }));
    const [worktree] = await worktreesFrom(listWith(worktreePath()));
    expect(worktree?.missing).toBe(missing);
  });

  it.each([
    '//host/share/wt',
    '\\\\host\\share\\wt',
    '\\\\?\\C:\\wt',
    '\\\\.\\pipe\\wt',
    'relative/wt',
    '/net/host/wt',
    '/Network/Servers/host/wt',
    '/NET/host/wt',
    '/tmp/../net/host/wt',
    '/r/wt\0',
  ])('reports %j as missing without touching it', async (worktreePath) => {
    const [worktree] = await worktreesFrom(listWith(worktreePath));
    expect(worktree?.missing).toBe(true);
    expect(lstatMock).not.toHaveBeenCalled();
  });

  it('marks a worktree missing when fs.realpath fails on it', async () => {
    realpathMock.mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    const [worktree] = await worktreesFrom(listWith(at('login')));
    expect(worktree?.missing).toBe(true);
    expect(realpathMock).toHaveBeenCalledWith(at('login'));
  });

  it('marks a worktree missing when fs.realpath gives a relative path', async () => {
    realpathMock.mockResolvedValueOnce('login' as never);
    const [worktree] = await worktreesFrom(listWith(at('login')));
    expect(worktree?.missing).toBe(true);
  });

  it.each(['link', 'link/sub'])('reports a path through a symlink (%s) as missing without following it', async (name) => {
    const [worktree] = await worktreesFrom(listWith(at(name)));
    expect(worktree?.missing).toBe(true);
    const touched = lstatMock.mock.calls.map(([p]) => p);
    expect(touched).toContain(at('link'));
    expect(touched).not.toContain(at('link/sub'));
  });
});

describe('isLocalAbsolutePath', () => {
  it.each([
    ['C:\\r\\wt', true],
    ['C:/r/wt', true],
    ['\\r\\wt', false],
    ['C:r\\wt', false],
    ['\\\\host\\share\\wt', false],
    ['\\\\?\\C:\\wt', false],
    ['//?/C:/wt', false],
    ['\\\\.\\COM1', false],
  ])('on Windows, %j is local: %s', (p, expected) => {
    expect(isLocalAbsolutePath(p, 'win32')).toBe(expected);
  });

  it.each([
    ['/Users/me/wt', true],
    ['/network-share/wt', true],
    ['/netx', true],
    ['/net', false],
    ['/Network', false],
  ])('on macOS, %j is local: %s', (p, expected) => {
    expect(isLocalAbsolutePath(p, 'darwin')).toBe(expected);
  });
});

describe('parseWorktreePorcelain', () => {
  it('returns [] for empty output', () => {
    expect(parseWorktreePorcelain('')).toEqual([]);
  });

  it('keeps output order, skips unknown lines and needs no trailing newline', () => {
    const stdout = [
      'stray line before any worktree',
      'branch refs/heads/stray',
      'worktree /r/main',
      HEAD,
      'branch refs/heads/main',
      '',
      'worktree /r/b',
      HEAD,
      'branch refs/heads/b',
      'some-future-field yes',
      '',
      'worktree /r/c',
      HEAD,
      'branch refs/remotes/origin/c',
      '',
      'worktree /r/a',
      HEAD,
      'detached',
      'prunable',
    ].join('\n');
    expect(parseWorktreePorcelain(stdout)).toEqual([
      { path: '/r/b', branch: 'b', detached: false, prunable: false },
      { path: '/r/c', branch: 'refs/remotes/origin/c', detached: false, prunable: false },
      { path: '/r/a', branch: null, detached: true, prunable: true },
    ]);
  });
});

describe('isLinkedWorktree', () => {
  const DIRS = ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'];
  const LIST = ['worktree', 'list', '--porcelain'];

  it('reports a main repo as not linked', async () => {
    runGitMock.mockResolvedValueOnce(ok('/r/main/.git\n/r/main/.git\n'));
    expect(await isLinkedWorktree('/r/main')).toEqual({ ok: true, linked: false, mainRepoPath: null });
    expect(runGitMock).toHaveBeenCalledExactlyOnceWith('/r/main', DIRS);
  });

  it.each([
    ['a main repo with a .git folder', '/r/main/.git', 'worktree /r/main\nHEAD x\nbranch refs/heads/main\n', '/r/main'],
    ['a bare repo', '/r/bare.git', 'worktree /r/bare.git\nbare\n', '/r/bare.git'],
    ['a main repo with a separate git dir', '/r/gitdirs/proj', 'worktree /r/proj\nHEAD x\n', '/r/proj'],
    ['a bare repo in a folder named .git', '/r/proj/.git', 'worktree /r/proj/.git\nbare\n', '/r/proj/.git'],
  ])('takes the main repo of %s from git', async (_, commonDir, mainBlock, mainRepoPath) => {
    runGitMock
      .mockResolvedValueOnce(ok(`${commonDir}\n${commonDir}/worktrees/wt\n`))
      .mockResolvedValueOnce(ok(`${mainBlock}\nworktree /r/wt\nHEAD x\ndetached\n`));
    expect(await isLinkedWorktree('/r/wt')).toEqual({ ok: true, linked: true, mainRepoPath });
    expect(runGitMock.mock.calls).toEqual([
      ['/r/wt', DIRS],
      ['/r/wt', LIST],
    ]);
  });

  it.each([
    ['one path', '/r/main/.git\n'],
    ['no output', ''],
    ['three paths', '/r/a/.git\n/r/a/.git\n/r/b\n'],
    ['the echoed flag from git before 2.31', '--path-format=absolute\n.git\n.git\n'],
    ['relative paths', '.git\n.git/worktrees/wt\n'],
  ])('fails when rev-parse prints %s', async (_, stdout) => {
    runGitMock.mockResolvedValueOnce(ok(stdout));
    const result = await isLinkedWorktree('/r/wt');
    expect(result.ok).toBe(false);
    expect(runGitMock).toHaveBeenCalledOnce();
  });

  it('fails when worktree list prints no worktree', async () => {
    runGitMock.mockResolvedValueOnce(ok('/r/main/.git\n/r/main/.git/worktrees/wt\n')).mockResolvedValueOnce(ok(''));
    expect((await isLinkedWorktree('/r/wt')).ok).toBe(false);
  });

  it.each([
    ['rev-parse', [failed(DIRS)]],
    ['worktree list', [ok('/r/main/.git\n/r/main/.git/worktrees/wt\n'), failed(LIST)]],
  ])('passes a %s failure through unchanged', async (_, results) => {
    for (const result of results) runGitMock.mockResolvedValueOnce(result);
    expect(await isLinkedWorktree('/r/wt')).toBe(results.at(-1));
  });
});
