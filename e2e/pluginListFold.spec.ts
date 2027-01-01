// Folds and unfolds the example plugin's Done group offline (ADR-0072 clause
// 9). The plugin's `page` view returns a Checks list whose Done group sets
// `collapsed: true`, so the group starts folded. The case reaches that page by
// clicks from the Repos list, with networking blocked, and waits only on what
// the page shows.

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  JOBS_REPO,
  buildPluginJobsFixture,
  jobsCard,
  launchPluginJobsApp,
  readNetLog,
  waitForJobsCard,
  type PluginJobsFixture,
} from './fixtures/pluginJobsFixture';

// An upper bound on how long the plugin page takes to answer, not a wait.
const TIMEOUT = 30_000;

/** The names below are the ones `protocol/examples/example-plugin/plugin.mjs` declares and returns. */
const PAGE_TITLE = 'Example detail';
const DONE_ROWS = ['Run the unit tests', 'Build the app'];

test.describe('a plugin list group', () => {
  let base: string;
  let fixture: PluginJobsFixture;

  test.beforeEach(async () => {
    // realpath, because macOS temp folders sit behind a /var symlink.
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-list-fold-')));
    fixture = await buildPluginJobsFixture(base);
  });

  test.afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  test('starts the Done group folded, then unfolds and folds it on clicks', async () => {
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      await waitForJobsCard(page);
      await jobsCard(page).getByRole('button', { name: JOBS_REPO, exact: true }).click();
      const repoPage = page.getByRole('region', { name: `Repo ${JOBS_REPO}`, exact: true });
      await repoPage.getByRole('tablist', { name: 'Repo pages' }).getByRole('tab', { name: PAGE_TITLE, exact: true }).click();

      const pluginPage = repoPage.getByRole('region', { name: PAGE_TITLE, exact: true });
      const label = pluginPage.getByRole('heading', { level: 3, name: /^Done\b/ });
      // The label holds one fold button with the label and the app's count of the group's rows.
      const fold = label.getByRole('button', { name: `Done ${DONE_ROWS.length}`, exact: true });
      const rows = DONE_ROWS.map((title) => pluginPage.getByRole('listitem').filter({ hasText: title }));

      await expect(fold).toHaveAttribute('aria-expanded', 'false', { timeout: TIMEOUT });
      for (const row of rows) await expect(row).toHaveCount(0);

      await fold.click();
      await expect(fold).toHaveAttribute('aria-expanded', 'true');
      for (const row of rows) await expect(row).toBeVisible();

      await fold.click();
      await expect(fold).toHaveAttribute('aria-expanded', 'false');
      for (const row of rows) await expect(row).toBeHidden();

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });
});
