// Changes the Sort dropdown in the built app with the keyboard alone, then
// checks the card order and that the choice survives a relaunch with the same
// userData (ADR-0045 clause 4).

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication } from '@playwright/test';
import { buildTypedRepos, fixtureGit } from './fixtures/buildFixtures';

const APP_DIR = path.resolve(__dirname, '..');

/** More Tab presses than the page has stops before the Sort dropdown. */
const MAX_TABS = 30;

const COMMIT_DATES = {
  alpha: '2026-02-01T00:00:00Z',
  bravo: '2026-02-03T00:00:00Z',
  charlie: '2026-02-02T00:00:00Z',
};
const BY_NAME = ['alpha', 'bravo', 'charlie'];
const BY_LAST_COMMIT = ['bravo', 'charlie', 'alpha'];

let base: string;
let userDataDir: string;
let app: ElectronApplication | undefined;

test.beforeEach(() => {
  // realpath, because macOS temp folders sit behind a /var symlink.
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-select-')));
  const root = path.join(base, 'repos');
  const configDir = path.join(base, 'config');
  userDataDir = path.join(base, 'userData');
  mkdirSync(configDir);
  mkdirSync(userDataDir);
  buildTypedRepos(root, configDir, { alpha: [], bravo: [], charlie: [] });
  for (const [name, date] of Object.entries(COMMIT_DATES)) {
    fixtureGit(path.join(root, name), configDir, 'commit', '-q', '--allow-empty', '-m', 'dated', `--date=${date}`);
  }
  writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ roots: [root] }));
});

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  rmSync(base, { recursive: true, force: true });
});

/** Starts the app and waits for its first scan to end. */
async function launch() {
  app = await _electron.launch({ args: [APP_DIR, `--user-data-dir=${userDataDir}`], cwd: APP_DIR });
  const page = await app.firstWindow();
  const timeout = 30_000;
  await expect(page.getByTestId('repo-name')).toHaveCount(BY_NAME.length, { timeout });
  await expect(page.getByRole('status', { name: 'Loading details' })).toHaveCount(0, { timeout });
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout });
  return { page, sort: page.getByRole('combobox', { name: 'Sort' }), names: page.getByTestId('repo-name') };
}

test('the keyboard alone changes the sort, which stays after a relaunch', async () => {
  const { page, sort, names } = await launch();
  await expect(sort).toHaveText('Name (A–Z)');
  await expect(names).toHaveText(BY_NAME);

  const sortFocused = () => sort.evaluate((element) => element === document.activeElement);
  for (let i = 0; i < MAX_TABS && !(await sortFocused()); i++) await page.keyboard.press('Tab');
  await expect(sort).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { name: 'Name (A–Z)' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { name: 'Last commit (newest first)' })).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(sort).toHaveText('Last commit (newest first)');
  await expect(names).toHaveText(BY_LAST_COMMIT);

  // The page shows the choice before main has saved it.
  await expect
    .poll(() => JSON.parse(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')).sort)
    .toBe('lastCommit');
  await app?.close();

  const second = await launch();
  await expect(second.sort).toHaveText('Last commit (newest first)');
  await expect(second.names).toHaveText(BY_LAST_COMMIT);
});
