// Checks the focus ring in Settings and in every dialog, then saves light and
// dark screenshots of Settings, Orphaned notes and the Legend.
//
// The ring test opens each dialog from the keyboard and tabs inside it, then
// tabs through Orphaned notes and Settings. Every focused element must draw the
// `--focus-ring-*` ring (ADR-0017 clause 7). Dialogs open from the keyboard
// because Chromium shows `:focus-visible` only after keyboard input.
//
// The screenshot test picks Light, then Dark in the Theme setting and saves
// `settings-<theme>.png`, `orphans-<theme>.png` and `legend-<theme>.png` in the
// test's output folder.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { NoteRecord } from '../src/shared/types';
import { AHEAD_REPOS, buildAheadFixture, fixtureGit, writeUnapprovedExamplePluginSettings } from './fixtures/buildFixtures';

const APP_DIR = path.resolve(__dirname, '..');

/** After the fixture, this repo is one commit behind its upstream, so its card offers Update. */
const BEHIND_REPO = AHEAD_REPOS[0];
/** This repo has a saved note, so its card offers View note. */
const NOTED_REPO = AHEAD_REPOS[1];
const ORPHAN_PATH = '/nonexistent/gone-app';

/** More Tab presses than any one walk below needs, Settings with its default skip list included. */
const MAX_TABS = 100;

let base: string;
let userDataDir: string;

test.beforeEach(() => {
  // realpath, because macOS temp folders sit behind a /var symlink.
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-settings-')));
  const root = path.join(base, 'repos');
  const origins = path.join(base, 'origins');
  const configDir = path.join(base, 'config');
  userDataDir = path.join(base, 'userData');
  mkdirSync(configDir);
  mkdirSync(userDataDir);
  buildAheadFixture(root, origins, configDir);

  // Give the origin a commit the clone lacks, then move the clone back to one
  // behind it. The fetch reads a local folder, so nothing leaves the machine.
  const behind = path.join(root, BEHIND_REPO);
  fixtureGit(path.join(origins, BEHIND_REPO), configDir, 'commit', '-q', '--allow-empty', '-m', 'upstream');
  fixtureGit(behind, configDir, 'fetch', '-q');
  fixtureGit(behind, configDir, 'reset', '-q', '--hard', '@{u}~1');

  const note = (fields: Partial<NoteRecord>): NoteRecord => ({
    id: 'note',
    realpath: '',
    normalizedOriginUrl: null,
    lastKnownPath: '',
    lastKnownRemote: null,
    text: '',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...fields,
  });
  const notedPath = path.join(root, NOTED_REPO);
  writeFileSync(
    path.join(userDataDir, 'notes.json'),
    JSON.stringify([
      note({ id: 'noted', realpath: notedPath, lastKnownPath: notedPath, text: '# Plan\n\n- [ ] Ship it' }),
      note({ id: 'orphan', realpath: ORPHAN_PATH, lastKnownPath: ORPHAN_PATH, text: 'Left behind', orphaned: true }),
    ]),
  );
  // The example plugin, added but never approved, gives Settings a plugin row. Nothing spawns it.
  writeUnapprovedExamplePluginSettings(userDataDir, { roots: [root], allowFastForward: true });
});

test.afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

async function launch(options: { followTheme?: boolean } = {}): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await _electron.launch({
    args: [APP_DIR, `--user-data-dir=${userDataDir}`],
    cwd: APP_DIR,
    // Playwright emulates a light scheme by default, which would hide the
    // Theme setting's effect on `prefers-color-scheme`.
    ...(options.followTheme ? { colorScheme: null } : {}),
  });
  const page = await app.firstWindow();
  const timeout = 30_000;
  await expect.poll(async () => (await page.getByTestId('repo-name').allTextContents()).sort(), { timeout }).toEqual([
    ...AHEAD_REPOS,
  ]);
  await expect(page.getByRole('status', { name: 'Loading details' })).toHaveCount(0, { timeout });
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout });
  return { app, page };
}

interface Stop {
  name: string;
  outline: string;
}

/** The focused element's name and its computed outline, or `null` when nothing in `scope` has focus. */
const readStop = (page: Page, scope: string) =>
  page.evaluate((selector): Stop | null => {
    const element = document.activeElement as HTMLElement | null;
    if (element === null || element === document.body || element.closest(selector) === null) return null;
    const style = getComputedStyle(element);
    const type = element instanceof HTMLInputElement ? `[${element.type}]` : '';
    const label = element.getAttribute('aria-label') ?? (element.textContent ?? '').trim();
    return {
      name: `${element.tagName.toLowerCase()}${type} ${label}`,
      outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
    };
  }, scope);

/** The computed outline of a probe drawn from the `--focus-ring-*` tokens. */
const tokenRing = (page: Page) =>
  page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.outline = 'var(--focus-ring-width) solid var(--focus-ring-color)';
    document.body.append(probe);
    const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(probe);
    probe.remove();
    return `${outlineStyle} ${outlineWidth} ${outlineColor}`;
  });

/** Presses Tab until focus has visited `count` stops inside `scope`, leaves it, or comes back to the first. */
async function tabThrough(page: Page, scope: string, count: number): Promise<Stop[]> {
  const stops: Stop[] = [];
  for (let i = 0; i < MAX_TABS && stops.length < count; i++) {
    await page.keyboard.press('Tab');
    const stop = await readStop(page, scope);
    if (stop === null) {
      if (stops.length > 0) break;
      continue;
    }
    // A dialog keeps Tab inside it, so focus coming back to the first stop ends the walk.
    if (stops[0]?.name === stop.name) break;
    stops.push(stop);
  }
  return stops;
}

/** Opens a dialog from the keyboard, then tabs through it and closes it with Escape. */
async function dialogStops(page: Page, trigger: ReturnType<Page['getByRole']>, role: 'dialog' | 'alertdialog') {
  await trigger.focus();
  await page.keyboard.press('Enter');
  return openDialogStops(page, role);
}

/** Tabs through the dialog that is opening, then closes it with Escape. */
async function openDialogStops(page: Page, role: 'dialog' | 'alertdialog') {
  await expect(page.getByRole(role)).toBeVisible();
  // Radix focuses the first control when the dialog opens. Read it, then tab on.
  const first = await readStop(page, `[role="${role}"]`);
  const rest = await tabThrough(page, `[role="${role}"]`, 10);
  await page.keyboard.press('Escape');
  await expect(page.getByRole(role)).toHaveCount(0);
  return [...(first === null ? [] : [first]), ...rest.filter((stop) => stop.name !== first?.name)];
}

test('every control in Settings and in each dialog shows the focus ring', async () => {
  const { app, page } = await launch();
  try {
    const ring = await tokenRing(page);
    expect(ring.startsWith('solid ')).toBe(true);
    const stops: Stop[] = [];

    // Repos view: the Legend, the full-note dialog and the fast-forward confirmation.
    // The Legend and the confirmation return focus to their button shortly after
    // they close. Wait for that, or it takes focus from the next button and
    // Enter opens the same dialog again.
    const legend = page.getByRole('button', { name: 'Legend' });
    stops.push(...(await dialogStops(page, legend, 'dialog')));
    await expect(legend).toBeFocused();
    stops.push(...(await dialogStops(page, page.getByRole('button', { name: `View note for ${NOTED_REPO}` }), 'dialog')));
    const update = page.getByRole('button', { name: `Update ${BEHIND_REPO}` });
    stops.push(...(await dialogStops(page, update, 'alertdialog')));
    await expect(update).toBeFocused();

    // Orphaned notes: the row actions, the Reattach picker, the Replace or Merge
    // confirmation and the Delete confirmation.
    await page.getByRole('button', { name: 'Orphaned notes', exact: true }).click();
    const reattach = page.getByRole('button', { name: `Reattach note from ${ORPHAN_PATH}` });
    await expect(reattach).toBeVisible();
    await reattach.focus();
    await page.keyboard.press('Shift+Tab');
    stops.push(...(await tabThrough(page, '[data-testid="orphan"]', 2)));
    stops.push(...(await dialogStops(page, reattach, 'dialog')));
    // NOTED_REPO already has a note, so picking it opens the confirmation.
    await reattach.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').getByRole('button', { name: new RegExp(`^${NOTED_REPO}`) }).focus();
    await page.keyboard.press('Enter');
    stops.push(...(await openDialogStops(page, 'alertdialog')));
    stops.push(
      ...(await dialogStops(page, page.getByRole('button', { name: `Delete note from ${ORPHAN_PATH}` }), 'alertdialog')),
    );

    // Settings, from its first control to the checked Theme radio.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('radiogroup', { name: 'Theme' })).toBeVisible({ timeout: 30_000 });
    // Open the plugin's row with a click, so the walk also reaches its header and the buttons inside it.
    const plugins = page.getByRole('region', { name: 'Plugins', exact: true });
    const pluginRow = plugins.getByRole('list', { name: 'Plugins' }).getByRole('button', { name: /Needs review$/ });
    await pluginRow.click();
    await expect(pluginRow).toHaveAttribute('aria-expanded', 'true');
    await expect(plugins.getByRole('button', { name: 'Enable', exact: true })).toBeVisible();
    await expect(plugins.getByRole('button', { name: /^Back/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Settings', exact: true }).focus();
    stops.push(...(await tabThrough(page, 'section[aria-labelledby^="settings-"]', MAX_TABS)));

    const names = stops.map((stop) => stop.name);
    for (const expected of [
      'button Close',
      'button Edit',
      'button Cancel',
      'button Update',
      `button Reattach note from ${ORPHAN_PATH}`,
      `button Delete note from ${ORPHAN_PATH}`,
      `button ${NOTED_REPO}`,
      'button Merge',
      'button Replace',
      'button Delete',
      `button ${AHEAD_REPOS[2]}`,
      'button Remove',
      'button Add folder…',
      'input[text] New ignore pattern',
      'button Add',
      'input[text] New skip list entry',
      'button Reset to defaults',
      'input[checkbox]',
      'input[radio]',
      'button Example',
      'button Enable',
    ]) {
      // The missing name goes last, so a log that cuts the head of a long message still shows it.
      expect(names.some((name) => name.startsWith(expected)), `${names.join(' | ')} lacks ${expected}`).toBe(true);
    }
    expect(stops.filter((stop) => stop.outline.startsWith('none'))).toEqual([]);
    expect(stops.filter((stop) => stop.outline !== ring).map((stop) => `${stop.name}: ${stop.outline}`)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('captures Settings, Orphaned notes and the Legend in light and dark', async ({}, testInfo) => {
  const { app, page } = await launch({ followTheme: true });
  try {
    // Reduced motion zeroes the hover transitions, so a shot never catches a blend.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const prefersDark = () => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
    const surface = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const painted: Record<string, string> = {};

    const shot = async (name: string) => {
      const file = testInfo.outputPath(`${name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      expect(statSync(file).size).toBeGreaterThan(0);
      await testInfo.attach(name, { path: file, contentType: 'image/png' });
    };

    for (const theme of ['light', 'dark'] as const) {
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const radio = page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', {
        name: theme === 'dark' ? 'Dark' : 'Light',
        exact: true,
      });
      await expect(radio).toBeVisible({ timeout: 30_000 });
      await radio.click();
      await expect.poll(prefersDark).toBe(theme === 'dark');
      await expect(radio).toBeChecked();
      painted[theme] = await surface();
      await shot(`settings-${theme}`);

      await page.getByRole('button', { name: 'Orphaned notes', exact: true }).click();
      await expect(page.getByTestId('orphan')).toHaveCount(1);
      await shot(`orphans-${theme}`);

      await page.getByRole('button', { name: 'Legend' }).click();
      await expect(page.getByRole('dialog', { name: 'Legend' })).toBeVisible();
      await shot(`legend-${theme}`);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    expect(painted.light).not.toBe(painted.dark);
  } finally {
    await app.close();
  }
});
