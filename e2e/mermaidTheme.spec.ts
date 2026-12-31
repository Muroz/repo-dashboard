// Opens the example plugin's t-2 task page in dark mode and checks the colour
// Chromium computes for every label of the walkthrough's sequence diagram. The
// app's CSP blocks Mermaid's own `<style>`, so these colours come only from
// the `fill` attributes MermaidBlock sets. The test reaches the page only by
// clicking, with networking blocked (ADR-0061 clause 11).

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { buildPluginJobsFixture, launchPluginJobsApp, readNetLog, type PluginJobsFixture } from './fixtures/pluginJobsFixture';

const TIMEOUT = 30_000;

/** The names below are the ones `protocol/examples/example-plugin/plugin.mjs` declares and returns. */
const OVERVIEW = 'Example overview';
const ROW_TITLE = 'Write the release notes';
const TASK_TITLE = 'Task t-2';
// Message, note and actor labels of the t-2 diagram.
const LABELS = ['Author', 'Teammate', 'Send the draft', 'Reads each change', 'Comments', 'Final notes', 'Approved'];

test.describe('a Mermaid diagram in dark mode', () => {
  let base: string;
  let fixture: PluginJobsFixture;

  test.beforeEach(async () => {
    // realpath, because macOS temp folders sit behind a /var symlink.
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-mermaid-theme-')));
    fixture = await buildPluginJobsFixture(base);
  });

  test.afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  test('draws every label in the --color-text of the dark theme', async () => {
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      await page.emulateMedia({ colorScheme: 'dark' });
      expect(await page.evaluate(() => window.matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);

      await page.getByRole('navigation', { name: 'Plugin pages' }).getByRole('button', { name: OVERVIEW, exact: true }).click({ timeout: TIMEOUT });
      const overview = page.getByRole('region', { name: OVERVIEW, exact: true });
      await overview.getByRole('button', { name: new RegExp(`^${ROW_TITLE}`) }).click({ timeout: TIMEOUT });

      const taskPage = page.getByRole('region', { name: TASK_TITLE, exact: true });
      const diagram = taskPage.locator('svg[aria-roledescription="sequence"]');
      await expect(diagram).toBeVisible({ timeout: TIMEOUT });
      for (const label of LABELS) await expect(diagram.locator('text', { hasText: label }).first()).toBeVisible();

      const colours = await diagram.evaluate((svg) => {
        // A probe resolves the token to the same `rgb()` form `fill` computes to.
        const probe = document.createElement('div');
        probe.style.color = 'var(--color-text)';
        document.body.append(probe);
        const token = getComputedStyle(probe).color;
        probe.remove();
        const parts = [...svg.querySelectorAll('text, tspan')];
        return {
          token,
          fills: parts.map((part) => getComputedStyle(part).fill),
          hasStyle: svg.querySelector('style') !== null || svg.querySelector('[style]') !== null,
        };
      });

      // The dark theme's --color-text is a light colour, so black (Chromium's default fill) fails.
      expect(colours.token).not.toBe('rgb(0, 0, 0)');
      expect(colours.fills.length).toBeGreaterThanOrEqual(LABELS.length);
      expect(new Set(colours.fills)).toEqual(new Set([colours.token]));
      expect(colours.hasStyle).toBe(false);

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });
});
