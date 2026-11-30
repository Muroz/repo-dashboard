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
    const theme = page.getByRole('combobox', { name: 'Theme' });
    await expect(theme).toBeVisible({ timeout: 30_000 });
    return { page, theme };
  }

  test('Dark makes the page prefer dark, and stays after a relaunch', async () => {
    const first = await launch();
    try {
      const { page, theme } = await openSettings(first);
      await expect(theme).toHaveValue('system');

      // Light first, so the Dark check below cannot pass on a Mac already in dark mode.
      await theme.selectOption({ label: 'Light' });
      await expect.poll(() => prefersDark(page)).toBe(false);

      await theme.selectOption({ label: 'Dark' });
      await expect.poll(() => prefersDark(page)).toBe(true);
      await expect(theme).toHaveValue('dark');
    } finally {
      await first.close();
    }

    expect(JSON.parse(readFileSync(path.join(userDataDir, 'settings.json'), 'utf8')).theme).toBe('dark');

    const second = await launch();
    try {
      const { page, theme } = await openSettings(second);
      expect(await prefersDark(page)).toBe(true);
      await expect(theme).toHaveValue('dark');
      await expect(theme.locator('option:checked')).toHaveText('Dark');
    } finally {
      await second.close();
    }
  });
});
