import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getStatus } from './getStatus';
import { getRepoDetails } from './repoDetails';
import { gitEnv, runGit } from './runGit';

vi.mock('./runGit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./runGit')>();
  return { ...actual, runGit: vi.fn(actual.runGit) };
});

// Counts `git status --porcelain` (v1) lines the plain way, as a check that
// does not share code with the v2 parser.
function countPorcelainV1(stdout: string) {
  let staged = 0;
  let modified = 0;
  let untracked = 0;
  for (const line of stdout.split('\n').filter(Boolean)) {
    if (line.startsWith('??')) {
      untracked += 1;
      continue;
    }
    if (line[0] !== ' ') staged += 1;
    if (line[1] !== ' ') modified += 1;
  }
  return { staged, modified, untracked };
}

describe('getStatus on a real repo', () => {
  let dir: string;
  // The test builds this repo itself, so it may run git directly.
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, env: gitEnv(), encoding: 'utf8' });

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-status-'));
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(dir, 'both.txt'), 'one\n');
    writeFileSync(path.join(dir, 'old.txt'), 'rename me\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'first');

    writeFileSync(path.join(dir, 'both.txt'), 'two\n');
    git('add', 'both.txt');
    writeFileSync(path.join(dir, 'both.txt'), 'three\n');
    git('mv', 'old.txt', 'new.txt');
    writeFileSync(path.join(dir, 'untracked.txt'), 'new\n');
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('matches the counts from git status --porcelain', async () => {
    const result = await getStatus(dir);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const expected = countPorcelainV1(git('status', '--porcelain'));
    expect(expected).toEqual({ staged: 2, modified: 1, untracked: 1 });
    expect(result.status).toMatchObject({
      ...expected,
      clean: false,
      branch: 'main',
      detached: false,
      upstream: null,
      ahead: null,
      behind: null,
    });
    expect(result.status.shortHash).toBe(git('rev-parse', '--short=7', 'HEAD').trim());
  });

  it('runs only the status command and never fetches', async () => {
    const spy = vi.mocked(runGit);
    spy.mockClear();

    await getStatus(dir);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(dir, ['status', '--porcelain=v2', '--branch']);
    expect(spy.mock.calls.flatMap(([, args]) => args)).not.toContain('fetch');
    expect(existsSync(path.join(dir, '.git', 'FETCH_HEAD'))).toBe(false);
  });
});

describe('getRepoDetails on a real repo with no commits', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-initial-'));
    execFileSync('git', ['init', '-q', '-b', 'trunk'], { cwd: dir, env: gitEnv() });
    writeFileSync(path.join(dir, 'draft.txt'), 'new\n');
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reports no last commit and the branch that status reports, running only status', async () => {
    const spy = vi.mocked(runGit);
    spy.mockClear();

    const details = await getRepoDetails(dir);
    const commands = spy.mock.calls.map(([, args]) => args.join(' '));

    const status = await getStatus(dir);
    if (!status.ok) throw new Error('git status failed');
    expect(status.status.branch).toBe('trunk');
    expect(details).toMatchObject({
      head: { kind: 'branch', name: status.status.branch },
      lastCommit: null,
      changes: { staged: 0, modified: 0, untracked: 1 },
    });
    expect(commands).toEqual(['status --porcelain=v2 --branch']);
  });
});

describe('getStatus outside a repo', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-not-a-repo-'));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('passes the runGit error through unchanged', async () => {
    const spy = vi.mocked(runGit);
    spy.mockClear();

    const result = await getStatus(dir);

    const returned = await spy.mock.results[0]!.value;
    expect(returned.ok).toBe(false);
    expect(result).toBe(returned);
  });
});
