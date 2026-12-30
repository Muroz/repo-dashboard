// Drives the repo group features with page clicks alone: select mode and a
// bulk move into a new group, "New group…" in a card's Group list, Move up
// across a relaunch, and Undo of a deletion. Group order and the Undo snapshot
// follow ADR-0065. Each card's height must stay within 0.5px while select mode
// starts and stops and the Undo message shows and goes (ADR-0019 clause 5,
// ADR-0022 clause 1). The Undo case presses Undo at once and never waits out
// the Undo time; `src/main/persistence/settingsStore.test.ts` covers its end
// with fake timers.

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { blockNetwork } from './blockNetwork';
import { buildTypedRepos, writeFixtureSettings } from './fixtures/buildFixtures';

const APP_DIR = path.resolve(__dirname, '..');
const REPOS = ['alpha', 'bravo', 'charlie'];
/** The most a card's height may change, as in `layoutShift.spec.ts`. */
const TOLERANCE = 0.5;

let base: string;
let userDataDir: string;
let blocked: ReturnType<typeof blockNetwork>;
let app: ElectronApplication | undefined;

test.beforeEach(() => {
  // realpath, because macOS temp folders sit behind a /var symlink.
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-groups-')));
  const root = path.join(base, 'repos');
  const configDir = path.join(base, 'config');
  userDataDir = path.join(base, 'userData');
  mkdirSync(configDir);
  mkdirSync(userDataDir);
  buildTypedRepos(root, configDir, Object.fromEntries(REPOS.map((name) => [name, []])));
  writeFixtureSettings(userDataDir, { roots: [root] });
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

/** The bounding box height of each repo card, keyed by repo name. */
async function cardHeights(page: Page): Promise<Record<string, number>> {
  const pairs = await page.getByTestId('repo-card').evaluateAll((cards) =>
    cards.map((card) => [
      card.querySelector('[data-testid="repo-name"]')?.textContent ?? '',
      card.getBoundingClientRect().height,
    ]),
  );
  return Object.fromEntries(pairs);
}

/** Fails if any card's height differs from `before` by more than the tolerance, or a card came or went. */
async function expectSameHeights(page: Page, before: Record<string, number>, when: string): Promise<void> {
  const after = await cardHeights(page);
  expect(Object.keys(after).sort(), `the cards ${when}`).toEqual(Object.keys(before).sort());
  const moved = Object.keys(before).filter((name) => Math.abs(after[name]! - before[name]!) > TOLERANCE);
  expect(moved, `cards whose height changed ${when}`).toEqual([]);
}

/** Each section's header text, such as `Web (2)`, and the repo names it shows, top to bottom. */
function sections(page: Page): Promise<{ header: string; repos: string[] }[]> {
  return page.getByTestId('repo-section').evaluateAll((items) =>
    items.map((item) => ({
      // The section's own trigger comes before the group menu and the cards.
      header: item.querySelector('button[aria-expanded]')?.textContent ?? '',
      repos: Array.from(item.querySelectorAll('[data-testid="repo-name"]'), (name) => name.textContent ?? ''),
    })),
  );
}

/** Fills the open Move to group dialog's New group field with `name` and presses Create and move. */
async function createInDialog(page: Page, name: string): Promise<void> {
  const dialog = page.getByTestId('move-to-group-dialog');
  await dialog.getByRole('textbox', { name: 'New group' }).fill(name);
  await dialog.getByRole('button', { name: 'Create and move' }).click();
  await expect(dialog).toHaveCount(0);
}

/** Puts `repo` alone in a new group named `name`, through its card's Group list. */
async function newGroupFromCard(page: Page, repo: string, name: string): Promise<void> {
  await page.getByRole('combobox', { name: `Group for ${repo}`, exact: true }).click();
  await page.getByRole('option', { name: 'New group…', exact: true }).click();
  await createInDialog(page, name);
}

/** Starts select mode, checks `repos` and moves them into a new group named `name`. */
async function bulkMoveToNewGroup(page: Page, repos: readonly string[], name: string): Promise<void> {
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  for (const repo of repos) await page.getByTestId('repo-card').getByRole('checkbox', { name: repo, exact: true }).check();
  const bar = page.getByRole('region', { name: 'Selection' });
  await expect(bar).toContainText(`${repos.length} selected`);
  await bar.getByRole('button', { name: 'Move to group' }).click();
  await createInDialog(page, name);
}

async function openGroupMenu(page: Page, group: string): Promise<void> {
  await page.getByRole('button', { name: `Group actions for ${group}`, exact: true }).click();
}

test('select mode moves two checked repos into a new group named in the dialog', async () => {
  const page = await launch();
  const before = await cardHeights(page);
  expect(Object.keys(before).sort()).toEqual(REPOS);

  const selectButton = page.getByRole('button', { name: 'Select', exact: true });
  const cardCheckboxes = page.getByTestId('repo-card').getByRole('checkbox');
  await selectButton.click();
  await expect(cardCheckboxes).toHaveCount(REPOS.length);
  await expectSameHeights(page, before, 'when select mode starts');
  await selectButton.click();
  await expect(cardCheckboxes).toHaveCount(0);
  await expectSameHeights(page, before, 'when select mode stops');

  await bulkMoveToNewGroup(page, ['alpha', 'charlie'], 'Web');
  await expect.poll(() => sections(page)).toEqual([
    { header: 'Web (2)', repos: ['alpha', 'charlie'] },
    { header: 'Ungrouped (1)', repos: ['bravo'] },
  ]);
  // A move that main accepts ends select mode.
  await expect(page.getByRole('region', { name: 'Selection' })).toHaveCount(0);
  await expect(cardCheckboxes).toHaveCount(0);
  await expectSameHeights(page, before, 'after the move ends select mode');
});

test('"New group…" in a card\'s Group list puts only that repo in the new group', async () => {
  const page = await launch();
  await newGroupFromCard(page, 'bravo', 'Tools');
  await expect.poll(() => sections(page)).toEqual([
    { header: 'Tools (1)', repos: ['bravo'] },
    { header: 'Ungrouped (2)', repos: ['alpha', 'charlie'] },
  ]);
  await expect(page.getByRole('combobox', { name: 'Group for bravo', exact: true })).toHaveText('Tools');
});

test('Move up puts the second group first, and the order stays after a relaunch', async () => {
  let page = await launch();
  await newGroupFromCard(page, 'alpha', 'First');
  await expect.poll(() => sections(page).then((shown) => shown.map((section) => section.header))).toEqual([
    'First (1)',
    'Ungrouped (2)',
  ]);
  await newGroupFromCard(page, 'bravo', 'Second');
  const order = () => sections(page).then((shown) => shown.map((section) => section.header));
  await expect.poll(order).toEqual(['First (1)', 'Second (1)', 'Ungrouped (1)']);

  // ADR-0065 clause 2: Ungrouped is not a stored group, so its header has no menu.
  const ungrouped = page.getByTestId('repo-section').last();
  await expect(ungrouped.getByRole('button', { name: /^Group actions/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Group actions/ })).toHaveCount(2);

  await openGroupMenu(page, 'Second');
  await page.getByRole('menuitem', { name: 'Move up', exact: true }).click();
  await expect.poll(order).toEqual(['Second (1)', 'First (1)', 'Ungrouped (1)']);

  // The page shows the new order once main has answered; wait for the file too
  // before quitting, so the relaunch reads what the click wrote.
  const storedOrder = () =>
    (JSON.parse(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')) as { groups: { name: string }[] }).groups.map(
      (group) => group.name,
    );
  await expect.poll(storedOrder).toEqual(['Second', 'First']);
  await app?.close();

  page = await launch();
  await expect.poll(() => sections(page)).toEqual([
    { header: 'Second (1)', repos: ['bravo'] },
    { header: 'First (1)', repos: ['alpha'] },
    { header: 'Ungrouped (1)', repos: ['charlie'] },
  ]);
  await expect(page.getByTestId('repo-section').last().getByRole('button', { name: /^Group actions/ })).toHaveCount(0);
});

test('Undo in the bottom message brings back a deleted group with its members', async () => {
  const page = await launch();
  await bulkMoveToNewGroup(page, ['alpha', 'bravo'], 'Web');
  const grouped = [
    { header: 'Web (2)', repos: ['alpha', 'bravo'] },
    { header: 'Ungrouped (1)', repos: ['charlie'] },
  ];
  await expect.poll(() => sections(page)).toEqual(grouped);
  const before = await cardHeights(page);

  await openGroupMenu(page, 'Web');
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const message = page.getByTestId('undo-message');
  await expect(message).toContainText('Deleted group Web');
  await expect(page.getByRole('button', { name: /^Group actions/ })).toHaveCount(0);
  await expectSameHeights(page, before, 'when the Undo message shows');

  // At once: a successful Undo removes the message, long before its time ends.
  await message.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(message).toHaveCount(0);
  await expect.poll(() => sections(page)).toEqual(grouped);
  await expectSameHeights(page, before, 'after the Undo message goes');
});
