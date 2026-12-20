import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AHEAD_REPOS,
  EXAMPLE_PLUGIN_DIR,
  EXAMPLE_PLUGIN_STATE_ENV,
  FIXTURE_REPOS,
  LAYOUT_LONG_BRANCH,
  LAYOUT_REPOS,
  LAYOUT_WORKTREE_REPOS,
  approvedHashesFrom,
  buildAheadFixture,
  buildFixtureTree,
  buildLayoutFixture,
  fixtureGit,
  porcelainStatus,
  writeExamplePluginSettings,
  writeFixtureSettings,
  writeUnapprovedExamplePluginSettings,
} from '../e2e/fixtures/buildFixtures';
import { pluginsFromFile } from '../src/main/persistence/settingsStore';
import { MANIFEST_FILE, hashPluginFiles } from '../src/main/plugins/pluginHash';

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

/** The state folder variable as this file found it, before any test set it. */
const stateEnvAtStart = process.env[EXAMPLE_PLUGIN_STATE_ENV];

describe('plugin settings fixtures', () => {
  const examplesDir = path.resolve('protocol/examples');
  const exampleDir = path.join(examplesDir, 'example-plugin');
  let userDataDir = '';
  let savedStateEnv: string | undefined;

  // writeExamplePluginSettings sets the state folder variable for the whole
  // process, so each test puts it back for the tests after it.
  beforeEach(() => {
    userDataDir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-plugin-settings-'));
    savedStateEnv = process.env[EXAMPLE_PLUGIN_STATE_ENV];
  });

  afterEach(() => {
    if (savedStateEnv === undefined) delete process.env[EXAMPLE_PLUGIN_STATE_ENV];
    else process.env[EXAMPLE_PLUGIN_STATE_ENV] = savedStateEnv;
    rmSync(userDataDir, { recursive: true, force: true });
  });

  const written = (): Record<string, unknown> =>
    JSON.parse(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')) as Record<string, unknown>;

  it('writes the example plugin by absolute path, enabled, with the hashes hashPluginFiles returns', async () => {
    await writeExamplePluginSettings(userDataDir, { roots: ['/repos'] });

    const settings = written();
    expect(settings.roots).toEqual(['/repos']);
    const expected = await hashPluginFiles({ path: exampleDir, kind: 'folder' });
    expect(expected.command).toMatch(/^[0-9a-f]{64}$/);
    expect(expected.manifest).toMatch(/^[0-9a-f]{64}$/);
    expect(settings.plugins).toEqual([
      {
        path: exampleDir,
        kind: 'folder',
        enabled: true,
        approvedHashes: { command: expected.command, manifest: expected.manifest },
        protocolVersion: 1,
      },
    ]);
    // The stored version is the one the plugin declares, so the app runs it without a new review.
    const manifest = JSON.parse(readFileSync(path.join(exampleDir, MANIFEST_FILE), 'utf8')) as { protocolVersion: unknown };
    expect(manifest.protocolVersion).toBe(1);
    expect(path.isAbsolute(EXAMPLE_PLUGIN_DIR)).toBe(true);

    // The hashes are SHA-256 of the files on disk, not only what the function says.
    const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
    expect(expected.manifest).toBe(sha256(path.join(exampleDir, MANIFEST_FILE)));
    expect(expected.command).toBe(sha256(expected.commandPath!));
    expect(path.dirname(expected.commandPath!)).toBe(exampleDir);

    // The settings store loads the record unchanged, so the app sees it enabled.
    expect(pluginsFromFile(settings.plugins)).toEqual(settings.plugins);
  });

  it('replaces any plugins passed in with only the example plugin', async () => {
    const other = { path: '/elsewhere/plugin', kind: 'executable', enabled: true, approvedHashes: { command: 'x' } } as const;
    await writeExamplePluginSettings(userDataDir, { roots: [], plugins: [other] });

    const plugins = written().plugins as { path: string }[];
    expect(plugins.map((plugin) => plugin.path)).toEqual([exampleDir]);
  });

  it('points the example plugin state folder beside userData, inside the test temp folder', async () => {
    const nested = path.join(userDataDir, 'userData');
    mkdirSync(nested);
    await writeExamplePluginSettings(nested, { roots: [] });
    expect(process.env[EXAMPLE_PLUGIN_STATE_ENV]).toBe(path.join(userDataDir, 'example-plugin-state'));
  });

  it('writes only plugin paths under protocol/examples/', async () => {
    await writeExamplePluginSettings(userDataDir, { roots: [] });

    const plugins = written().plugins as { path: string }[];
    expect(plugins.length).toBeGreaterThan(0);
    for (const plugin of plugins) expect(plugin.path.startsWith(examplesDir + path.sep)).toBe(true);
  });

  it('writes the example plugin as just added: off, never approved, in place of any plugins passed in', () => {
    const other = { path: '/elsewhere/plugin', kind: 'executable', enabled: true, approvedHashes: { command: 'x' } } as const;
    writeUnapprovedExamplePluginSettings(userDataDir, { roots: ['/repos'], plugins: [other] });

    const settings = written();
    expect(settings.roots).toEqual(['/repos']);
    expect(settings.plugins).toEqual([{ path: exampleDir, kind: 'folder', enabled: false, approvedHashes: null }]);
    // The settings store loads the record unchanged, so the app shows it as needing review.
    expect(pluginsFromFile(settings.plugins)).toEqual(settings.plugins);
    expect(process.env[EXAMPLE_PLUGIN_STATE_ENV]).toBe(path.join(path.dirname(userDataDir), 'example-plugin-state'));
  });

  it('writes no plugin record in the default fixture settings', () => {
    writeFixtureSettings(userDataDir, { roots: ['/repos'], showHostCounts: true });

    const settings = written();
    expect(settings).toEqual({ roots: ['/repos'], showHostCounts: true });
    expect(settings).not.toHaveProperty('plugins');
  });

  it.each([
    ['command', { commandPath: null, command: null, manifest: 'a'.repeat(64) }],
    ['manifest', { commandPath: '/x', command: 'a'.repeat(64), manifest: null }],
    ['missing manifest', { commandPath: '/x', command: 'a'.repeat(64) }],
  ])('refuses to build a record when the %s hash is absent', (_name, hashes) => {
    expect(() => approvedHashesFrom(hashes)).toThrow(/Could not hash the example plugin/);
  });

  it('keeps the plugin runner out of the fixtures and this test', () => {
    const runner = path.resolve('src/main/plugins/runner.ts');
    const pluginHash = path.resolve('src/main/plugins/pluginHash.ts');
    const reached = relativeImportGraph(path.resolve('test/e2e-fixtures.test.ts'));
    // Proves the walk follows the fixture into src/, so a miss below means something.
    expect(reached).toContain(path.resolve('e2e/fixtures/buildFixtures.ts'));
    expect(reached).toContain(pluginHash);
    expect(existsSync(runner)).toBe(true);
    expect(reached).not.toContain(runner);
  });
});

// Runs after the suite above, which calls writeExamplePluginSettings in several tests.
describe('after the plugin settings fixtures', () => {
  it('leaves the example plugin state folder variable as the file found it', () => {
    expect(process.env[EXAMPLE_PLUGIN_STATE_ENV]).toBe(stateEnvAtStart);
  });
});

/**
 * Every file reachable from `entry` through relative imports, including type
 * imports and dynamic `import()`. Package imports are not followed.
 */
function relativeImportGraph(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  const resolve = (from: string, spec: string): string | null => {
    const base = path.resolve(path.dirname(from), spec);
    const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')];
    return candidates.find((file) => existsSync(file) && statSync(file).isFile()) ?? null;
  };
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\b(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = resolve(file, match[1]!);
      if (target !== null) queue.push(target);
    }
  }
  return seen;
}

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
