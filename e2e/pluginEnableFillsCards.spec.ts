// Launches the built app with the example plugin added but never approved,
// then enables it from the review in its Settings row and checks that the card slot of a
// repo with `.flows.yaml` fills with no Refresh. Disabling it again empties
// the slot, also with no Refresh (ADR-0059). Every step is a page click. The
// app's e2e tests run against the example plugin only (ADR-0046 clause 10).

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { buildTypedRepos, writeUnapprovedExamplePluginSettings } from './fixtures/buildFixtures';

const APP_DIR = path.resolve(__dirname, '..');
const REPO = 'flows-repo';
const TIMEOUT = 30_000;

test.describe('enabling a plugin fills its card slots', () => {
  let base: string;

  test.beforeEach(() => {
    // realpath, because macOS temp folders sit behind a /var symlink.
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-plugin-enable-')));
  });

  test.afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  test('fills the slot on Enable and empties it on Disable, with no Refresh', async () => {
    const root = path.join(base, 'repos');
    const configDir = path.join(base, 'config');
    const userDataDir = path.join(base, 'userData');
    mkdirSync(configDir);
    mkdirSync(userDataDir);
    buildTypedRepos(root, configDir, { [REPO]: ['.flows.yaml'] });
    writeUnapprovedExamplePluginSettings(userDataDir, { roots: [root] });

    const app = await _electron.launch({ args: [APP_DIR, `--user-data-dir=${userDataDir}`], cwd: APP_DIR });
    try {
      const page = await app.firstWindow();
      const card = page.getByTestId('repo-card').filter({ has: page.getByTestId('repo-name').getByText(REPO, { exact: true }) });
      const slot = card.getByTestId('plugin-card-slot');
      const views = page.getByRole('navigation', { name: 'Views' });
      const plugins = page.getByRole('region', { name: 'Plugins', exact: true });
      const pluginList = plugins.getByRole('list', { name: 'Plugins' });

      await expect(card).toHaveCount(1, { timeout: TIMEOUT });
      // The launch scan has finished.
      await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout: TIMEOUT });
      await expect(slot).toHaveCount(0);

      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      // A needs-review row opens in place on its review, and the list stays on screen.
      const unapproved = pluginList.getByRole('button', { name: /Needs review$/ });
      await unapproved.click();
      await expect(unapproved).toHaveAttribute('aria-expanded', 'true');
      await pluginList.getByRole('button', { name: 'Enable', exact: true }).click();
      // The row stays open, now on its details.
      const enabled = pluginList.getByRole('button', { name: /Enabled$/ });
      await expect(enabled).toHaveAttribute('aria-expanded', 'true');
      await expect(pluginList.getByTestId('plugin-details-status')).toHaveText('Enabled');
      await expect(plugins.getByRole('button', { name: /^Back/ })).toHaveCount(0);

      await views.getByRole('button', { name: 'Repos', exact: true }).click();
      await expect(slot).toContainText('Example', { timeout: TIMEOUT });

      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      // Settings stays mounted while hidden, so the row is still open. Close it and open it again.
      await enabled.click();
      await expect(enabled).toHaveAttribute('aria-expanded', 'false');
      await expect(pluginList.getByTestId('plugin-details-status')).toHaveCount(0);
      await enabled.click();
      await pluginList.getByRole('button', { name: 'Disable', exact: true }).click();
      // A disable keeps the row open.
      await expect(pluginList.getByTestId('plugin-details-status')).toHaveText('Disabled');

      await views.getByRole('button', { name: 'Repos', exact: true }).click();
      await expect(slot).toHaveCount(0);
      await expect(card).not.toContainText('Example');
    } finally {
      await app.close();
    }
  });
});
