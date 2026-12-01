// Saves a screenshot of the repo list in the light and the dark theme, as
// `list-light.png` and `list-dark.png` in this test's output folder, so a
// reviewer can see both themes. It checks that the two themes paint the page
// in different surface colours, which proves the emulation reached tokens.css.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { FIXTURE_REPOS, buildFixtureTree } from './fixtures/buildFixtures';

const APP_DIR = path.resolve(__dirname, '..');

test('captures the list in light and dark', async ({}, testInfo) => {
  // realpath, because macOS temp folders sit behind a /var symlink.
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-shots-')));
  const root = path.join(base, 'repos');
  const configDir = path.join(base, 'config');
  const userDataDir = path.join(base, 'userData');
  mkdirSync(configDir);
  mkdirSync(userDataDir);
  buildFixtureTree(root, configDir);
  writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ roots: [root] }));

  const app = await _electron.launch({ args: [APP_DIR, `--user-data-dir=${userDataDir}`], cwd: APP_DIR });
  try {
    const page = await app.firstWindow();
    const timeout = 30_000;
    await expect
      .poll(() => page.getByTestId('repo-name').allTextContents(), { timeout })
      .toEqual(expect.arrayContaining(Object.values(FIXTURE_REPOS)));
    await expect(page.getByRole('status', { name: 'Loading details' })).toHaveCount(0, { timeout });
    await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout });

    const surface = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const painted: Record<string, string> = {};
    for (const colorScheme of ['light', 'dark'] as const) {
      // Reduced motion zeroes the hover colour transitions, so the shot shows
      // the new theme's colours rather than a blend caught mid-change.
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(
        colorScheme === 'dark',
      );
      painted[colorScheme] = await surface();
      const file = testInfo.outputPath(`list-${colorScheme}.png`);
      await page.screenshot({ path: file, fullPage: true });
      expect(statSync(file).size).toBeGreaterThan(0);
      await testInfo.attach(`list-${colorScheme}`, { path: file, contentType: 'image/png' });
    }
    expect(painted.light).not.toBe(painted.dark);
  } finally {
    await app.close();
    rmSync(base, { recursive: true, force: true });
  }
});
