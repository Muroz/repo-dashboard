// Drives the example plugin's offline sample job from a repo card, with
// networking blocked: once through its decision, once through a cancel while
// it runs and once through a cancel at its decision (ADR-0055 clause 10). The job runs for about 2 seconds, then waits at a
// decision whose options are Merge, Revise (which needs notes) and Discard.
// Two cases follow a job to its end: one checks that the repo card shows the
// plugin's fresh result with no Refresh, and one answers the job after the app
// restarts. One more case approves the plugin on the Settings review screen and
// runs its no-repo sample job from the Jobs page in the same session.
// Main polls a job's events once a second while the job is on screen
// (ADR-0057 clause 9), so each step waits on what the page shows, never on a
// fixed sleep.

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  JOB_STEP_TIMEOUT,
  SAMPLE_LABEL,
  WAITING_TEXT,
  buildPluginJobsFixture,
  jobsSlot,
  launchPluginJobsApp,
  readNetLog,
  startSampleJob,
  waitForJobsCard,
  type PluginJobsFixture,
} from './fixtures/pluginJobsFixture';

const TIMEOUT = JOB_STEP_TIMEOUT;

/** The job's page, a section named after the action that started the job. */
const jobPage = (page: Page) => page.getByRole('region', { name: 'Run sample job', exact: true });

test.describe('plugin jobs', () => {
  let base: string;
  let fixture: PluginJobsFixture;

  test.beforeEach(async () => {
    // realpath, because macOS temp folders sit behind a /var symlink.
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-plugin-jobs-')));
    fixture = await buildPluginJobsFixture(base);
  });

  test.afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  test('the sample job runs from the card, waits at its decision and finishes on Merge', async () => {
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      await waitForJobsCard(page);
      // ADR-0058 clause 4: the confirmation, then the form, then the run.
      await startSampleJob(page);

      // ADR-0058 clause 12: the waiting job takes the slot as a warning badge.
      const waiting = jobsSlot(page).getByTestId('waiting-job');
      await expect(waiting).toContainText('waits at', { timeout: TIMEOUT });
      await expect(waiting).toContainText(WAITING_TEXT);
      await waiting.getByRole('button', { name: `Open ${WAITING_TEXT}`, exact: true }).click();

      const job = jobPage(page);
      const decision = job.getByRole('region', { name: 'Finish the sample job', exact: true });
      await expect(decision).toBeVisible();
      const option = (label: string) => decision.getByRole('button', { name: label, exact: true });
      const notes = decision.getByLabel('Notes', { exact: true });

      // ADR-0058 clause 6: Revise needs notes, and blank notes count as empty.
      await expect(option('Merge')).toBeEnabled();
      await expect(option('Revise')).toBeDisabled();
      await notes.fill('   ');
      await expect(option('Revise')).toBeDisabled();
      await notes.fill('one more pass');
      await expect(option('Revise')).toBeEnabled();
      await notes.fill('');
      await expect(option('Revise')).toBeDisabled();

      // ADR-0064 clause 5: a successful answer removes the question panel.
      await option('Merge').click();
      await expect(job.getByRole('region', { name: 'Waiting for your answer', exact: true })).toHaveCount(0, { timeout: TIMEOUT });

      const outcome = job.getByRole('region', { name: 'Result', exact: true });
      await expect(outcome.locator(':scope > p')).toHaveText(['Done', `Merged "${SAMPLE_LABEL}".`], { timeout: TIMEOUT });
      // History comes last on the page.
      expect(await job.evaluate((section) => section.lastElementChild?.querySelector('[aria-label="History"]') !== null)).toBe(true);

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });

  test('a cancelled sample job shows Cancelling… and ends as cancelled in the repo job list', async () => {
    // Five times slower, the job reaches its decision after about 10 seconds,
    // so Cancel always lands while the job still runs.
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'), 5);
    try {
      await waitForJobsCard(page);
      await startSampleJob(page);

      // The run's record gives the card its Jobs control.
      await jobsSlot(page).getByRole('button', { name: 'Jobs', exact: true }).click();
      const rows = page.getByTestId('job-row');
      await expect(rows).toHaveCount(1);
      await rows.getByRole('button').click();

      // ADR-0058 clause 8, on a job that still runs: its progress shows and it
      // has not reached its decision.
      const job = jobPage(page);
      await expect(job.getByLabel('Log', { exact: true })).toBeVisible();
      await expect(job.getByRole('region', { name: 'Finish the sample job', exact: true })).toHaveCount(0);
      await job.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(job.getByText('Cancel this job?', { exact: true })).toBeVisible();
      await job.getByRole('button', { name: 'Cancel job', exact: true }).click();
      await expect(job.getByRole('status').filter({ hasText: 'Cancelling…' })).toBeVisible();

      const outcome = job.getByRole('region', { name: 'Result', exact: true });
      await expect(outcome.locator(':scope > p')).toHaveText(['Cancelled', `Cancelled "${SAMPLE_LABEL}".`], { timeout: TIMEOUT });
      await expect(job.getByText('Cancelling…')).toHaveCount(0);

      // ADR-0058 clause 13: the repo's job list shows the job as finished. The
      // Jobs part of the job page's breadcrumb returns to it (ADR-0064 clause 7).
      await job.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button', { name: 'Jobs', exact: true }).click();
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText('Run sample job');
      await expect(rows).toContainText('Cancelled');
      // The cancelled job never waits, so the card shows no waiting badge. The
      // repo page has no Back control; its breadcrumb returns to Repos
      // (ADR-0064 clause 6).
      await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button', { name: 'Repos', exact: true }).click();
      await expect(jobsSlot(page).getByTestId('waiting-job')).toHaveCount(0);

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });

  test('a sample job cancelled at its decision ends as cancelled in the repo job list', async () => {
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      await waitForJobsCard(page);
      await startSampleJob(page);

      const waiting = jobsSlot(page).getByTestId('waiting-job');
      await expect(waiting).toContainText(WAITING_TEXT, { timeout: TIMEOUT });
      await waiting.getByRole('button', { name: `Open ${WAITING_TEXT}`, exact: true }).click();

      // ADR-0058 clause 8: the open decision of a waiting job offers Cancel
      // beside its options, with the same confirmation as the progress block.
      const job = jobPage(page);
      const decision = job.getByRole('region', { name: 'Finish the sample job', exact: true });
      await expect(decision.getByRole('button', { name: 'Merge', exact: true })).toBeEnabled();
      await decision.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(decision.getByText('Cancel this job?', { exact: true })).toBeVisible();

      // Confirms and measures in one step, before the next poll can finish the
      // job: Cancelling… takes Cancel's row, so the block keeps its height
      // (ADR-0019 clause 5).
      const step = await decision.evaluate(async (block) => {
        const height = () => block.getBoundingClientRect().height;
        const before = height();
        const confirm = [...block.querySelectorAll('button')].find((button) => button.textContent === 'Cancel job');
        confirm?.click();
        // React commits the click's update after the event, so wait for the
        // status to show, at most about 50 frames.
        for (let frame = 0; frame < 50 && block.querySelector('[role="status"]') === null; frame += 1) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        const options = [...block.querySelectorAll<HTMLButtonElement>('[aria-label="Options"] button')];
        return {
          before,
          after: height(),
          status: block.querySelector('[role="status"]')?.textContent ?? null,
          optionsDisabled: options.length > 0 && options.every((button) => button.disabled),
        };
      });
      expect(step).toEqual({ before: step.before, after: step.before, status: 'Cancelling…', optionsDisabled: true });

      const outcome = job.getByRole('region', { name: 'Result', exact: true });
      await expect(outcome.locator(':scope > p')).toHaveText(['Cancelled', `Cancelled "${SAMPLE_LABEL}".`], { timeout: TIMEOUT });

      // ADR-0058 clause 13: the repo's job list shows the job as cancelled.
      await job.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button', { name: 'Repos', exact: true }).click();
      await jobsSlot(page).getByRole('button', { name: 'Jobs', exact: true }).click();
      const rows = page.getByTestId('job-row');
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText('Run sample job');
      await expect(rows).toContainText('Cancelled');

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });

  test("a job that ends refreshes its repo card with the plugin's fresh result, with no Refresh", async () => {
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      await waitForJobsCard(page);
      await startSampleJob(page);
      const waiting = jobsSlot(page).getByTestId('waiting-job');
      await expect(waiting).toContainText(WAITING_TEXT, { timeout: TIMEOUT });

      // A setup job writes the file the plugin's first card looks for. The
      // example plugin never touches a repo, so the test writes it while the
      // job waits, before the job ends.
      writeFileSync(path.join(fixture.repoDir, '.flows.yaml'), '');

      await waiting.getByRole('button', { name: `Open ${WAITING_TEXT}`, exact: true }).click();
      const job = jobPage(page);
      await job.getByRole('region', { name: 'Finish the sample job', exact: true }).getByRole('button', { name: 'Merge', exact: true }).click();
      const outcome = job.getByRole('region', { name: 'Result', exact: true });
      await expect(outcome.locator(':scope > p')).toHaveText(['Done', `Merged "${SAMPLE_LABEL}".`], { timeout: TIMEOUT });
      await job.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button', { name: 'Repos', exact: true }).click();

      // ADR-0060: the job's end ran the plugin's card views for this repo with
      // its fresh names, so the `.flows.yaml` card now applies and its Example
      // badge, first in the plugin's describe, takes the slot.
      await expect(jobsSlot(page).getByText('Example', { exact: true })).toBeVisible({ timeout: TIMEOUT });
      await expect(jobsSlot(page).getByText('Example jobs', { exact: true })).toHaveCount(0);

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });

  test('a job answered after a restart ends as Done with its question removed', async () => {
    const first = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      await waitForJobsCard(first.page);
      await startSampleJob(first.page);
      await expect(jobsSlot(first.page).getByTestId('waiting-job')).toContainText(WAITING_TEXT, { timeout: TIMEOUT });
      expect(first.networkUrls).toEqual([]);
    } finally {
      await first.app.close();
    }

    // The same userData and plugin state, so the job is a waiting record that
    // main has never polled in this session.
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home-2'));
    try {
      // The scan's card result names the decision the job waits on.
      const waiting = jobsSlot(page).getByTestId('waiting-job');
      await expect(waiting).toContainText(WAITING_TEXT, { timeout: TIMEOUT });
      await waiting.getByRole('button', { name: `Open ${WAITING_TEXT}`, exact: true }).click();

      const job = jobPage(page);
      const decision = job.getByRole('region', { name: 'Finish the sample job', exact: true });
      const option = (label: string) => decision.getByRole('button', { name: label, exact: true });
      await option('Merge').click({ timeout: TIMEOUT });

      // The first poll reads from seq 0, so its batch holds the answered
      // decision and the events after it.
      const outcome = job.getByRole('region', { name: 'Result', exact: true });
      await expect(outcome.locator(':scope > p')).toHaveText(['Done', `Merged "${SAMPLE_LABEL}".`], { timeout: TIMEOUT });
      // The answer succeeded, so the question is gone rather than disabled.
      await expect(decision).toHaveCount(0);

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });

  test('a plugin approved on the review screen runs its sample job to done with no Refresh or relaunch', async () => {
    // The example plugin stored as just added: off and never reviewed.
    const settingsFile = path.join(fixture.userDataDir, 'settings.json');
    const settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as { plugins: { path: string; kind: string }[] };
    settings.plugins = settings.plugins.map(({ path: pluginPath, kind }) => ({ path: pluginPath, kind, enabled: false, approvedHashes: null }));
    writeFileSync(settingsFile, JSON.stringify(settings));

    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      const refresh = page.getByRole('button', { name: 'Refresh' });
      await expect(refresh).toBeEnabled({ timeout: TIMEOUT });
      const jobsNav = page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Jobs', exact: true });
      // The Jobs entry shows before any plugin is enabled (ADR-0064 clause 1).
      await expect(jobsNav).toHaveCount(1);

      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const plugins = page.getByRole('region', { name: 'Plugins', exact: true });
      // The row names the plugin from its manifest and opens its details.
      await plugins.getByRole('list', { name: 'Plugins' }).getByRole('button', { name: /Needs review$/ }).click();
      await plugins.getByRole('button', { name: 'Review', exact: true }).click();
      await plugins.getByRole('button', { name: 'Enable', exact: true }).click();
      await expect(plugins.getByRole('list', { name: 'Plugins' })).toContainText('Enabled');

      // The approved describe declares a no-repo action, so the Jobs view shows
      // a run button for it. The run opens the job's page at once (ADR-0062
      // clause 10).
      await jobsNav.click();
      const list = page.getByRole('region', { name: 'Jobs', exact: true });
      await list.getByRole('button', { name: 'Run sample job without a repo', exact: true }).click();

      const job = page.getByRole('region', { name: 'Run sample job without a repo', exact: true });
      await expect(job).toBeVisible({ timeout: TIMEOUT });
      const decision = job.getByRole('region', { name: 'Finish the sample job', exact: true });
      await decision.getByRole('button', { name: 'Merge', exact: true }).click({ timeout: TIMEOUT });
      const outcome = job.getByRole('region', { name: 'Result', exact: true });
      await expect(outcome.locator(':scope > p')).toHaveText(['Done', 'Merged "untitled".'], { timeout: TIMEOUT });

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });
});
