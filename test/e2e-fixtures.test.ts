import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AHEAD_REPOS,
  FIXTURE_REPOS,
  LAYOUT_LONG_BRANCH,
  LAYOUT_REPOS,
  LAYOUT_WORKTREE_REPOS,
  buildAheadFixture,
  buildFixtureTree,
  buildLayoutFixture,
  fixtureGit,
  porcelainStatus,
} from '../e2e/fixtures/buildFixtures';

// ADR-0019 clause 8 asks for at least 5 repos, 2 of them with worktrees.
describe('layout-shift fixture', () => {
  let base = '';

  afterAll(() => {
    if (base) rmSync(base, { recursive: true, force: true });
  });

  it('builds the repos under the root and their worktrees outside it', () => {
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-layout-fixture-')));
    const root = path.join(base, 'repos');
    const worktrees = path.join(base, 'worktrees');
    const configDir = path.join(base, 'config');
    mkdirSync(configDir);
    buildLayoutFixture(root, worktrees, configDir);

    expect(readdirSync(root).sort()).toEqual([...LAYOUT_REPOS]);
    expect(LAYOUT_REPOS.length).toBeGreaterThanOrEqual(5);
    expect(LAYOUT_WORKTREE_REPOS.length).toBeGreaterThanOrEqual(2);
    const git = (cwd: string, ...args: string[]) => fixtureGit(cwd, configDir, ...args);
    for (const name of LAYOUT_REPOS) {
      const listed = git(path.join(root, name), 'worktree', 'list', '--porcelain')
        .split('\n')
        .filter((line) => line.startsWith('worktree '));
      const expected = (LAYOUT_WORKTREE_REPOS as readonly string[]).includes(name)
        ? [path.join(root, name), path.join(worktrees, `${name}-feature`)]
        : [path.join(root, name)];
      expect(listed.map((line) => line.slice('worktree '.length)), name).toEqual(expected);
    }
    expect(git(path.join(root, 'charlie'), 'branch', '--show-current').trim()).toBe(LAYOUT_LONG_BRANCH);
  });
});

describe('ahead fixture', () => {
  let base = '';

  afterAll(() => {
    if (base) rmSync(base, { recursive: true, force: true });
  });

  it('builds clones under the root, each ahead of its upstream outside it', () => {
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-ahead-fixture-')));
    const root = path.join(base, 'repos');
    const origins = path.join(base, 'origins');
    const configDir = path.join(base, 'config');
    mkdirSync(configDir);
    buildAheadFixture(root, origins, configDir);

    expect(readdirSync(root).sort()).toEqual([...AHEAD_REPOS]);
    AHEAD_REPOS.forEach((name, index) => {
      const git = (...args: string[]) => fixtureGit(path.join(root, name), configDir, ...args).trim();
      expect(git('rev-parse', '--abbrev-ref', '@{upstream}'), name).toBe('origin/main');
      expect(git('rev-list', '--left-right', '--count', '@{upstream}...HEAD'), name).toBe(`0\t${index + 1}`);
      expect(git('remote', 'get-url', 'origin'), name).toBe(path.join(origins, name));
    });
  });
});

// The end-to-end test's unchanged-mtime check only catches a dropped
// GIT_OPTIONAL_LOCKS=0 if a plain `git status` would write the index.
describe('e2e fixture tree', () => {
  let base = '';
  let root = '';
  let configDir = '';

  beforeAll(() => {
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-fixtures-')));
    root = path.join(base, 'repos');
    configDir = path.join(base, 'config');
    mkdirSync(configDir);
    buildFixtureTree(root, configDir);
  });

  afterAll(() => {
    if (base) rmSync(base, { recursive: true, force: true });
  });

  it.each([FIXTURE_REPOS.dirty, FIXTURE_REPOS.noRemote])(
    'leaves the %s index alone with GIT_OPTIONAL_LOCKS=0 and rewrites it without',
    (repo) => {
      const dir = path.join(root, repo);
      const index = path.join(dir, '.git', 'index');
      const before = statSync(index).mtimeMs;

      porcelainStatus(dir, configDir);
      expect(statSync(index).mtimeMs).toBe(before);

      porcelainStatus(dir, configDir, true);
      expect(statSync(index).mtimeMs).not.toBe(before);
    },
  );
});
