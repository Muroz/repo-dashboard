import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE_REPOS, buildFixtureTree, porcelainStatus } from '../e2e/fixtures/buildFixtures';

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
