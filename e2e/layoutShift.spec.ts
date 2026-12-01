// Records the boxes of every list entry and the Refresh control from the first
// entry render through a scan, then through a Refresh. Fails if any of those
// boxes changes by more than 0.5px (ADR-0019 clause 8). `layoutShift.ts` holds
// the recorder and the rule.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type Page } from '@playwright/test';
import { clickAndTimeScan } from './clickAndTimeScan';
import { LAYOUT_LONG_BRANCH, LAYOUT_REPOS, LAYOUT_WORKTREE_REPOS, buildLayoutFixture } from './fixtures/buildFixtures';
import { findLayoutShifts, recordLayout, type LayoutSample } from './layoutShift';

const APP_DIR = path.resolve(__dirname, '..');

type Recorder = Window & { __layoutSamples?: LayoutSample[]; __layoutPhase?: 'scan' | 'refresh' };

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

  test('no list entry or the Refresh control moves during a scan and a Refresh', async () => {
    const root = path.join(base, 'repos');
    const configDir = path.join(base, 'config');
    const userDataDir = path.join(base, 'userData');
    mkdirSync(configDir);
    mkdirSync(userDataDir);
    buildLayoutFixture(root, path.join(base, 'worktrees'), configDir);
    writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ roots: [root] }));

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
      expect(scan.at(-1)!.entries.map((entry) => entry.name)).toEqual([...LAYOUT_REPOS]);
      expect(refresh.some((sample) => sample.busy), 'a busy Refresh').toBe(true);
      expect(refresh.at(-1)!.busy).toBe(false);
      // ADR-0019 clause 5: a card with details shows no skeleton again.
      expect(refresh.filter((sample) => sample.loading > 0)).toEqual([]);

      expect(findLayoutShifts(samples)).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
