// Launches the built app for the first time with a temp HOME that has no
// `Coding` folder (requirement R-8 in `docs/flow/prd.md`). The app must show the
// add-root empty state, and write its settings and notes only inside userData
// (ADR-0004 clauses 1 and 3).

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { E2E_HIDDEN_WINDOW } from '../src/main/e2eLog';

const APP_DIR = path.resolve(__dirname, '..');

/** Every file under `root`, as paths relative to it. */
function listFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (lstatSync(full).isDirectory()) walk(full);
      else files.push(path.relative(root, full));
    }
  };
  walk(root);
  return files;
}

test.describe('first launch', () => {
  let base: string;

  test.beforeEach(() => {
    // realpath, because macOS temp folders sit behind a /var symlink.
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-first-launch-')));
  });

  test.afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  test('with no HOME/Coding, shows the add-root empty state and writes only inside userData', async () => {
    const home = path.join(base, 'home');
    // Inside HOME, where Electron keeps userData on a real Mac, so the walk
    // below also proves nothing lands next to it.
    const userDataDir = path.join(home, 'Library', 'Application Support', 'repo-dashboard');
    mkdirSync(home);

    const app = await _electron.launch({
      args: [APP_DIR, `--user-data-dir=${userDataDir}`],
      cwd: APP_DIR,
      env: { ...process.env, HOME: home },
    });
    try {
      const page = await app.firstWindow();
      const emptyState = page.getByRole('region', { name: 'Add a root folder' });
      await expect(emptyState).toBeVisible({ timeout: 30_000 });
      await expect(emptyState).toContainText(path.join(home, 'Coding'));
      await expect(page.getByRole('button', { name: 'Add root folder' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Open Settings' })).toBeVisible();
      await expect(page.getByRole('alert')).toHaveCount(0);
    } finally {
      await app.close();
    }

    const settingsFile = path.join(userDataDir, 'settings.json');
    expect(JSON.parse(readFileSync(settingsFile, 'utf8')).roots).toEqual([path.join(home, 'Coding')]);
    expect(existsSync(path.join(home, 'Coding'))).toBe(false);

    const userDataPrefix = path.relative(home, userDataDir) + path.sep;
    const outside = listFiles(home).filter((file) => !file.startsWith(userDataPrefix));
    expect(outside.filter((file) => /(settings|notes)\.json/.test(path.basename(file)))).toEqual([]);
    // No other file either, besides the folders that hold userData.
    expect(outside).toEqual([]);
  });

  test('keeps the window off the screen and still renders it while E2E_HIDDEN_WINDOW is 1', async () => {
    test.skip(process.env[E2E_HIDDEN_WINDOW] !== '1', 'pnpm run test:e2e:headed shows the window');
    const home = path.join(base, 'home');
    mkdirSync(home);
    const app = await _electron.launch({
      args: [APP_DIR, `--user-data-dir=${path.join(base, 'user-data')}`],
      cwd: APP_DIR,
      env: { ...process.env, HOME: home },
    });
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole('region', { name: 'Add a root folder' })).toBeVisible({ timeout: 30_000 });
      const windows = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => window.isVisible()),
      );
      expect(windows).toEqual([false]);
    } finally {
      await app.close();
    }
  });
});
