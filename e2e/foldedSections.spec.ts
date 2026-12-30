// Folds a group section with a page click, quits and launches the app again
// on the same userData folder, and checks that only that section comes back
// folded (ADR-0065 clause 3). It also checks that the header row keeps its
// height while the section folds and opens (ADR-0019 clause 5). Every wait is
// on page state, such as `aria-expanded`, or on the settings file, never on time.

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { blockNetwork } from './blockNetwork';
import { buildTypedRepos } from './fixtures/buildFixtures';

const APP_DIR = path.resolve(__dirname, '..');
const REPOS = ['alpha', 'bravo', 'charlie'];
const GROUPS = [
  { id: 'g-web', name: 'Web' },
  { id: 'g-tools', name: 'Tools' },
];
/** The most a box may change, as in `layoutShift.spec.ts`. */
const TOLERANCE = 0.5;

let base: string;
let userDataDir: string;
let blocked: ReturnType<typeof blockNetwork>;
let app: ElectronApplication | undefined;

test.beforeEach(() => {
  // realpath, because macOS temp folders sit behind a /var symlink.
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-folds-')));
  const root = path.join(base, 'repos');
  const configDir = path.join(base, 'config');
  userDataDir = path.join(base, 'userData');
  mkdirSync(configDir);
  mkdirSync(userDataDir);
  buildTypedRepos(root, configDir, Object.fromEntries(REPOS.map((name) => [name, []])));
  // Groups are not part of `Settings`, so `writeFixtureSettings` can't write them.
  writeFileSync(
    path.join(userDataDir, 'settings.json'),
    JSON.stringify({
      roots: [root],
      groups: GROUPS,
      groupMembers: [
        { realpath: path.join(root, 'alpha'), originUrl: null, groupId: 'g-web' },
        { realpath: path.join(root, 'bravo'), originUrl: null, groupId: 'g-tools' },
      ],
    }),
  );
  blocked = blockNetwork(path.join(base, 'home'));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(base, { recursive: true, force: true });
});

/** Starts the app with no network and waits for its first scan to end. */
async function launch(): Promise<Page> {
  app = await _electron.launch({
    args: [APP_DIR, `--user-data-dir=${userDataDir}`, ...blocked.args],
    cwd: APP_DIR,
    env: { ...process.env, ...blocked.env },
  });
  const page = await app.firstWindow();
  const timeout = 30_000;
  await expect(page.getByTestId('repo-name')).toHaveCount(REPOS.length, { timeout });
  await expect(page.getByRole('status', { name: 'Loading details' })).toHaveCount(0, { timeout });
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout });
  return page;
}

/** The section's own fold trigger, which comes before the group menu. */
const trigger = (page: Page, header: string): Locator =>
  page.getByTestId('repo-section').getByRole('button', { name: header, exact: true });

async function height(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  expect(box, 'a header box').not.toBeNull();
  return box!.height;
}

const storedFolds = (): unknown =>
  (JSON.parse(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')) as { foldedSections?: unknown }).foldedSections;

test('a folded group section stays folded after a relaunch, and every other section stays open', async () => {
  let page = await launch();
  const web = trigger(page, 'Web (1)');
  const row = web.locator('xpath=..');
  for (const header of ['Web (1)', 'Tools (1)', 'Ungrouped (1)']) {
    await expect(trigger(page, header)).toHaveAttribute('aria-expanded', 'true');
  }
  const before = { trigger: await height(web), row: await height(row) };

  await web.click();
  await expect(web).toHaveAttribute('aria-expanded', 'false');
  expect(Math.abs((await height(web)) - before.trigger), 'header height change on fold').toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs((await height(row)) - before.row), 'header row height change on fold').toBeLessThanOrEqual(TOLERANCE);

  // The page folds at once; wait for the file too, so the relaunch reads what the click wrote.
  await expect.poll(storedFolds).toEqual(['g-web']);
  await app?.close();

  page = await launch();
  await expect(trigger(page, 'Web (1)')).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger(page, 'Tools (1)')).toHaveAttribute('aria-expanded', 'true');
  await expect(trigger(page, 'Ungrouped (1)')).toHaveAttribute('aria-expanded', 'true');

  const folded = trigger(page, 'Web (1)');
  await folded.click();
  await expect(folded).toHaveAttribute('aria-expanded', 'true');
  expect(Math.abs((await height(folded)) - before.trigger), 'header height change on open').toBeLessThanOrEqual(TOLERANCE);
  expect(
    Math.abs((await height(folded.locator('xpath=..'))) - before.row),
    'header row height change on open',
  ).toBeLessThanOrEqual(TOLERANCE);
  await expect.poll(storedFolds).toEqual([]);
});
