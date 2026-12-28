// Records the boxes of every list entry and the Refresh control from the first
// entry render through a scan, then through a Refresh. Fails if any of those
// boxes changes by more than 0.5px (ADR-0019 clause 8), first with no groups,
// then with group section headers. The first case, with default settings, also
// checks that the header shows the Jobs entry and keeps its height. Two cases
// check each card's height, one with one group and one with the example plugin
// enabled (ADR-0049 clause 9). Two more record a card whose fetch fails
// (ADR-0039 clause 5) and one whose issue and pull request counts fail
// (ADR-0043 clause 8). The last two cover the type filter: its toggles stay put
// through a Refresh (ADR-0041 clause 6), and their first appearance at a scan
// end doesn't move the list.
// The three plugin job cases run the example plugin's sample job: its progress
// log box keeps its height as lines arrive (ADR-0058 clause 9), the card slot
// keeps its height when the waiting badge takes it (ADR-0058 clause 12), and
// the card keeps its height as the slot goes from the plugin badge to the
// running job to the waiting job (ADR-0062 clause 6).
// `layoutShift.ts` holds the recorders and the rules.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type Page } from '@playwright/test';
import { blockNetwork } from './blockNetwork';
import { clickAndTimeScan } from './clickAndTimeScan';
import {
  FIXTURE_REPOS,
  LAYOUT_LONG_BRANCH,
  LAYOUT_REPOS,
  LAYOUT_WORKTREE_REPOS,
  UNFETCHABLE_REPO,
  buildGithubRepo,
  buildLayoutFixture,
  buildTypedRepos,
  buildUnfetchableRepo,
  writeExamplePluginSettings,
} from './fixtures/buildFixtures';
import {
  JOB_STEP_TIMEOUT,
  WAITING_TEXT,
  buildPluginJobsFixture,
  jobsCard,
  jobsControl,
  jobsSlot,
  launchPluginJobsApp,
  startSampleJob,
  waitForJobsCard,
} from './fixtures/pluginJobsFixture';
import {
  findHeaderChanges,
  findLayoutShifts,
  findToggleChanges,
  recordLayout,
  recordTypeToggles,
  type LayoutSample,
  type ToggleSample,
} from './layoutShift';

const APP_DIR = path.resolve(__dirname, '..');

type Recorder = Window & { __layoutSamples?: LayoutSample[]; __layoutPhase?: 'scan' | 'refresh' };
type ToggleRecorder = Window & { __toggleSamples?: ToggleSample[] };
interface HeightSample {
  height: number;
  children: number;
}
type HeightRecorder = Window & { __heightSamples?: HeightSample[] };

/** The types of the toggles the type filter shows, left to right. */
async function toggleTypes(page: Page): Promise<string[]> {
  const ids = await page.locator('[data-testid^="type-toggle-"]').evaluateAll((toggles) =>
    toggles.map((toggle) => toggle.getAttribute('data-testid') ?? ''),
  );
  return ids.map((id) => id.slice('type-toggle-'.length));
}

async function repoNames(page: Page): Promise<string[]> {
  return (await page.getByTestId('repo-name').allTextContents()).sort();
}

/** Waits until the list shows every fixture repo with its details and no scan runs. */
async function waitForListing(page: Page): Promise<void> {
  const timeout = 30_000;
  await expect.poll(() => repoNames(page), { timeout }).toEqual([...LAYOUT_REPOS]);
  await expect(page.getByRole('status', { name: 'Loading details' })).toHaveCount(0, { timeout });
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout });
}

test.describe('layout shift', () => {
  let base: string;

  test.beforeEach(() => {
    // realpath, because macOS temp folders sit behind a /var symlink.
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-layout-')));
  });

  test.afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  /**
   * Scans the layout fixture, reloads with the recorder, then clicks Refresh.
   * `groups` builds extra `settings.json` fields from the fixture root. With
   * `examplePlugin`, the settings also hold the example plugin, approved and
   * enabled, and each repo has the `.flows.yaml` its `repo.card` `when` rule names.
   * Returns every sample after checking the recorder saw a scan and a Refresh.
   */
  async function recordScanAndRefresh(
    groups: (root: string) => object = () => ({}),
    { examplePlugin = false } = {},
  ): Promise<LayoutSample[]> {
    const root = path.join(base, 'repos');
    const configDir = path.join(base, 'config');
    const userDataDir = path.join(base, 'userData');
    mkdirSync(configDir);
    mkdirSync(userDataDir);
    buildLayoutFixture(root, path.join(base, 'worktrees'), configDir);
    if (examplePlugin) {
      for (const name of LAYOUT_REPOS) writeFileSync(path.join(root, name, '.flows.yaml'), '');
      await writeExamplePluginSettings(userDataDir, { roots: [root], ...groups(root) });
    } else {
      writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ roots: [root], ...groups(root) }));
    }

    const app = await _electron.launch({
      args: [APP_DIR, `--user-data-dir=${userDataDir}`],
      cwd: APP_DIR,
    });
    try {
      const page = await app.firstWindow();
      // The launch scan may render before a script can attach. Let it finish,
      // then reload with the recorder in place: the reloaded page starts a new
      // scan with an empty list, so the recorder sees the first entry render.
      await waitForListing(page);
      // The TypeScript transform wraps named inner functions in `__name(...)`,
      // which the page doesn't define, so the script brings its own.
      await app.context().addInitScript({ content: `var __name = (fn) => fn; (${recordLayout.toString()})();` });
      await page.reload();
      await waitForListing(page);
      expect(await page.evaluate(() => Array.isArray((window as Recorder).__layoutSamples)), 'the recorder runs').toBe(true);

      const cards = page.getByTestId('repo-card');
      for (const name of LAYOUT_WORKTREE_REPOS) {
        const card = cards.filter({ has: page.getByTestId('repo-name').getByText(name, { exact: true }) });
        await expect(card.getByRole('button', { name: 'Current worktrees', exact: true })).toBeVisible();
        await expect(card.getByTestId('worktrees-count')).toHaveText('(1)');
      }
      await expect(page.getByTestId('branch').filter({ hasText: 'feature/' })).toHaveAttribute('title', LAYOUT_LONG_BRANCH);

      await page.evaluate(() => {
        (window as Recorder).__layoutPhase = 'refresh';
      });
      await page.evaluate(clickAndTimeScan, 30_000);
      await waitForListing(page);

      const samples = await page.evaluate(() => (window as Recorder).__layoutSamples ?? []);
      const scan = samples.filter((sample) => sample.phase === 'scan');
      const refresh = samples.filter((sample) => sample.phase === 'refresh');

      // The recorder saw what the test claims to check.
      expect(scan.length, 'samples during the scan').toBeGreaterThan(0);
      expect(scan.some((sample) => sample.loading > 0), 'a skeleton during the scan').toBe(true);
      expect(refresh.some((sample) => sample.busy), 'a busy Refresh').toBe(true);
      expect(refresh.at(-1)!.busy).toBe(false);
      // ADR-0019 clause 5: a card with details shows no skeleton again.
      expect(refresh.filter((sample) => sample.loading > 0)).toEqual([]);
      return samples;
    } finally {
      await app.close();
    }
  }

  const names = (sample: LayoutSample | undefined): string[] => sample?.entries.map((entry) => entry.name) ?? [];

  // With default settings, so no plugin is enabled. The header holds the Jobs
  // entry from the first sample and keeps its height (ADR-0064 clause 1).
  test('no list entry, the Refresh control or the header height moves during a scan and a Refresh', async () => {
    const samples = await recordScanAndRefresh();
    expect(names(samples.filter((sample) => sample.phase === 'scan').at(-1))).toEqual([...LAYOUT_REPOS]);
    expect(findLayoutShifts(samples)).toEqual([]);
    expect(findHeaderChanges(samples)).toEqual([]);
  });

  // The section headers are there from the first entry render, and the group
  // reload at each scan end moves nothing (ADR-0022 clause 2).
  test('no list entry, section header or the Refresh control moves with groups', async () => {
    const samples = await recordScanAndRefresh((root) => ({
      groups: [
        { id: 'g-web', name: 'Web' },
        { id: 'g-empty', name: 'Empty' },
      ],
      groupMembers: ['bravo', 'echo'].map((name) => ({ realpath: path.join(root, name), originUrl: null, groupId: 'g-web' })),
    }));
    const sections = ['section g-web', 'section g-empty', 'section ungrouped'];
    const expected = ['bravo', 'echo', 'alpha', 'charlie', 'delta', 'foxtrot', ...sections];
    expect(names(samples[0]), 'sections on the first entry render').toEqual(expected);
    expect(names(samples.at(-1))).toEqual(expected);
    expect(findLayoutShifts(samples)).toEqual([]);
  });

  // With a group defined, each card's Group select has options to show. Its box
  // is fixed, so they must not change the card's height.
  test('no card changes height from first paint to scan end with one group', async () => {
    const samples = await recordScanAndRefresh((root) => ({
      groups: [{ id: 'g-web', name: 'Web sites and everything else that runs in a browser' }],
      groupMembers: [{ realpath: path.join(root, 'bravo'), originUrl: null, groupId: 'g-web' }],
    }));
    const scan = samples.filter((sample) => sample.phase === 'scan');
    const heights = new Map<string, number[]>();
    for (const { name, box } of scan.flatMap((sample) => sample.entries)) {
      if (!name.startsWith('section ')) heights.set(name, [...(heights.get(name) ?? []), box.height]);
    }
    expect([...heights.keys()].sort()).toEqual([...LAYOUT_REPOS]);
    const changed = [...heights].filter(([, seen]) => seen.some((height) => Math.abs(height - seen[0]!) > 0.5));
    expect(changed).toEqual([]);
  });

  // ADR-0049 clause 9: the example plugin declares a `repo.card` whose `when`
  // rule matches every repo here, and no card's height changes during the scan.
  test('no card changes height during a scan with the example plugin enabled', async () => {
    const samples = await recordScanAndRefresh(undefined, { examplePlugin: true });
    const scan = samples.filter((sample) => sample.phase === 'scan');
    const heights = new Map<string, number[]>();
    for (const { name, box } of scan.flatMap((sample) => sample.entries)) {
      heights.set(name, [...(heights.get(name) ?? []), box.height]);
    }
    expect([...heights.keys()].sort()).toEqual([...LAYOUT_REPOS]);
    const changed = [...heights].filter(([, seen]) => seen.some((height) => Math.abs(height - seen[0]!) > 0.5));
    expect(changed).toEqual([]);
    expect(findLayoutShifts(samples)).toEqual([]);
  });

  // ADR-0039 clause 5: the error and its help link fit the space the card reserves.
  test('a fetch error with its help link changes no height', async () => {
    const root = path.join(base, 'repos');
    const configDir = path.join(base, 'config');
    const userDataDir = path.join(base, 'userData');
    mkdirSync(configDir);
    mkdirSync(userDataDir);
    buildUnfetchableRepo(root, configDir);
    writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ roots: [root], fetchOnRefresh: true }));

    const app = await _electron.launch({
      args: [APP_DIR, `--user-data-dir=${userDataDir}`],
      cwd: APP_DIR,
    });
    try {
      const page = await app.firstWindow();
      const scanEnd = async (): Promise<void> => {
        await expect(page.getByTestId('fetch-error-box').getByTestId('fetch-help-link')).toBeVisible({ timeout: 30_000 });
        await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout: 30_000 });
      };
      // As in `recordScanAndRefresh`: reload, so the recorder sees the first paint.
      await scanEnd();
      await app.context().addInitScript({ content: `var __name = (fn) => fn; (${recordLayout.toString()})();` });
      await page.reload();
      await scanEnd();

      const samples = await page.evaluate(() => (window as Recorder).__layoutSamples ?? []);
      const heights = (name: string): number[] =>
        samples.flatMap((sample) => sample.entries.filter((entry) => entry.name === name).map((entry) => entry.box.height));
      const card = heights(UNFETCHABLE_REPO);
      const error = heights(`fetch error ${UNFETCHABLE_REPO}`);

      expect(samples[0]!.loading, 'the skeleton on the first paint').toBe(1);
      expect(samples.at(-1)!.busy, 'the scan ended').toBe(false);
      expect(card).toHaveLength(samples.length);
      expect(error.length, 'samples with the error').toBeGreaterThan(0);
      expect(error.length, 'samples before the error').toBeLessThan(samples.length);
      for (const recorded of [card, error]) {
        expect(Math.max(...recorded) - Math.min(...recorded)).toBeLessThanOrEqual(0.5);
      }
    } finally {
      await app.close();
    }
  });

  // ADR-0043 clause 8: the count slot is there from the first paint.
  test("a card keeps its height when 'Counts unavailable' appears", async () => {
    const root = path.join(base, 'repos');
    const configDir = path.join(base, 'config');
    const userDataDir = path.join(base, 'userData');
    mkdirSync(configDir);
    mkdirSync(userDataDir);
    buildGithubRepo(root, configDir);
    writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ roots: [root], showHostCounts: true }));

    const blocked = blockNetwork(path.join(base, 'home'));
    const app = await _electron.launch({
      args: [APP_DIR, `--user-data-dir=${userDataDir}`, ...blocked.args],
      cwd: APP_DIR,
      env: { ...process.env, ...blocked.env },
    });
    try {
      const page = await app.firstWindow();
      const countsShown = async (): Promise<void> => {
        await expect(page.getByTestId('host-counts')).toHaveText('Counts unavailable', { timeout: 30_000 });
        await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout: 30_000 });
      };
      // As in `recordScanAndRefresh`: reload, so the recorder sees the first paint.
      await countsShown();
      await app.context().addInitScript({ content: `var __name = (fn) => fn; (${recordLayout.toString()})();` });
      await page.reload();
      await countsShown();

      const samples = await page.evaluate(() => (window as Recorder).__layoutSamples ?? []);
      const heights = (name: string): number[] =>
        samples.flatMap((sample) => sample.entries.filter((entry) => entry.name === name).map((entry) => entry.box.height));
      const card = heights(FIXTURE_REPOS.webPage);
      const counts = heights(`host counts ${FIXTURE_REPOS.webPage}`);

      expect(samples[0]!.loading, 'the skeleton on the first paint').toBe(1);
      expect(samples.at(-1)!.busy, 'the scan ended').toBe(false);
      expect(card).toHaveLength(samples.length);
      expect(counts.length, 'samples with the label').toBeGreaterThan(0);
      expect(counts.length, 'samples before the label').toBeLessThan(samples.length);
      expect(Math.max(...card) - Math.min(...card)).toBeLessThanOrEqual(0.5);
    } finally {
      await app.close();
    }
  });

  // ADR-0041 clause 6: the type filter lists the types of the last finished
  // scan, so a Refresh that finds new types shows them only once it ends.
  test('the type toggles keep their set and boxes from scan start until scan end', async () => {
    const root = path.join(base, 'repos');
    const configDir = path.join(base, 'config');
    const userDataDir = path.join(base, 'userData');
    mkdirSync(configDir);
    mkdirSync(userDataDir);
    buildTypedRepos(root, configDir, { web: ['package.json'], engine: ['Cargo.toml'] });
    writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ roots: [root] }));

    const app = await _electron.launch({
      args: [APP_DIR, `--user-data-dir=${userDataDir}`],
      cwd: APP_DIR,
    });
    try {
      const page = await app.firstWindow();
      const timeout = 30_000;
      await expect.poll(() => toggleTypes(page), { timeout }).toEqual(['node', 'rust']);
      await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout });

      // New types for the Refresh to find: a new Python repo and a Gemfile in `web`.
      buildTypedRepos(root, configDir, { lib: ['pyproject.toml'] });
      writeFileSync(path.join(root, 'web', 'Gemfile'), '');

      await page.evaluate(`var __name = (fn) => fn; (${recordTypeToggles.toString()})();`);
      await page.evaluate(clickAndTimeScan, timeout);
      await expect.poll(() => toggleTypes(page), { timeout }).toEqual(['node', 'rust', 'python', 'ruby']);

      const samples = await page.evaluate(() => (window as ToggleRecorder).__toggleSamples ?? []);
      const [before] = samples;
      const during = samples.filter((sample) => sample.busy);

      // The recorder saw the old toggles, the scan and the new toggles.
      expect(before?.busy, 'the first sample comes before the scan').toBe(false);
      expect(before?.toggles.map((toggle) => toggle.type)).toEqual(['node', 'rust']);
      expect(during.length, 'samples during the scan').toBeGreaterThan(0);
      expect(samples.at(-1)!.toggles.map((toggle) => toggle.type)).toEqual(['node', 'rust', 'python', 'ruby']);

      expect(findToggleChanges(before!, during)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  test('the first list entry stays put when the type toggles first appear at scan end', async () => {
    const root = path.join(base, 'repos');
    const configDir = path.join(base, 'config');
    const userDataDir = path.join(base, 'userData');
    mkdirSync(configDir);
    mkdirSync(userDataDir);
    buildTypedRepos(root, configDir, { engine: ['Cargo.toml'], web: ['package.json'] });
    // No saved type selection, so no toggle shows before the scan ends.
    writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ roots: [root] }));

    const app = await _electron.launch({
      args: [APP_DIR, `--user-data-dir=${userDataDir}`],
      cwd: APP_DIR,
    });
    try {
      const page = await app.firstWindow();
      const timeout = 30_000;
      const waitForScanEnd = async () => {
        await expect.poll(() => toggleTypes(page), { timeout }).toEqual(['node', 'rust']);
        await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout });
      };
      // Reload with the recorder in place, so it sees the first entry render.
      await waitForScanEnd();
      await app.context().addInitScript({ content: `var __name = (fn) => fn; (${recordLayout.toString()})();` });
      await page.reload();
      await waitForScanEnd();
      const samples = await page.evaluate(() => (window as Recorder).__layoutSamples ?? []);

      // The recorder saw an entry with no toggles during the scan, and the toggles after it.
      const during = samples.filter((sample) => sample.busy);
      expect(during.length, 'samples during the scan').toBeGreaterThan(0);
      expect(during.filter((sample) => sample.typeToggles > 0)).toEqual([]);
      expect(samples.at(-1)).toMatchObject({ busy: false, typeToggles: 2 });

      const tops = samples.map((sample) => sample.entries[0]!.box.y);
      expect(tops.filter((top) => Math.abs(top - tops[0]!) > 0.5)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  /**
   * Records the height of the first element matching `selector` after every
   * DOM change, with the number of child elements it holds, into
   * `window.__heightSamples`. The callback is an anonymous function, so the
   * TypeScript transform adds no `__name` call that the page lacks.
   */
  async function recordHeights(page: Page, selector: string): Promise<void> {
    await page.evaluate((watched) => {
      const samples: HeightSample[] = [];
      (window as HeightRecorder).__heightSamples = samples;
      new MutationObserver(function () {
        const element = document.querySelector(watched);
        if (element !== null) samples.push({ height: element.getBoundingClientRect().height, children: element.childElementCount });
      }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    }, selector);
  }

  /**
   * Like `recordHeights`, but records nothing while the element has no box.
   * A run opens the job page and hides the Repos view, and with it the card
   * slot, which then reads as 0 high. Only the case that starts a run while it
   * watches the slot uses this recorder.
   */
  async function recordShownHeights(page: Page, selector: string): Promise<void> {
    await page.evaluate((watched) => {
      const samples: HeightSample[] = [];
      (window as HeightRecorder).__heightSamples = samples;
      new MutationObserver(function () {
        const element = document.querySelector(watched);
        if (element !== null && element.getClientRects().length > 0) samples.push({ height: element.getBoundingClientRect().height, children: element.childElementCount });
      }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
    }, selector);
  }

  const heightSamples = (page: Page): Promise<HeightSample[]> =>
    page.evaluate(() => (window as HeightRecorder).__heightSamples ?? []);

  // ADR-0058 clause 9: the log box's height comes from a token, so new lines
  // scroll inside it.
  test('the progress log box keeps its height while the sample job writes log lines', async () => {
    const fixture = await buildPluginJobsFixture(base);
    // Five times slower, the job writes its log lines about a second apart and
    // reaches its decision after about 10 seconds, so the job page shows while
    // lines still arrive even on a loaded machine.
    const { app, page } = await launchPluginJobsApp(fixture, path.join(base, 'home'), 5);
    try {
      await waitForJobsCard(page);
      await recordHeights(page, 'pre[aria-label="Log"]');
      await startSampleJob(page);
      await jobsControl(page).click();
      await page.getByTestId('job-row').getByRole('button').click();
      // By the decision, the job has written every log line.
      await expect(page.getByRole('region', { name: 'Finish the sample job', exact: true })).toBeVisible({ timeout: JOB_STEP_TIMEOUT });

      const samples = await heightSamples(page);
      const lines = samples.map((sample) => sample.children);
      // The recorder saw the box before and after some lines arrived.
      expect(new Set(lines).size, `line counts seen: ${lines.join(', ')}`).toBeGreaterThan(1);
      expect(Math.max(...lines)).toBeGreaterThan(0);
      const heights = samples.map((sample) => sample.height);
      expect(Math.min(...heights), 'the box has a height').toBeGreaterThan(0);
      expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(0.5);
    } finally {
      await app.close();
    }
  });

  // ADR-0058 clause 12: the waiting badge replaces the plugin's badge and
  // actions in a slot whose height comes from a token.
  test('the card slot keeps its height when the waiting badge appears', async () => {
    const fixture = await buildPluginJobsFixture(base);
    const { app, page } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      await waitForJobsCard(page);
      const slot = jobsSlot(page);
      const before = await slot.boundingBox();
      expect(before, 'the slot before the run').not.toBeNull();
      await recordShownHeights(page, '[data-testid="plugin-card-slot"]');

      await startSampleJob(page);
      await expect(slot.getByTestId('waiting-job')).toContainText('waits at', { timeout: JOB_STEP_TIMEOUT });
      const after = await slot.boundingBox();
      expect(after, 'the slot with the waiting badge').not.toBeNull();
      expect(Math.abs(after!.height - before!.height)).toBeLessThanOrEqual(0.5);

      // No height in between differed either.
      const heights = (await heightSamples(page)).map((sample) => sample.height);
      expect(heights.length, 'samples during the run').toBeGreaterThan(0);
      expect(heights.filter((height) => Math.abs(height - before!.height) > 0.5)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  // ADR-0062 clause 6: every slot state takes its height from the slot token,
  // so the card keeps its height as the job takes the slot.
  test('the card keeps its height as the sample job goes from badge to running to waiting', async () => {
    const fixture = await buildPluginJobsFixture(base);
    // Five times slower, the job runs for about 10 seconds before its
    // decision, so the card shows the running state after the run returns to
    // the Repos view, even on a loaded machine.
    const { app, page } = await launchPluginJobsApp(fixture, path.join(base, 'home'), 5);
    try {
      await waitForJobsCard(page);
      const card = jobsCard(page);
      const slot = jobsSlot(page);
      await expect(slot).toHaveAttribute('data-slot-kind', 'badge');
      const before = await card.boundingBox();
      expect(before, 'the card before the run').not.toBeNull();

      // Records the card's height and the slot's state after every DOM change
      // while the card is shown. The fixture holds one repo, so its card is
      // the first. The callback is anonymous, so the TypeScript transform adds
      // no `__name` call that the page lacks.
      await page.evaluate(() => {
        const samples: { height: number; kind: string | null }[] = [];
        (window as Window & { __cardSamples?: typeof samples }).__cardSamples = samples;
        new MutationObserver(function () {
          const shown = document.querySelector('[data-testid="repo-card"]');
          if (shown === null || shown.getClientRects().length === 0) return;
          const kind = shown.querySelector('[data-testid="plugin-card-slot"]')?.getAttribute('data-slot-kind') ?? null;
          samples.push({ height: shown.getBoundingClientRect().height, kind });
        }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      });

      await startSampleJob(page);
      await expect(slot).toHaveAttribute('data-slot-kind', 'running');
      await expect(slot.getByRole('button', { name: 'Watch Run sample job', exact: true })).toBeVisible();
      const running = await card.boundingBox();
      await expect(slot).toHaveAttribute('data-slot-kind', 'waiting', { timeout: JOB_STEP_TIMEOUT });
      await expect(slot.getByRole('button', { name: `Answer ${WAITING_TEXT}`, exact: true })).toBeVisible();
      const waiting = await card.boundingBox();

      expect(Math.abs(running!.height - before!.height)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(waiting!.height - before!.height)).toBeLessThanOrEqual(0.5);
      const samples = await page.evaluate(
        () => (window as Window & { __cardSamples?: { height: number; kind: string | null }[] }).__cardSamples ?? [],
      );
      // The recorder saw each state it claims to check.
      expect(new Set(samples.map((sample) => sample.kind))).toEqual(new Set(['badge', 'running', 'waiting']));
      expect(samples.filter((sample) => Math.abs(sample.height - before!.height) > 0.5)).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
