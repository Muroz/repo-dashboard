// Launches the built app with the example plugin enabled and checks that a
// repo whose top folder holds `.flows.yaml` shows the plugin's badge in its
// card slot. The renderer fills its plugin store from `plugins:contributions`
// and the card results the launch scan streams (ADR-0049 clause 9). The app's
// e2e tests run against the example plugin only (ADR-0046 clause 10).

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { buildTypedRepos, writeExamplePluginSettings } from './fixtures/buildFixtures';

const APP_DIR = path.resolve(__dirname, '..');
const REPO = 'flows-repo';

test.describe('plugin card slot', () => {
  let base: string;

  test.beforeEach(() => {
    // realpath, because macOS temp folders sit behind a /var symlink.
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-plugin-slot-')));
  });

  test.afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  test("shows the example plugin's badge in the card of a repo with .flows.yaml", async () => {
    const root = path.join(base, 'repos');
    const configDir = path.join(base, 'config');
    const userDataDir = path.join(base, 'userData');
    mkdirSync(configDir);
    mkdirSync(userDataDir);
    buildTypedRepos(root, configDir, { [REPO]: ['.flows.yaml'] });
    await writeExamplePluginSettings(userDataDir, { roots: [root] });

    const app = await _electron.launch({ args: [APP_DIR, `--user-data-dir=${userDataDir}`], cwd: APP_DIR });
    try {
      const page = await app.firstWindow();
      const timeout = 30_000;
      const card = page.getByTestId('repo-card').filter({ has: page.getByTestId('repo-name').getByText(REPO, { exact: true }) });
      await expect(card).toHaveCount(1, { timeout });
      await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout });
      await expect(card.locator('[data-testid="plugin-card-slot"]')).toContainText('Example', { timeout });
    } finally {
      await app.close();
    }
  });
});
