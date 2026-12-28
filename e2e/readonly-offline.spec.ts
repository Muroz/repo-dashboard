// Launches the built app against scratch repos and checks that it leaves them
// untouched and makes no network requests (ADR-0001, ADR-0002), that the
// bundled Inter font loads from the app itself (ADR-0018), and that the icon
// buttons draw their icons without the network (ADR-0034). The app writes
// two spy logs for this test, named by `E2E_GIT_LOG` and `E2E_NET_LOG` (see
// `src/main/e2eLog.ts`).
//
// The last two cases cover plugins (ADR-0047 clause 16, ADR-0048 clause 4).
// They also read a third log, named by `E2E_SPAWN_LOG`, with one line per
// plugin or login shell process the app starts.
// A final case after them checks that default settings show no job UI except
// the Jobs entry and the view it opens (ADR-0056 clause 4, ADR-0057 clause 15,
// ADR-0064 clauses 1 and 2).

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { validateGitArgs } from '../src/main/git/allowlist';
import { blockNetwork } from './blockNetwork';
import { classifyListingTime, clickAndTimeScan } from './clickAndTimeScan';
import {
  FIXTURE_DIRS,
  FIXTURE_REPOS,
  buildFixtureTree,
  buildManyRepos,
  porcelainStatus,
  writeFixtureSettings,
} from './fixtures/buildFixtures';
import { writeFileSync } from 'node:fs';
import type { SpawnLogEntry } from '../src/main/e2eLog';
import { EXAMPLE_PLUGIN_DIR, writeExamplePluginSettings } from './fixtures/buildFixtures';

const APP_DIR = path.resolve(__dirname, '..');

interface Workspace {
  base: string;
  configDir: string;
  userDataDir: string;
  gitLog: string;
  netLog: string;
}

function makeWorkspace(): Workspace {
  // realpath, because macOS temp folders sit behind a /var symlink and the
  // app lists repos by realpath.
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-e2e-')));
  const configDir = path.join(base, 'config');
  const userDataDir = path.join(base, 'userData');
  const logs = path.join(base, 'logs');
  for (const dir of [configDir, userDataDir, logs]) mkdirSync(dir);
  return { base, configDir, userDataDir, gitLog: path.join(logs, 'git.jsonl'), netLog: path.join(logs, 'net.jsonl') };
}

/** Launches with default settings but for the root, or with the counts setting on and the network blocked. */
async function launch(ws: Workspace, root: string, showHostCounts = false): Promise<ElectronApplication> {
  const settings = { roots: [root], ...(showHostCounts ? { showHostCounts } : {}) };
  writeFixtureSettings(ws.userDataDir, settings);
  const blocked = showHostCounts ? blockNetwork(path.join(ws.base, 'home')) : { args: [], env: {} };
  return _electron.launch({
    args: [APP_DIR, `--user-data-dir=${ws.userDataDir}`, ...blocked.args],
    cwd: APP_DIR,
    env: { ...process.env, E2E_GIT_LOG: ws.gitLog, E2E_NET_LOG: ws.netLog, ...blocked.env },
  });
}

const isNetworkUrl = (url: string) => /^(?:https?|wss?):/i.test(url);

/**
 * Collects every URL the app's pages ask for, and apart from those the http,
 * https and WebSocket ones. Attach it right after launch, before
 * `firstWindow`, so it sees the page load.
 */
function watchNetworkUrls(app: ElectronApplication): { all: string[]; network: string[] } {
  const urls = { all: [] as string[], network: [] as string[] };
  const collect = (url: string) => {
    urls.all.push(url);
    if (isNetworkUrl(url)) urls.network.push(url);
  };
  app.context().on('request', (request) => collect(request.url()));
  const watchSockets = (page: Page) => page.on('websocket', (socket) => collect(socket.url()));
  app.windows().forEach(watchSockets);
  app.on('window', watchSockets);
  return urls;
}

function readJsonLines<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

/** Path, kind and mtime of every file and folder under `root`, including `.git`. */
function snapshotTree(root: string): Map<string, string> {
  const entries = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const stat = lstatSync(full);
      const kind = stat.isDirectory() ? 'dir' : stat.isSymbolicLink() ? 'link' : 'file';
      entries.set(path.relative(root, full), `${kind} ${stat.mtimeMs}`);
      if (stat.isDirectory()) walk(full);
    }
  };
  walk(root);
  return entries;
}

async function repoNames(page: Page): Promise<string[]> {
  return (await page.getByTestId('repo-name').allTextContents()).sort();
}

/** Waits until the list shows exactly `names`, every row has its details and no scan runs. */
async function waitForListing(page: Page, names: readonly string[], timeout = 30_000): Promise<void> {
  await expect.poll(() => repoNames(page), { timeout }).toEqual([...names].sort());
  await expect(page.getByRole('status', { name: 'Loading details' })).toHaveCount(0, { timeout });
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout });
}

function refresh(page: Page): Promise<number> {
  return page.evaluate(clickAndTimeScan, 30_000);
}

interface GitLogLine {
  argv: string[];
  GIT_OPTIONAL_LOCKS: string | null;
}

// ADR-0001 clause 3, as the caller passes them. `log` and `rev-parse` take
// further arguments that `validateGitArgs` checks.
const ALLOWED_SHAPES: readonly { args: readonly string[]; exact: boolean }[] = [
  { args: ['status', '--porcelain=v2', '--branch'], exact: true },
  { args: ['log', '-1'], exact: false },
  { args: ['remote', '-v'], exact: true },
  { args: ['worktree', 'list', '--porcelain'], exact: true },
  { args: ['rev-parse'], exact: false },
];

// The `-c` options only `runGit` adds (ADR-0006 clauses 4 to 6).
const FORCED_OPTION = [
  /^core\.fsmonitor=$/,
  /^log\.showSignature=false$/,
  /^protocol\.(?:[a-z]+\.)?allow=never$/,
  /^filter\.[^=]+\.(?:clean|smudge|process)=$/,
  /^filter\.[^=]+\.required=false$/,
];

/** Returns the problems with one logged invocation, and the caller's arguments. */
function checkGitCall(line: GitLogLine): { problems: string[]; callerArgs: string[] } {
  const problems: string[] = [];
  const { argv } = line;
  let i = 0;
  const options: string[] = [];
  while (argv[i] === '-c') {
    options.push(argv[i + 1] ?? '');
    i += 2;
  }
  for (const option of options) {
    if (!FORCED_OPTION.some((pattern) => pattern.test(option))) problems.push(`unexpected -c ${option}`);
  }
  for (const required of ['core.fsmonitor=', 'log.showSignature=false', 'protocol.allow=never']) {
    if (!options.includes(required)) problems.push(`missing -c ${required}`);
  }
  let callerArgs = argv.slice(i);
  if (callerArgs[0] === 'status') {
    // ADR-0006 clause 8: runGit adds this flag right after `status`.
    if (callerArgs[1] === '--ignore-submodules=dirty') callerArgs = ['status', ...callerArgs.slice(2)];
    else problems.push('status without --ignore-submodules=dirty');
  }
  const shaped = ALLOWED_SHAPES.some(
    ({ args, exact }) =>
      (exact ? callerArgs.length === args.length : callerArgs.length > args.length) &&
      args.every((arg, k) => callerArgs[k] === arg),
  );
  if (!shaped) problems.push('not an allowlisted command');
  const check = validateGitArgs(callerArgs);
  if (!check.ok) problems.push(check.reason);
  if (['fetch', 'pull', 'checkout', 'commit'].some((command) => argv.includes(command))) {
    problems.push('state-changing command');
  }
  if (line.GIT_OPTIONAL_LOCKS !== '0') problems.push(`GIT_OPTIONAL_LOCKS=${String(line.GIT_OPTIONAL_LOCKS)}`);
  return { problems, callerArgs };
}

function assertGitLog(file: string): Set<string> {
  const lines = readJsonLines<GitLogLine>(file);
  expect(lines.length, 'the git spy logged no calls').toBeGreaterThan(0);
  const commands = new Set<string>();
  const bad: string[] = [];
  for (const line of lines) {
    const { problems, callerArgs } = checkGitCall(line);
    if (problems.length > 0) bad.push(`${JSON.stringify(line)}: ${problems.join('; ')}`);
    if (callerArgs[0] !== undefined) commands.add(callerArgs[0]);
  }
  expect(bad).toEqual([]);
  return commands;
}

test.describe('read-only and offline', () => {
  let ws: Workspace;

  test.beforeEach(() => {
    ws = makeWorkspace();
  });

  test.afterEach(() => {
    rmSync(ws.base, { recursive: true, force: true });
  });

  test('a scan, a refresh and a note leave the repos untouched and the network unused', async () => {
    const root = path.join(ws.base, 'repos');
    buildFixtureTree(root, ws.configDir);

    const statusBefore = new Map(FIXTURE_DIRS.map((dir) => [dir, porcelainStatus(path.join(root, dir), ws.configDir)]));
    const treeBefore = snapshotTree(root);
    expect(treeBefore.has(path.join(FIXTURE_REPOS.dirty, '.git', 'index'))).toBe(true);
    // The fixture shows the states it claims, or the test proves less than it says.
    expect(statusBefore.get(FIXTURE_REPOS.dirty)).toMatch(/^M  staged\.txt$/m);
    expect(statusBefore.get(FIXTURE_REPOS.dirty)).toMatch(/^ M modified\.txt$/m);
    expect(statusBefore.get(FIXTURE_REPOS.dirty)).toMatch(/^\?\? untracked\.txt$/m);

    const app = await launch(ws, root);
    const requested = watchNetworkUrls(app);
    let closed = false;
    try {
      const page = await app.firstWindow();
      await waitForListing(page, Object.values(FIXTURE_REPOS));

      // ADR-0034 clause 9: the icons are inline SVG, so they draw with the
      // network blocked and fetch nothing.
      const firstCard = page.getByTestId('repo-card').first();
      const iconButtons = {
        Settings: page.getByRole('button', { name: 'Settings', exact: true }),
        Legend: page.getByRole('button', { name: 'Legend', exact: true }),
        'Reveal in Finder': firstCard.getByRole('button', { name: 'Reveal in Finder', exact: true }).first(),
        'Open Terminal': firstCard.getByRole('button', { name: 'Open Terminal', exact: true }).first(),
      };
      for (const [name, button] of Object.entries(iconButtons)) {
        const box = await button.locator('svg').boundingBox();
        expect(box, `${name} icon`).not.toBeNull();
        expect(box!.width, `${name} icon width`).toBeGreaterThan(0);
        expect(box!.height, `${name} icon height`).toBeGreaterThan(0);
      }
      // The listener saw the app's own loads, so an empty network list means something.
      expect(requested.all.length).toBeGreaterThan(0);
      expect(requested.network).toEqual([]);

      // ADR-0018 clause 5. `check` also returns true when no face named Inter
      // exists, so the test lists the faces too. It asks for each weight,
      // because a face loads only when some text uses it.
      const fonts = await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(['400', '500', '600'].map((weight) => document.fonts.load(`${weight} 16px Inter`)));
        return {
          check: document.fonts.check('16px Inter'),
          faces: [...document.fonts]
            .filter((face) => face.family.replace(/"/g, '') === 'Inter')
            .map((face) => `${face.weight} ${face.style} ${face.status}`),
        };
      });
      expect(fonts.check).toBe(true);
      expect(fonts.faces.sort()).toEqual(['400 normal loaded', '500 normal loaded', '600 normal loaded']);

      const cards = page.getByTestId('repo-card');
      const card = (name: string) =>
        cards.filter({ has: page.getByTestId('repo-name').getByText(name, { exact: true }) });
      await expect(card(FIXTURE_REPOS.detached).getByTestId('detached')).toBeVisible();
      await card(FIXTURE_REPOS.main).getByRole('button', { name: 'Current worktrees', exact: true }).click();
      await expect(card(FIXTURE_REPOS.main).getByTestId('worktree-branch')).toHaveText(['feature']);
      await expect(card(FIXTURE_REPOS.noCommit).getByText('No commits yet')).toBeVisible();
      await expect(card(FIXTURE_REPOS.noRemote).getByText('No remote')).toBeVisible();
      await expect(
        card(FIXTURE_REPOS.withRemote)
          .getByTestId('remote')
          .getByText('https://example.invalid/with-remote.git', { exact: true }),
      ).toBeVisible();

      await refresh(page);
      await waitForListing(page, Object.values(FIXTURE_REPOS));

      const noteText = 'e2e note: read-only check';
      await page.getByRole('button', { name: `Add note for ${FIXTURE_REPOS.noRemote}` }).click();
      await page.getByRole('textbox', { name: `Note for ${FIXTURE_REPOS.noRemote}` }).fill(noteText);
      await page.getByRole('button', { name: `Close note for ${FIXTURE_REPOS.noRemote}` }).click();
      await expect(card(FIXTURE_REPOS.noRemote).getByTestId('note-preview')).toHaveText(noteText);
      // The note lands in the userData folder this test chose, outside the repos.
      const notesFile = path.join(ws.userDataDir, 'notes.json');
      await expect.poll(() => existsSync(notesFile) && readFileSync(notesFile, 'utf8')).toContain(noteText);

      await app.close();
      closed = true;
    } finally {
      if (!closed) await app.close();
    }

    // Read mtimes before running git again, so the test's own status can't hide a change.
    expect(Object.fromEntries(snapshotTree(root))).toEqual(Object.fromEntries(treeBefore));
    for (const [dir, before] of statusBefore) {
      expect(porcelainStatus(path.join(root, dir), ws.configDir), `status of ${dir}`).toBe(before);
    }

    const commands = assertGitLog(ws.gitLog);
    expect([...commands].sort()).toEqual(['log', 'remote', 'rev-parse', 'status', 'worktree']);

    expect(readJsonLines(ws.netLog)).toEqual([]);
    expect(requested.network).toEqual([]);
  });

  test('the request log records a blocked request', async () => {
    // Shows the net log is wired into the real app, so the zero above means something.
    const root = path.join(ws.base, 'repos');
    mkdirSync(root);
    const app = await launch(ws, root);
    try {
      await app.firstWindow();
      const probe = 'https://example.invalid/e2e-probe';
      await app.evaluate(async ({ BrowserWindow }, url) => {
        const window = new BrowserWindow({ show: false });
        await window.loadURL(url).catch(() => undefined);
        window.destroy();
      }, probe);
      await expect.poll(() => readJsonLines(ws.netLog)).toEqual([{ url: probe }]);
    } finally {
      await app.close();
    }
  });

  test('a card shows its web page link without the network', async () => {
    // ADR-0042 clause 4: building the URL is string work. The app's network
    // lockdown blocks every request and logs it, so an empty log means none was
    // tried. The test never clicks the link, which would open a real browser.
    const root = path.join(ws.base, 'repos');
    buildFixtureTree(root, ws.configDir);
    const app = await launch(ws, root);
    const requested = watchNetworkUrls(app);
    try {
      const page = await app.firstWindow();
      await waitForListing(page, Object.values(FIXTURE_REPOS));
      const card = page
        .getByTestId('repo-card')
        .filter({ has: page.getByTestId('repo-name').getByText(FIXTURE_REPOS.webPage, { exact: true }) });
      await expect(card.getByTestId('web-page-link')).toHaveText('Open web page');
      await expect(card.getByTestId('web-page-link')).toBeVisible();

      expect(requested.all.length).toBeGreaterThan(0);
      expect(requested.network).toEqual([]);
      expect(readJsonLines(ws.netLog)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  /** The `host-counts-request` lines `src/main/hosts/hostCounts.ts` wrote to the request log. */
  const countsRequests = (): unknown[] =>
    readJsonLines<unknown>(ws.netLog).filter((line) => JSON.stringify(line).includes('host-counts-request'));

  test('with counts on and the network blocked, only the github.com card shows Counts unavailable', async () => {
    // ADR-0043 clause 6.
    const root = path.join(ws.base, 'repos');
    buildFixtureTree(root, ws.configDir);
    const app = await launch(ws, root, true);
    try {
      const page = await app.firstWindow();
      await waitForListing(page, Object.values(FIXTURE_REPOS));
      for (const name of Object.values(FIXTURE_REPOS)) {
        const card = page
          .getByTestId('repo-card')
          .filter({ has: page.getByTestId('repo-name').getByText(name, { exact: true }) });
        await expect(card.getByTestId('git-details'), name).toBeVisible();
        const expected = name === FIXTURE_REPOS.webPage ? 'Counts unavailable' : '';
        await expect(card.getByTestId('host-counts'), name).toHaveText(expected, { timeout: 30_000 });
      }
      // One line per count. This also shows the log works, so the empty one
      // in the next test means something.
      expect(countsRequests()).toEqual(['host-counts-request github.com', 'host-counts-request github.com']);

      // The block is real: github.com would also refuse a repo that doesn't exist.
      const failure = await app.evaluate(({ net }) =>
        net.fetch('https://api.github.com/').then(
          () => 'reached the network',
          (error: unknown) => String(error),
        ),
      );
      expect(failure).toContain('ERR_NAME_NOT_RESOLVED');
    } finally {
      await app.close();
    }
  });

  test('a scan with default settings requests no counts', async () => {
    // ADR-0043 clause 3.
    const root = path.join(ws.base, 'repos');
    buildFixtureTree(root, ws.configDir);
    const app = await launch(ws, root);
    try {
      const page = await app.firstWindow();
      await waitForListing(page, Object.values(FIXTURE_REPOS));
      // A scan ends without waiting for counts, so a second one gives a
      // request from the first time to reach the log.
      await refresh(page);
      await waitForListing(page, Object.values(FIXTURE_REPOS));
      await expect(page.getByTestId('host-counts')).toHaveCount(0);
    } finally {
      await app.close();
    }
    expect(countsRequests()).toEqual([]);
  });

  test('the git access help opens from Settings without the network', async () => {
    // ADR-0038 clause 6: the help is bundled, so opening it requests nothing.
    const root = path.join(ws.base, 'repos');
    mkdirSync(root);
    const app = await launch(ws, root);
    const requested = watchNetworkUrls(app);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const link = page.getByRole('button', { name: 'How to set up git access', exact: true });
      await expect(link).toBeVisible();

      const networkBefore = requested.network.length;
      const netLogBefore = readJsonLines(ws.netLog).length;
      await link.click();
      await expect(
        page.getByRole('dialog').getByRole('heading', { name: 'Set up git access before Fetch on refresh' }),
      ).toBeVisible();

      expect(requested.network.slice(networkBefore)).toEqual([]);
      expect(readJsonLines(ws.netLog).slice(netLogBefore)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  test('lists 100 repos within 3 seconds', async () => {
    const root = path.join(ws.base, 'many');
    const names = buildManyRepos(root, ws.configDir, 100);

    // The launch time also counts Electron start and page load, so it is only
    // logged. The bound applies to the refresh: its timer starts in the page
    // before the click, and main sends `scanFinished` only after every repo's
    // git calls end.
    const start = Date.now();
    const app = await launch(ws, root);
    try {
      const page = await app.firstWindow();
      await waitForListing(page, names);
      const launchToListedMs = Date.now() - start;

      const refreshMs = await refresh(page);
      await waitForListing(page, names);
      console.log(`100 repos: launch to listed ${launchToListedMs} ms, refresh ${Math.round(refreshMs)} ms`);

      // Missing the target is the ADR-0005 clause 2 trigger: report it, don't
      // optimize here. Only the higher limit fails the test (ADR-0050).
      const result = classifyListingTime(refreshMs);
      if (result.verdict === 'warn') console.warn(result.message);
      if (result.verdict === 'fail') throw new Error(result.message);
    } finally {
      await app.close();
    }

    assertGitLog(ws.gitLog);
  });

  const spawnLogOf = (workspace: Workspace): string => path.join(path.dirname(workspace.gitLog), 'spawn.jsonl');

  /**
   * Like `launch`, but it leaves `settings.json` to the caller, turns the spawn
   * log on and adds `blocked` to the arguments and environment.
   */
  function launchWithSpawnLog(
    workspace: Workspace,
    blocked: { args: string[]; env: object } = { args: [], env: {} },
  ): Promise<ElectronApplication> {
    return _electron.launch({
      args: [APP_DIR, `--user-data-dir=${workspace.userDataDir}`, ...blocked.args],
      cwd: APP_DIR,
      env: {
        ...process.env,
        E2E_GIT_LOG: workspace.gitLog,
        E2E_NET_LOG: workspace.netLog,
        E2E_SPAWN_LOG: spawnLogOf(workspace),
        ...blocked.env,
      },
    });
  }

  const spawnsOf = (kind: SpawnLogEntry['kind']): SpawnLogEntry[] =>
    readJsonLines<SpawnLogEntry>(spawnLogOf(ws)).filter((entry) => entry.kind === kind);

  test('with the example plugin enabled and the network blocked, the app makes no request', async () => {
    // ADR-0048 clause 4. The network lockdown logs every request it blocks,
    // from the main process and from the page, and the listener sees every
    // request the page makes.
    const root = path.join(ws.base, 'repos');
    buildFixtureTree(root, ws.configDir);
    // The file that the `when` rule of the example plugin's `repo.card` names.
    writeFileSync(path.join(root, FIXTURE_REPOS.noRemote, '.flows.yaml'), '');
    await writeExamplePluginSettings(ws.userDataDir, { roots: [root] });
    const app = await launchWithSpawnLog(ws, blockNetwork(path.join(ws.base, 'home')));
    const requested = watchNetworkUrls(app);
    try {
      const page = await app.firstWindow();
      await waitForListing(page, Object.values(FIXTURE_REPOS));
      const slot = page
        .getByTestId('repo-card')
        .filter({ has: page.getByTestId('repo-name').getByText(FIXTURE_REPOS.noRemote, { exact: true }) })
        .getByTestId('plugin-card-slot');
      // The badge and the first action of the example plugin's `card` view.
      await expect(slot.getByText('Example', { exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(slot.getByRole('button', { name: 'Open detail', exact: true })).toBeVisible();

      expect(requested.all.length).toBeGreaterThan(0);
      expect(requested.network).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readJsonLines(ws.netLog)).toEqual([]);
    expect(requested.network).toEqual([]);

    // The plugin and the login shell ran, so the case proves something, and the
    // spawn log works, so the empty one in the next case means something.
    const command = realpathSync(path.join(EXAMPLE_PLUGIN_DIR, 'plugin.mjs'));
    expect(spawnsOf('plugin').length).toBeGreaterThan(0);
    expect(new Set(spawnsOf('plugin').map((entry) => entry.path))).toEqual(new Set([command]));
    expect(spawnsOf('shellEnv')).toHaveLength(1);
  });

  test('with default settings, no plugin or login shell process starts and no plugin slot or nav entry except Jobs shows', async () => {
    // ADR-0047 clause 16 and ADR-0064 clause 1. The file the example plugin's
    // `when` rule names sits in a repo, so only the missing plugin keeps the
    // slot away.
    const root = path.join(ws.base, 'repos');
    buildFixtureTree(root, ws.configDir);
    writeFileSync(path.join(root, FIXTURE_REPOS.noRemote, '.flows.yaml'), '');
    writeFixtureSettings(ws.userDataDir, { roots: [root] });
    const app = await launchWithSpawnLog(ws);
    try {
      const page = await app.firstWindow();
      await waitForListing(page, Object.values(FIXTURE_REPOS));
      await refresh(page);
      await waitForListing(page, Object.values(FIXTURE_REPOS));
      await expect(page.getByTestId('repo-card')).toHaveCount(Object.values(FIXTURE_REPOS).length);
      await expect(page.getByTestId('plugin-card-slot')).toHaveCount(0);
      await expect(page.getByTestId('plugin-card-slot-skeleton')).toHaveCount(0);
      await expect(page.getByRole('navigation', { name: 'Plugin pages' })).toHaveCount(0);
      await expectOnlyJobsNavEntry(page);
    } finally {
      await app.close();
    }
    // Read after the app quits, so a process started at any point counts.
    expect(spawnsOf('plugin')).toEqual([]);
    expect(spawnsOf('shellEnv')).toEqual([]);
  });

  /**
   * The header's Views nav holds one Jobs entry beside the app's own views, and
   * no plugin nav entry shows (ADR-0064 clause 1).
   */
  async function expectOnlyJobsNavEntry(page: Page): Promise<void> {
    const views = page.getByRole('navigation', { name: 'Views' });
    await expect(views.getByRole('button', { name: 'Jobs', exact: true })).toHaveCount(1);
    // Repos, Orphaned notes, Jobs and the Settings gear.
    await expect(views.getByRole('button')).toHaveCount(4);
    await expect(page.locator('header').getByText('Jobs', { exact: true })).toHaveCount(1);
    await expect(page.getByRole('navigation', { name: 'Plugin pages' })).toHaveCount(0);
  }

  test('default settings: no jobs.json, no job UI except the Jobs entry and view, no plugin or login shell spawn', async () => {
    // ADR-0056 clause 4, ADR-0057 clause 15 and ADR-0064 clauses 1 and 2: with
    // no version 1 plugin enabled, the app writes no job records, shows no job
    // UI except the Jobs entry and its view, and makes no job call, even after
    // the user opens the Jobs view. Job calls go through the plugin runner, so
    // the spawn log's `plugin` lines would show them. With no job waiting, the
    // Jobs entry shows no waiting count and the Repos view no waiting line
    // (ADR-0064 clause 4).
    const root = path.join(ws.base, 'repos');
    buildFixtureTree(root, ws.configDir);
    writeFixtureSettings(ws.userDataDir, { roots: [root] });
    const before = snapshotTree(root);
    const app = await launchWithSpawnLog(ws);
    const requested = watchNetworkUrls(app);
    try {
      const page = await app.firstWindow();
      await waitForListing(page, Object.values(FIXTURE_REPOS));
      await refresh(page);
      await waitForListing(page, Object.values(FIXTURE_REPOS));
      await expect(page.getByTestId('repo-card')).toHaveCount(Object.values(FIXTURE_REPOS).length);
      await expectOnlyJobsNavEntry(page);
      await expect(page.getByTestId('jobs-waiting-count')).toHaveCount(0);
      await expect(page.getByTestId('jobs-waiting-line')).toHaveCount(0);
      await expect(page.getByText(/waiting for your answer/)).toHaveCount(0);
      // Each card's Jobs control shows, with no records to count (ADR-0062
      // clause 5), and no other job control does.
      const cards = page.getByTestId('repo-card');
      await expect(cards.getByRole('button', { name: /Jobs/ })).toHaveCount(Object.values(FIXTURE_REPOS).length);
      await expect(cards.getByRole('button', { name: 'Jobs (0)', exact: true })).toHaveCount(Object.values(FIXTURE_REPOS).length);
      await expect(cards.getByRole('link', { name: /Jobs/ })).toHaveCount(0);
      await expect(page.getByTestId('waiting-job')).toHaveCount(0);

      const jobs = page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Jobs', exact: true });
      await jobs.click();
      await expect(jobs).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('heading', { level: 3 })).toHaveText(['Waiting for you', 'Running', 'Finished']);
      await expect(page.getByTestId('job-row')).toHaveCount(0);
      await expect(page.getByTestId('jobs-waiting-count')).toHaveCount(0);
      expect(requested.all.length).toBeGreaterThan(0);
      expect(requested.network).toEqual([]);
    } finally {
      await app.close();
    }
    // Read after the app quits, so a file or process from any point counts.
    expect(existsSync(path.join(ws.userDataDir, 'jobs.json'))).toBe(false);
    expect(snapshotTree(root)).toEqual(before);
    expect(spawnsOf('plugin')).toEqual([]);
    expect(spawnsOf('shellEnv')).toEqual([]);
  });
});
