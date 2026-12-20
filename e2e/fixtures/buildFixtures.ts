// Builds the scratch repos the end-to-end test scans. Test code, so it runs
// system git directly rather than through `runGit`: it needs `init`, `commit`
// and `worktree add`, which the app's allowlist refuses (ADR-0001). It plants
// no hostile repo config; the `runGit` tests cover that (ADR-0006).

import { execFileSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// Only the hashing module: fixtures must never import the plugin runner
// (ADR-0047 clause 9).
import { hashPluginFiles, type PluginFileHashes } from '../../src/main/plugins/pluginHash';
import type { PluginApprovedHashes, PluginRecord, Settings } from '../../src/shared/types';

/** The repos `buildFixtureTree` makes, by folder name under the root. */
export const FIXTURE_REPOS = {
  dirty: 'dirty',
  detached: 'detached',
  main: 'main',
  noCommit: 'no-commit',
  withRemote: 'with-remote',
  noRemote: 'no-remote',
  webPage: 'web-page',
} as const;

/** The linked worktree of `main`, a sibling folder under the same root. */
export const LINKED_WORKTREE = 'main-linked';

/** Every repo folder under the root, including the linked worktree. */
export const FIXTURE_DIRS: readonly string[] = [...Object.values(FIXTURE_REPOS), LINKED_WORKTREE];

/**
 * The environment every fixture git call gets. It drops inherited `GIT_*`
 * variables and points global config at a file this module writes, so the
 * user's own git config can't change the result. Fixed names and dates make
 * every run build the same commits.
 */
export function fixtureGitEnv(globalConfig: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.toUpperCase().startsWith('GIT_')) env[key] = value;
  }
  return {
    ...env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture Author',
    GIT_AUTHOR_EMAIL: 'fixture@example.com',
    GIT_COMMITTER_NAME: 'Fixture Author',
    GIT_COMMITTER_EMAIL: 'fixture@example.com',
    GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
    GIT_TERMINAL_PROMPT: '0',
  };
}

type Git = (cwd: string, ...args: string[]) => string;

function gitRunner(configDir: string): Git {
  const globalConfig = path.join(configDir, 'gitconfig');
  writeFileSync(globalConfig, '[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n');
  const env = fixtureGitEnv(globalConfig);
  return (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });
}

function write(dir: string, file: string, text: string): void {
  writeFileSync(path.join(dir, file), text);
}

function committedRepo(git: Git, dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  write(dir, 'README.md', `# ${path.basename(dir)}\n`);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
}

/**
 * Moves a tracked file's mtime forward without changing its content. A plain
 * `git status` would then rehash the file and rewrite `.git/index`; one run
 * with `GIT_OPTIONAL_LOCKS=0` leaves the index alone. That makes the
 * unchanged-mtime check fail if the app ever drops that variable.
 */
function staleIndexEntry(dir: string, file: string): void {
  const later = new Date('2026-06-01T00:00:00Z');
  utimesSync(path.join(dir, file), later, later);
}

/**
 * Builds the repos in `FIXTURE_REPOS` and the linked worktree under `root`.
 * `configDir` holds the git config file; keep it outside `root`.
 */
export function buildFixtureTree(root: string, configDir: string): void {
  const git = gitRunner(configDir);
  mkdirSync(root, { recursive: true });

  const dirty = path.join(root, FIXTURE_REPOS.dirty);
  committedRepo(git, dirty);
  write(dirty, 'staged.txt', 'one\n');
  write(dirty, 'modified.txt', 'one\n');
  write(dirty, 'touched.txt', 'one\n');
  git(dirty, 'add', '.');
  git(dirty, 'commit', '-q', '-m', 'second');
  write(dirty, 'staged.txt', 'two\n');
  git(dirty, 'add', 'staged.txt');
  write(dirty, 'modified.txt', 'two\n');
  write(dirty, 'untracked.txt', 'new\n');
  staleIndexEntry(dirty, 'touched.txt');

  const detached = path.join(root, FIXTURE_REPOS.detached);
  committedRepo(git, detached);
  git(detached, 'commit', '-q', '--allow-empty', '-m', 'second');
  git(detached, 'checkout', '-q', '--detach', 'HEAD~1');

  const main = path.join(root, FIXTURE_REPOS.main);
  committedRepo(git, main);
  git(main, 'worktree', 'add', '-q', '-b', 'feature', path.join(root, LINKED_WORKTREE));

  const noCommit = path.join(root, FIXTURE_REPOS.noCommit);
  mkdirSync(noCommit);
  git(noCommit, 'init', '-q');

  const withRemote = path.join(root, FIXTURE_REPOS.withRemote);
  committedRepo(git, withRemote);
  // `.invalid` never resolves, so even a stray fetch could reach no one.
  git(withRemote, 'remote', 'add', 'origin', 'https://example.invalid/with-remote.git');

  const noRemote = path.join(root, FIXTURE_REPOS.noRemote);
  committedRepo(git, noRemote);
  staleIndexEntry(noRemote, 'README.md');

  buildGithubRepo(root, configDir);
}

/** Builds `FIXTURE_REPOS.webPage` under `root`, a committed repo whose origin is on github.com. */
export function buildGithubRepo(root: string, configDir: string): void {
  const git = gitRunner(configDir);
  const dir = path.join(root, FIXTURE_REPOS.webPage);
  committedRepo(git, dir);
  // `remote add` only writes the config; nothing fetches from this host.
  git(dir, 'remote', 'add', 'origin', 'https://github.com/example/fixture.git');
}

/** The repos `buildLayoutFixture` makes under its root, in name order. */
export const LAYOUT_REPOS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'] as const;

/** The `LAYOUT_REPOS` that get a linked worktree. */
export const LAYOUT_WORKTREE_REPOS = ['alpha', 'delta'] as const;

/** A branch name long enough to need cutting on any card width. */
export const LAYOUT_LONG_BRANCH = `feature/${'very-long-branch-name-'.repeat(8)}end`;

/**
 * Builds the repos the layout-shift test scans: `LAYOUT_REPOS` under `root`,
 * with a linked worktree for each of `LAYOUT_WORKTREE_REPOS` under
 * `worktreesDir`. Keep `worktreesDir` outside `root`, so the scan lists each
 * worktree only inside its repo's card and never as an entry of its own.
 * `charlie` sits on `LAYOUT_LONG_BRANCH` and `bravo` has a long commit subject.
 */
export function buildLayoutFixture(root: string, worktreesDir: string, configDir: string): void {
  const git = gitRunner(configDir);
  mkdirSync(root, { recursive: true });
  mkdirSync(worktreesDir, { recursive: true });
  for (const name of LAYOUT_REPOS) committedRepo(git, path.join(root, name));
  for (const name of LAYOUT_WORKTREE_REPOS) {
    git(path.join(root, name), 'worktree', 'add', '-q', '-b', `${name}-feature`, path.join(worktreesDir, `${name}-feature`));
  }
  git(path.join(root, 'charlie'), 'checkout', '-q', '-b', LAYOUT_LONG_BRANCH);
  git(path.join(root, 'bravo'), 'commit', '-q', '--allow-empty', '-m', `A long subject ${'that goes on '.repeat(20)}`);
}

/**
 * Builds one committed repo under `root` for each key of `repos`, with an
 * empty file for each marker name its value lists, such as `package.json`.
 * The app reads only the names, so the files can be empty (ADR-0041 clause 8).
 */
export function buildTypedRepos(root: string, configDir: string, repos: Readonly<Record<string, readonly string[]>>): void {
  const git = gitRunner(configDir);
  mkdirSync(root, { recursive: true });
  for (const [name, markers] of Object.entries(repos)) {
    const dir = path.join(root, name);
    committedRepo(git, dir);
    for (const marker of markers) write(dir, marker, '');
  }
}

/** The repo `buildUnfetchableRepo` makes under its root. */
export const UNFETCHABLE_REPO = 'unfetchable';

/**
 * Builds one committed repo under `root` whose origin is a local path that
 * doesn't exist, so a fetch fails without using the network.
 */
export function buildUnfetchableRepo(root: string, configDir: string): void {
  const git = gitRunner(configDir);
  const dir = path.join(root, UNFETCHABLE_REPO);
  committedRepo(git, dir);
  git(dir, 'remote', 'add', 'origin', path.join(configDir, 'missing-origin'));
}

/** The repos `buildAheadFixture` makes under its root. The one at index `i` is `i + 1` commits ahead. */
export const AHEAD_REPOS = ['ahead-a', 'ahead-b', 'ahead-c', 'ahead-d'] as const;

/**
 * Builds the repos the disclosure test scans: each of `AHEAD_REPOS` is a clone
 * under `root` of a repo in `originsDir`, with commits its upstream lacks, so
 * every card has an ahead commit list. Keep `originsDir` outside `root`.
 * Each origin also commits an empty file for each name in `markers`, such as
 * `package.json`, so the scan finds those project types and the type filter
 * shows their toggles.
 */
export function buildAheadFixture(
  root: string,
  originsDir: string,
  configDir: string,
  markers: readonly string[] = [],
): void {
  const git = gitRunner(configDir);
  mkdirSync(root, { recursive: true });
  mkdirSync(originsDir, { recursive: true });
  AHEAD_REPOS.forEach((name, index) => {
    const origin = path.join(originsDir, name);
    const clone = path.join(root, name);
    committedRepo(git, origin);
    if (markers.length > 0) {
      for (const marker of markers) write(origin, marker, '');
      git(origin, 'add', '.');
      git(origin, 'commit', '-q', '-m', 'markers');
    }
    git(originsDir, 'clone', '-q', origin, clone);
    for (let i = 0; i <= index; i++) git(clone, 'commit', '-q', '--allow-empty', '-m', `ahead ${i + 1}`);
  });
}

/** Builds `count` small committed repos named `repo-000`, `repo-001` and so on under `root`. */
export function buildManyRepos(root: string, configDir: string, count: number): string[] {
  const git = gitRunner(configDir);
  mkdirSync(root, { recursive: true });
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    const name = `repo-${String(i).padStart(3, '0')}`;
    committedRepo(git, path.join(root, name));
    names.push(name);
  }
  return names;
}

/**
 * Runs git in `dir` with the fixture environment, for tests that check what a
 * builder made. `configDir` is the one the builder got.
 */
export function fixtureGit(dir: string, configDir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, env: fixtureGitEnv(path.join(configDir, 'gitconfig')), encoding: 'utf8' });
}

/**
 * The folder that holds the protocol's example plugin. End-to-end tests run
 * against this plugin only (ADR-0046 clauses 9 and 10).
 */
export const PROTOCOL_EXAMPLES_DIR = path.resolve(__dirname, '../../protocol/examples');

/** The example folder plugin, stored by absolute path as the app stores plugins. */
export const EXAMPLE_PLUGIN_DIR = path.join(PROTOCOL_EXAMPLES_DIR, 'example-plugin');

/** The `settings.json` fields a fixture writes. Any field left out takes the app's default. */
export type FixtureSettings = Partial<Settings>;

/**
 * Writes `settings.json` in `userDataDir` with exactly `settings`. It adds no
 * `plugins` field, so the app launches with no plugin, as ADR-0047 clause 16
 * expects of the default-settings specs.
 */
export function writeFixtureSettings(userDataDir: string, settings: FixtureSettings): void {
  writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify(settings));
}

/**
 * Turns `hashPluginFiles` output into the hashes a settings record stores.
 * Throws when the command or manifest could not be hashed, so a broken
 * example fails the fixture instead of loading as a disabled plugin.
 */
export function approvedHashesFrom(hashes: PluginFileHashes): PluginApprovedHashes {
  if (hashes.command === null || hashes.manifest === null || hashes.manifest === undefined) {
    throw new Error(`Could not hash the example plugin in ${EXAMPLE_PLUGIN_DIR}`);
  }
  return { command: hashes.command, manifest: hashes.manifest };
}

/**
 * The record of the example plugin as if the user had approved and enabled
 * it: its hashes are those of the files on disk now (ADR-0047 clause 7), and
 * its protocol version is the one its `describe` declares (ADR-0055 clause 11).
 */
export async function examplePluginRecord(): Promise<PluginRecord> {
  const record = { path: EXAMPLE_PLUGIN_DIR, kind: 'folder' } as const;
  return { ...record, enabled: true, approvedHashes: approvedHashesFrom(await hashPluginFiles(record)), protocolVersion: 1 };
}

/** The environment variable that names the folder where the example plugin keeps its job state. */
export const EXAMPLE_PLUGIN_STATE_ENV = 'EXAMPLE_PLUGIN_STATE_DIR';

/**
 * Writes `settings.json` in `userDataDir` with `settings` and the example
 * plugin enabled, so the app launches with a plugin already on. It replaces
 * any `plugins` field in `settings`.
 *
 * It also sets `EXAMPLE_PLUGIN_STATE_DIR` in this process's environment to
 * `example-plugin-state` beside `userDataDir`, so the plugin keeps job state
 * in the test's own temp folder rather than the shared system one. An app you
 * launch afterwards with this process's environment hands the variable to the
 * plugin: the runner starts plugins with the login shell's environment, which
 * inherits the app's, or with the app's own. The folder sits outside `userDataDir`,
 * because ADR-0056 clause 1 allows no job file there other than `jobs.json`.
 *
 * The variable stays set after the test. A test that runs in the same process
 * as other tests saves and restores it, as `test/e2e-fixtures.test.ts` does.
 * The e2e specs that call this launch the app with this process's environment
 * and don't restore it. A later test there either calls this again, which
 * replaces the value, or launches without the example plugin, which never reads it.
 */
export async function writeExamplePluginSettings(userDataDir: string, settings: FixtureSettings): Promise<void> {
  writeFixtureSettings(userDataDir, { ...settings, plugins: [await examplePluginRecord()] });
  process.env[EXAMPLE_PLUGIN_STATE_ENV] = path.join(path.dirname(userDataDir), 'example-plugin-state');
}

/**
 * Writes `settings.json` in `userDataDir` with `settings` and the example
 * plugin added but never approved: `enabled: false` and `approvedHashes:
 * null`, as the Settings add flow stores it (ADR-0047 clause 1). It replaces
 * any `plugins` field in `settings`, and sets `EXAMPLE_PLUGIN_STATE_DIR` as
 * `writeExamplePluginSettings` does, for the time the user approves it.
 */
export function writeUnapprovedExamplePluginSettings(userDataDir: string, settings: FixtureSettings): void {
  const record: PluginRecord = { path: EXAMPLE_PLUGIN_DIR, kind: 'folder', enabled: false, approvedHashes: null };
  writeFixtureSettings(userDataDir, { ...settings, plugins: [record] });
  process.env[EXAMPLE_PLUGIN_STATE_ENV] = path.join(path.dirname(userDataDir), 'example-plugin-state');
}

/**
 * `git status --porcelain` for `dir`. By default it runs so it never writes
 * the index; pass `optionalLocks: true` to let git refresh it as usual.
 */
export function porcelainStatus(dir: string, configDir: string, optionalLocks = false): string {
  const env = {
    ...fixtureGitEnv(path.join(configDir, 'gitconfig')),
    ...(optionalLocks ? {} : { GIT_OPTIONAL_LOCKS: '0' }),
  };
  return execFileSync('git', ['status', '--porcelain'], { cwd: dir, env, encoding: 'utf8' });
}
