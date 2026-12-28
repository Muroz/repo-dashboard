// Builds and launches what the plugin job e2e cases need: one committed repo
// whose top folder holds `example-jobs.marker`, the file the `when` rule of the
// example plugin's jobs card names, and settings with the example plugin
// approved and enabled at protocol version 1 (ADR-0055 clauses 9 and 10). The
// app launches with networking blocked (ADR-0002) and its request log on, so a
// case can check that nothing reached the network.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { _electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { E2E_HIDDEN_WINDOW } from '../../src/main/e2eLog';
import { blockNetwork } from '../blockNetwork';
import { buildTypedRepos, writeExamplePluginSettings } from './buildFixtures';

const APP_DIR = path.resolve(__dirname, '../..');

/** The repo the fixture builds. */
export const JOBS_REPO = 'jobs-repo';

/** The file the example plugin's `example-jobs-card` contribution looks for. */
export const JOBS_MARKER = 'example-jobs.marker';

export interface PluginJobsFixture {
  userDataDir: string;
  /** The request log the app writes for blocked requests, named by `E2E_NET_LOG`. */
  netLog: string;
  /**
   * The example plugin's job state folder, named by `EXAMPLE_PLUGIN_STATE_DIR`.
   * It sits outside `HOME`, so a relaunch with a new `HOME` sees the same jobs.
   */
  stateDir: string;
  /** The realpath of `JOBS_REPO`. */
  repoDir: string;
}

/**
 * Builds the fixture under `base`, a new empty folder the caller made and
 * removes. Pass the realpath, because the app lists repos by realpath.
 */
export async function buildPluginJobsFixture(base: string): Promise<PluginJobsFixture> {
  const root = path.join(base, 'repos');
  const configDir = path.join(base, 'config');
  const userDataDir = path.join(base, 'userData');
  mkdirSync(configDir);
  mkdirSync(userDataDir);
  buildTypedRepos(root, configDir, { [JOBS_REPO]: [JOBS_MARKER] });
  await writeExamplePluginSettings(userDataDir, { roots: [root] });
  return {
    userDataDir,
    netLog: path.join(base, 'net.jsonl'),
    stateDir: path.join(base, 'plugin-state'),
    repoDir: path.join(root, JOBS_REPO),
  };
}

export interface LaunchedApp {
  app: ElectronApplication;
  page: Page;
  /** Every http, https and WebSocket URL the app's pages asked for. */
  networkUrls: string[];
}

/**
 * Launches the built app on the fixture with networking blocked. `HOME`
 * points at `homeDir`, a new folder that `blockNetwork` makes, so the app's
 * git reads no real user config. `blockNetwork` creates `homeDir` with a
 * `mkdirSync` that fails when the folder exists, so a relaunch needs another
 * `homeDir`.
 *
 * `timeScale` makes the sample job run that many times slower, through the
 * plugin's `EXAMPLE_PLUGIN_TIME_SCALE`. Pass it when a case must reach the job
 * page before the job's decision, which by default comes about 2 seconds after
 * the start.
 */
export async function launchPluginJobsApp(fixture: PluginJobsFixture, homeDir: string, timeScale?: number): Promise<LaunchedApp> {
  const blocked = blockNetwork(homeDir);
  const { EXAMPLE_PLUGIN_TIME_SCALE: _scale, EXAMPLE_PLUGIN_STATE_DIR: _state, ...inherited } = process.env;
  const app = await _electron.launch({
    args: [APP_DIR, `--user-data-dir=${fixture.userDataDir}`, ...blocked.args],
    cwd: APP_DIR,
    env: {
      ...inherited,
      // Already in `inherited`. Named so `test/unit/e2eLaunchEnv.test.ts` can
      // see that this launch keeps it. The app treats `''` like unset.
      [E2E_HIDDEN_WINDOW]: process.env[E2E_HIDDEN_WINDOW] ?? '',
      E2E_NET_LOG: fixture.netLog,
      EXAMPLE_PLUGIN_STATE_DIR: fixture.stateDir,
      ...blocked.env,
      ...(timeScale === undefined ? {} : { EXAMPLE_PLUGIN_TIME_SCALE: String(timeScale) }),
    },
  });
  const networkUrls: string[] = [];
  const collect = (url: string): void => {
    if (/^(?:https?|wss?):/i.test(url)) networkUrls.push(url);
  };
  // Attached before `firstWindow`, so it sees the page load.
  app.context().on('request', (request) => collect(request.url()));
  app.on('window', (page) => page.on('websocket', (socket) => collect(socket.url())));
  const page = await app.firstWindow();
  page.on('websocket', (socket) => collect(socket.url()));
  return { app, page, networkUrls };
}

/** The lines of the request log; the app writes one for each request it blocks. */
export function readNetLog(fixture: PluginJobsFixture): unknown[] {
  if (!existsSync(fixture.netLog)) return [];
  return readFileSync(fixture.netLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}

/** The card of `JOBS_REPO`. */
export function jobsCard(page: Page): Locator {
  return page.getByTestId('repo-card').filter({ has: page.getByTestId('repo-name').getByText(JOBS_REPO, { exact: true }) });
}

/** The card slot of `JOBS_REPO`. */
export function jobsSlot(page: Page): Locator {
  return jobsCard(page).getByTestId('plugin-card-slot');
}

/** The "Jobs (N)" control of `JOBS_REPO`'s card, outside its slot. */
export function jobsControl(page: Page): Locator {
  return jobsCard(page).getByTestId('repo-jobs');
}

/** Waits until the scan has ended and the slot shows the example plugin's jobs card. */
export async function waitForJobsCard(page: Page, timeout = 30_000): Promise<void> {
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout });
  await expect(jobsSlot(page).getByText('Example jobs', { exact: true })).toBeVisible({ timeout });
}

/**
 * How long a case waits for the sample job to reach a step, such as its
 * decision or its end, which the app learns only from a poll. Until the
 * renderer reports the job as shown, the poller waits `HIDDEN_POLL_MS`
 * (15 seconds) between polls, and each poll spawns the plugin. A slow machine
 * stretches both, so the budget is well above one hidden interval.
 */
export const JOB_STEP_TIMEOUT = 60_000;

/** The label the user types in the sample job's input form. */
export const SAMPLE_LABEL = 'demo';

/**
 * The text of the sample action's confirmation, as the plugin's `describe`
 * declares it in `protocol/examples/example-plugin/plugin.mjs`.
 */
export const SAMPLE_CONFIRM = 'Start the sample job? It runs offline for about 2 seconds, then asks how to finish.';

/**
 * Presses the card's Run sample action, checks the confirmation and then the
 * input form, fills the label and runs the job. The run opens the job's page
 * at once (ADR-0062 clause 10). The helper checks that page, then presses the
 * Repos part of its breadcrumb, so the calling test resumes in the Repos view. The dialog stays open
 * with an error card when main refuses the run, and the helper then fails.
 */
export async function startSampleJob(page: Page): Promise<void> {
  await jobsSlot(page).getByRole('button', { name: 'Run sample', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Run sample job' });
  await expect(dialog.getByText(SAMPLE_CONFIRM, { exact: true })).toBeVisible();
  await expect(dialog.getByRole('group', { name: 'Action input' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();

  const form = dialog.getByRole('group', { name: 'Action input' });
  await expect(form).toBeVisible();
  await expect(dialog.getByText(SAMPLE_CONFIRM, { exact: true })).toHaveCount(0);
  const label = form.getByLabel('Label', { exact: true });
  await label.fill(SAMPLE_LABEL);
  // The text field hands its value to the form on blur.
  await label.blur();
  await dialog.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });

  const job = page.getByRole('region', { name: 'Run sample job', exact: true });
  await expect(job).toBeVisible();
  await job.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button', { name: 'Repos', exact: true }).click();
  await expect(jobsSlot(page)).toBeVisible();
}

/** The badge text the slot shows while the sample job waits at its decision. */
export const WAITING_TEXT = 'Run sample job waits at Finish the sample job';
