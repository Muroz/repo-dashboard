// Opens a row of the example plugin's Tasks list, checks the `task` page it
// opens with input, goes back through the breadcrumb and opens the row again
// (ADR-0068 clause 11, ADR-0069 clauses 1 and 2). The Tasks list sits on
// the plugin's `Example overview` nav page, which takes no repo, so the
// breadcrumb reads that page, then the task page's title. The `task` page
// declares `inputs`, so the header shows no nav entry for it. Every step is a page
// click with networking blocked. Cmd+[, the mouse back button and the back
// swipe have emulated-event unit tests instead. A second case checks that the
// task page's `PageHeader` title has the same computed font size as the Jobs
// view's title, and that a long title stays on one line, cut with an ellipsis.
// A third checks that the task page draws its files paragraph
// with unbroken inline code and no emphasis from the underscores in paths and
// names.

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { buildPluginJobsFixture, launchPluginJobsApp, readNetLog, type PluginJobsFixture } from './fixtures/pluginJobsFixture';

const TIMEOUT = 30_000;

/** The names below are the ones `protocol/examples/example-plugin/plugin.mjs` declares and returns. */
const OVERVIEW = 'Example overview';
const ROW_TITLE = 'Fix the login bug';
const ROW_ID = 't-1';
// `pageTitle` takes the heading of the `task` view's document.
const TASK_TITLE = `Task ${ROW_ID}`;
// The first step of that task's walkthrough.
const FIRST_STEP = 'Reproduce the bug with a new test account';
// The `task` nav page's describe title. It declares `inputs`, so the header gives it no entry.
const TASK_PAGE_TITLE = 'Example task';

test.describe('a plugin page opened with input', () => {
  let base: string;
  let fixture: PluginJobsFixture;

  test.beforeEach(async () => {
    // realpath, because macOS temp folders sit behind a /var symlink.
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-page-input-')));
    fixture = await buildPluginJobsFixture(base);
  });

  test.afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  test('opens from a list row, returns through the breadcrumb and opens again with the same title', async () => {
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      const pluginNav = page.getByRole('navigation', { name: 'Plugin pages' });
      const expectNoTaskEntry = async () => {
        await expect(pluginNav.getByRole('button')).toHaveText([OVERVIEW]);
        await expect(pluginNav.getByRole('button', { name: TASK_PAGE_TITLE })).toHaveCount(0);
      };
      await pluginNav.getByRole('button', { name: OVERVIEW, exact: true }).click({ timeout: TIMEOUT });
      await expectNoTaskEntry();
      const overview = page.getByRole('region', { name: OVERVIEW, exact: true });
      // A row with a target is one button holding its title and detail (ADR-0068 clause 3).
      const row = overview.getByRole('button', { name: new RegExp(`^${ROW_TITLE}`) });
      await row.click({ timeout: TIMEOUT });

      const taskPage = page.getByRole('region', { name: TASK_TITLE, exact: true });
      const breadcrumb = taskPage.getByRole('navigation', { name: 'Breadcrumb' });
      const crumbs = breadcrumb.getByRole('button');
      const items = breadcrumb.getByRole('listitem');
      // The overview crumb comes first and the page title is the last crumb.
      const expectTaskBreadcrumb = async () => {
        await expect(items).toHaveCount(2);
        await expect(items.first().getByRole('button')).toHaveText(OVERVIEW);
        await expect(items.last().locator('[aria-current="page"]')).toHaveText(TASK_TITLE);
        await expect(crumbs).toHaveText([OVERVIEW]);
      };
      await expect(taskPage).toBeVisible({ timeout: TIMEOUT });
      await expectTaskBreadcrumb();
      // The page draws the walkthrough document: its heading and its first step.
      await expect(taskPage.getByRole('heading', { name: TASK_TITLE, exact: true })).toBeVisible();
      await expect(taskPage.getByRole('listitem').filter({ hasText: FIRST_STEP })).toBeVisible();
      await expectNoTaskEntry();
      await expect(overview).toBeHidden();
      // The page has no in-page Back button. You go back with system back
      // navigation or the breadcrumb (ADR-0069 clause 1).
      await expect(page.getByRole('button', { name: /^Back\b/ })).toHaveCount(0);

      // An earlier crumb returns to the page the row was on, as it was (ADR-0069 clause 2).
      await crumbs.filter({ hasText: OVERVIEW }).click();
      await expect(overview).toBeVisible();
      await expect(row).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveCount(0);
      await expect(taskPage).toHaveCount(0);

      // Opening the same row again shows the same title as the last crumb.
      await row.click();
      await expect(taskPage).toBeVisible({ timeout: TIMEOUT });
      await expectTaskBreadcrumb();

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });

  test('draws the task page title in a PageHeader at the same font size as the Jobs view title, and its heading once', async () => {
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      const fontSize = (locator: ReturnType<typeof page.getByTestId>) =>
        locator.evaluate((element) => getComputedStyle(element).fontSize);
      const pluginNav = page.getByRole('navigation', { name: 'Plugin pages' });
      await pluginNav.getByRole('button', { name: OVERVIEW, exact: true }).click({ timeout: TIMEOUT });
      const overview = page.getByRole('region', { name: OVERVIEW, exact: true });
      await overview.getByRole('button', { name: new RegExp(`^${ROW_TITLE}`) }).click({ timeout: TIMEOUT });

      const taskPage = page.getByRole('region', { name: TASK_TITLE, exact: true });
      await expect(taskPage).toBeVisible({ timeout: TIMEOUT });
      const taskTitle = taskPage.getByTestId('page-header-title');
      await expect(taskTitle).toHaveText(TASK_TITLE);
      // The document's leading heading repeats the title, so the page draws the title once.
      await expect(taskPage.getByRole('heading', { name: TASK_TITLE, exact: true })).toHaveCount(1);
      const taskSize = await fontSize(taskTitle);

      // The example plugin's titles are short, so the check swaps a long one
      // into the title's own text node. It then stays one line high and cuts
      // off with an ellipsis (ADR-0069 clause 4).
      const oneLine = await taskTitle.evaluate((element) => {
        const before = element.getBoundingClientRect().height;
        element.firstChild!.textContent = 'A task title long enough to run past the window '.repeat(12);
        const style = getComputedStyle(element);
        return {
          whiteSpace: style.whiteSpace,
          textOverflow: style.textOverflow,
          overflowX: style.overflowX,
          sameHeight: element.getBoundingClientRect().height === before,
          cut: element.scrollWidth > element.clientWidth,
        };
      });
      expect(oneLine).toEqual({ whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflowX: 'hidden', sameHeight: true, cut: true });

      await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Jobs', exact: true }).click();
      const jobsTitle = page.getByRole('region', { name: 'Jobs', exact: true }).getByTestId('page-header-title');
      await expect(jobsTitle).toHaveText('Jobs', { timeout: TIMEOUT });
      expect(await fontSize(jobsTitle)).toBe(taskSize);

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });

  test('keeps inline code on one line and draws underscores in paths and names as text', async () => {
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      const pluginNav = page.getByRole('navigation', { name: 'Plugin pages' });
      await pluginNav.getByRole('button', { name: OVERVIEW, exact: true }).click({ timeout: TIMEOUT });
      const overview = page.getByRole('region', { name: OVERVIEW, exact: true });
      await overview.getByRole('button', { name: new RegExp(`^${ROW_TITLE}`) }).click({ timeout: TIMEOUT });

      const taskPage = page.getByRole('region', { name: TASK_TITLE, exact: true });
      await expect(taskPage).toBeVisible({ timeout: TIMEOUT });
      const code = taskPage.locator('code').filter({ hasText: /^src\/main\/__tests__\/$/ });
      await expect(code).toHaveCount(1);
      const layout = await code.evaluate((element) => ({
        whiteSpace: getComputedStyle(element).whiteSpace,
        rects: element.getClientRects().length,
      }));
      expect(layout).toEqual({ whiteSpace: 'nowrap', rects: 1 });
      const paragraph = code.locator('xpath=parent::p');
      await expect(paragraph).toHaveText('Files: src/main/__tests__/, src/renderer/__tests__/ and snake_case_name.');
      await expect(paragraph.locator('strong, em')).toHaveCount(0);

      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });
});
