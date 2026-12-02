// Picks a theme in Settings and checks that Chromium reports it to the page
// through `prefers-color-scheme`, then that it survives a relaunch with the
// same userData (ADR-0017 clauses 8 and 9).

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

const APP_DIR = path.resolve(__dirname, '..');

const prefersDark = (page: Page) => page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches);

test.describe('theme setting', () => {
  let base: string;
  let home: string;
  let userDataDir: string;

  test.beforeEach(() => {
    // realpath, because macOS temp folders sit behind a /var symlink.
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-theme-')));
    home = path.join(base, 'home');
    userDataDir = path.join(base, 'userData');
    mkdirSync(home);
  });

  test.afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  const launch = () =>
    _electron.launch({
      args: [APP_DIR, `--user-data-dir=${userDataDir}`],
      cwd: APP_DIR,
      env: { ...process.env, HOME: home },
      // Playwright emulates a light scheme by default, which would hide what
      // `nativeTheme.themeSource` does.
      colorScheme: null,
    });

  async function openSettings(app: ElectronApplication) {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const group = page.getByRole('radiogroup', { name: 'Theme' });
    await expect(group).toBeVisible({ timeout: 30_000 });
    const radio = (name: 'Light' | 'Dark' | 'System') => group.getByRole('radio', { name, exact: true });
    return { page, radio };
  }

  test('Dark makes the page prefer dark, and stays after a relaunch', async () => {
    const first = await launch();
    try {
      const { page, radio } = await openSettings(first);
      await expect(radio('System')).toBeChecked();

      // Light first, so the Dark check below cannot pass on a Mac already in dark mode.
      // `click`, not `check`: the radio shows the stored setting, so it turns
      // checked only once main has saved the choice.
      await radio('Light').click();
      await expect(radio('Light')).toBeChecked();
      await expect.poll(() => prefersDark(page)).toBe(false);

      // The radios share one name, so an arrow key moves the choice to Dark.
      await radio('Light').press('ArrowRight');
      await expect.poll(() => prefersDark(page)).toBe(true);
      await expect(radio('Dark')).toBeChecked();
      await expect(radio('Dark')).toBeFocused();
    } finally {
      await first.close();
    }

    expect(JSON.parse(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')).theme).toBe('dark');

    const second = await launch();
    try {
      const { page, radio } = await openSettings(second);
      expect(await prefersDark(page)).toBe(true);
      await expect(radio('Dark')).toBeChecked();
      await expect(radio('Light')).not.toBeChecked();
      await expect(radio('System')).not.toBeChecked();
    } finally {
      await second.close();
    }
  });
});
