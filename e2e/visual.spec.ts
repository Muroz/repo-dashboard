// Opens eight main views in the Light and the Dark theme and checks each one
// (ADR-0073). On every platform it runs the text contrast check of
// `e2e/fixtures/contrast.ts`. On macOS it also compares a screenshot with the
// committed baseline in `visual.spec.ts-snapshots/`. Update the baselines only
// with `pnpm run test:e2e:update-visual`.
//
// The app launches with networking blocked and only the example plugin
// enabled. The test reaches every view, and picks each theme, by clicks that
// start on the Repos list. It waits only on page conditions, never on a fixed
// time, and the sample job advances only by the example plugin's own clock at
// time scale 1 (ADR-0061 clause 11).

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { E2E_HIDDEN_WINDOW } from '../src/main/e2eLog';
import { blockNetwork } from './blockNetwork';
import { EXAMPLE_PLUGIN_DIR, buildTypedRepos, writeExamplePluginSettings } from './fixtures/buildFixtures';
import { expectTextContrast } from './fixtures/contrast';

const APP_DIR = path.resolve(__dirname, '..');

/** The window's content size for every view, so each screenshot has the same size. */
const VISUAL_WINDOW_SIZE: { width: number; height: number } = { width: 1200, height: 800 };

/** The share of pixels a screenshot may differ from its baseline by. */
const MAX_DIFF_PIXEL_RATIO = 0.01;

/** How long one step may wait for the page, such as the sample job reaching its decision. */
const STEP_TIMEOUT = 60_000;

/** The repo whose card shows the example plugin's jobs card, from its `example-jobs.marker` file. */
const JOBS_REPO = 'jobs-repo';
/** A repo whose card shows the example plugin's `Example` card, from its `.flows.yaml` file. */
const EXAMPLE_REPO = 'example-repo';

// Names from `protocol/examples/example-plugin/plugin.mjs`.
const PAGE_TAB = 'Example detail';
const SAMPLE_ACTION = 'Run sample job';
const DECISION_TITLE = 'Finish the sample job';
const SAMPLE_LABEL = 'demo';
const OVERVIEW = 'Example overview';
const TASK_ROW = 'Write the release notes';
// The task page's title, from the heading of the t-2 walkthrough.
const TASK_TITLE = 'Task t-2';

const THEMES = ['Light', 'Dark'] as const;
type Theme = (typeof THEMES)[number];

/**
 * The `data-testid` values the components in `src/renderer/components/skeletons/`
 * give their loading placeholders, read from their source so a new skeleton
 * counts without a change here.
 */
const SKELETON_TEST_IDS: readonly string[] = (() => {
  const dir = path.resolve(APP_DIR, 'src/renderer/components/skeletons');
  const ids = new Set<string>();
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.tsx') || name.includes('.test.')) continue;
    for (const match of readFileSync(path.join(dir, name), 'utf8').matchAll(/(?:testId|data-testid)="([^"]+)"/g)) {
      ids.add(match[1]!);
    }
  }
  return [...ids].sort();
})();

/**
 * Resolves once the view has settled: the fonts have loaded, every Mermaid
 * block holds its drawn `svg`, no skeleton shows and no finite animation or
 * transition still runs, so the contrast check reads final colours.
 */
async function waitForViewReady(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  // MermaidBlock draws a `div` with `aria-busy="true"` until its diagram is
  // drawn, and no other `div` in the app sets `aria-busy`.
  await page.waitForFunction(() => [...document.querySelectorAll('div[aria-busy="true"]')].every((block) => block.querySelector('svg') !== null), undefined, {
    timeout: STEP_TIMEOUT,
  });
  for (const id of SKELETON_TEST_IDS) await expect(page.getByTestId(id)).toHaveCount(0, { timeout: STEP_TIMEOUT });
  await page.waitForFunction(
    () => document.getAnimations().every((animation) => animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity),
    undefined,
    { timeout: STEP_TIMEOUT },
  );
}

/**
 * Text that changes from run to run: clock times, cache ages and the temp
 * folder paths. The screenshot paints over it, and the contrast check still
 * reads it.
 */
function changingText(page: Page, paths: readonly string[]): Locator[] {
  return [
    page.locator('time'),
    page.locator('[data-time]'),
    page.getByTestId('plugin-card-age'),
    page.getByTestId('plugin-page-age'),
    // The job page's `on <repo>, started <time>` line.
    page.getByRole('region', { name: SAMPLE_ACTION, exact: true }).getByTestId('page-header-context'),
    ...paths.map((text) => page.getByText(text, { exact: true })),
  ];
}

async function checkView(page: Page, view: string, theme: Theme, paths: readonly string[]): Promise<void> {
  await waitForViewReady(page);
  await expectTextContrast(page);
  if (process.platform === 'darwin') {
    const name = `${view}-${theme.toLowerCase()}.png`;
    // Playwright writes a missing baseline on any run. A run with a shown
    // window, such as `test:e2e:headed`, fails here instead of recording one.
    if (process.env[E2E_HIDDEN_WINDOW] !== '1') {
      const baseline = test.info().snapshotPath(name, { kind: 'screenshot' });
      expect(existsSync(baseline), `${baseline} is missing; record it with pnpm run test:e2e:update-visual`).toBe(true);
    }
    await expect(page).toHaveScreenshot(name, {
      maxDiffPixelRatio: MAX_DIFF_PIXEL_RATIO,
      animations: 'disabled',
      caret: 'hide',
      mask: changingText(page, paths),
    });
  }
}

const viewsNav = (page: Page) => page.getByRole('navigation', { name: 'Views' });
const navButton = (page: Page, name: string) => viewsNav(page).getByRole('button', { name, exact: true });
const card = (page: Page, name: string) =>
  page.getByTestId('repo-card').filter({ has: page.getByTestId('repo-name').getByText(name, { exact: true }) });

/** Waits until the scan has ended and both plugin card slots show the example plugin's cards. */
async function waitForRepos(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout: STEP_TIMEOUT });
  await expect(card(page, JOBS_REPO).getByTestId('plugin-card-slot').getByText('Example jobs', { exact: true })).toBeVisible({
    timeout: STEP_TIMEOUT,
  });
  await expect(card(page, EXAMPLE_REPO).getByTestId('plugin-card-slot').getByText('Example', { exact: true })).toBeVisible({
    timeout: STEP_TIMEOUT,
  });
}

/** Picks `theme` with a click on its card in the Settings theme picker (ADR-0035 clause 4). */
async function pickTheme(page: Page, theme: Theme): Promise<void> {
  const radio = page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: theme, exact: true });
  // `click`, not `check`: the card shows the stored setting, so it turns
  // checked only once main has saved the choice.
  await radio.click();
  await expect(radio).toBeChecked();
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'Dark');
}

test.describe('visual check of the main views', () => {
  let base: string;

  test.beforeEach(() => {
    // realpath, because macOS temp folders sit behind a /var symlink.
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-visual-')));
  });

  test.afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  test('keeps the screenshot tolerance at most 1%', () => {
    expect(MAX_DIFF_PIXEL_RATIO).toBeLessThanOrEqual(0.01);
  });

  test('every main view passes the contrast check and matches its baseline in Light and Dark', async () => {
    test.setTimeout(360_000);
    const home = path.join(base, 'home');
    const blocked = blockNetwork(home);
    // The repos sit under HOME, so each card shows a `~/repos/...` path that
    // stays the same from run to run.
    const root = path.join(home, 'repos');
    const configDir = path.join(base, 'config');
    const userDataDir = path.join(base, 'userData');
    const netLog = path.join(base, 'net.jsonl');
    mkdirSync(configDir);
    mkdirSync(userDataDir);
    buildTypedRepos(root, configDir, { [JOBS_REPO]: ['example-jobs.marker'], [EXAMPLE_REPO]: ['.flows.yaml', 'package.json'] });
    await writeExamplePluginSettings(userDataDir, { roots: [root] });
    const jobsRepoDir = path.join(root, JOBS_REPO);

    const app: ElectronApplication = await _electron.launch({
      args: [APP_DIR, `--user-data-dir=${userDataDir}`, ...blocked.args],
      cwd: APP_DIR,
      env: { ...process.env, E2E_NET_LOG: netLog, EXAMPLE_PLUGIN_TIME_SCALE: '1', ...blocked.env },
      // Playwright emulates a light scheme by default, which would hide the
      // theme the Settings picker sets through `nativeTheme.themeSource`.
      colorScheme: null,
    });
    const networkUrls: string[] = [];
    const collect = (url: string): void => {
      if (/^(?:https?|wss?):/i.test(url)) networkUrls.push(url);
    };
    app.context().on('request', (request) => collect(request.url()));
    app.on('window', (window) => window.on('websocket', (socket) => collect(socket.url())));
    try {
      const page = await app.firstWindow();
      page.on('websocket', (socket) => collect(socket.url()));

      await page.setViewportSize(VISUAL_WINDOW_SIZE);
      expect(await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))).toEqual(VISUAL_WINDOW_SIZE);

      await waitForRepos(page);
      const paths = [root, jobsRepoDir];

      for (const [index, theme] of THEMES.entries()) {
        // Each theme starts on the Repos list.
        await navButton(page, 'Repos').click();
        await waitForRepos(page);
        await page.getByRole('button', { name: 'Settings', exact: true }).click();
        // Only the example plugin is stored, so the list shows one row.
        await expect(page.getByRole('list', { name: 'Plugins', exact: true }).locator(':scope > li')).toHaveCount(1, { timeout: STEP_TIMEOUT });
        await pickTheme(page, theme);

        await navButton(page, 'Repos').click();
        await waitForRepos(page);
        await checkView(page, 'repos', theme, paths);

        // The repo page, on its Jobs tab, which lists the jobs of the themes before this one.
        await card(page, JOBS_REPO).getByRole('button', { name: JOBS_REPO, exact: true }).click();
        const repoPage = page.getByRole('region', { name: `Repo ${JOBS_REPO}`, exact: true });
        const tabs = repoPage.getByRole('tablist', { name: 'Repo pages' });
        await tabs.getByRole('tab', { name: 'Jobs', exact: true }).click();
        await expect(repoPage.getByTestId('job-row')).toHaveCount(index, { timeout: STEP_TIMEOUT });
        await checkView(page, 'repo-page', theme, paths);

        // The example plugin's repo page tab.
        await tabs.getByRole('tab', { name: PAGE_TAB, exact: true }).click();
        const pluginPage = repoPage.getByRole('region', { name: PAGE_TAB, exact: true });
        const actions = pluginPage.getByRole('group', { name: 'Page actions', exact: true }).getByRole('button');
        await expect(actions).toHaveText(['Run sample', 'Run a named check', 'Overview'], { timeout: STEP_TIMEOUT });
        await checkView(page, 'plugin-page', theme, paths);

        // The job page of a sample job started from the plugin page, answered
        // at its decision and shown once it is done.
        await actions.filter({ hasText: /^Run sample$/ }).click();
        const dialog = page.getByRole('dialog', { name: SAMPLE_ACTION });
        const label = dialog.getByRole('group', { name: 'Action input' }).getByLabel('Label', { exact: true });
        await label.fill(SAMPLE_LABEL);
        // The text field hands its value to the form on blur.
        await label.blur();
        await dialog.getByRole('button', { name: 'Run', exact: true }).click();
        await expect(dialog).toHaveCount(0, { timeout: STEP_TIMEOUT });
        const job = page.getByRole('region', { name: SAMPLE_ACTION, exact: true });
        await job
          .getByRole('region', { name: DECISION_TITLE, exact: true })
          .getByRole('button', { name: 'Merge', exact: true })
          .click({ timeout: STEP_TIMEOUT });
        await expect(job.getByRole('region', { name: 'Result', exact: true }).locator(':scope > p')).toHaveText(
          ['Done', `Merged "${SAMPLE_LABEL}".`],
          { timeout: STEP_TIMEOUT },
        );
        await checkView(page, 'job-page', theme, paths);

        await navButton(page, 'Jobs').click();
        await expect(page.getByRole('region', { name: 'Jobs', exact: true }).getByTestId('job-row')).toHaveCount(index + 1, {
          timeout: STEP_TIMEOUT,
        });
        await checkView(page, 'jobs', theme, paths);

        await page.getByRole('button', { name: 'Settings', exact: true }).click();
        await expect(page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: theme, exact: true })).toBeChecked();
        await expect(page.getByRole('list', { name: 'Plugins', exact: true }).locator(':scope > li')).toHaveCount(1, { timeout: STEP_TIMEOUT });
        await checkView(page, 'settings', theme, paths);

        // The example plugin's nav page, with its diff, document, stats and Tasks list.
        await page.getByRole('navigation', { name: 'Plugin pages' }).getByRole('button', { name: OVERVIEW, exact: true }).click();
        const overview = page.getByRole('region', { name: OVERVIEW, exact: true });
        await expect(overview.getByRole('button', { name: new RegExp(`^${TASK_ROW}`) })).toBeVisible({ timeout: STEP_TIMEOUT });
        await checkView(page, 'overview', theme, paths);

        // The task page that the row opens with input, which ends with a sequence diagram.
        await overview.getByRole('button', { name: new RegExp(`^${TASK_ROW}`) }).click();
        const taskPage = page.getByRole('region', { name: TASK_TITLE, exact: true });
        await expect(taskPage.locator('svg')).not.toHaveCount(0, { timeout: STEP_TIMEOUT });
        await checkView(page, 'task-page', theme, paths);
      }

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(existsSync(netLog) ? readFileSync(netLog, 'utf8') : '').toBe('');
    // The only plugin the test enabled is the protocol's example.
    const settings = JSON.parse(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')) as { plugins: { path: string }[] };
    expect(settings.plugins.map((plugin) => plugin.path)).toEqual([EXAMPLE_PLUGIN_DIR]);
  });
});
