// Opens a card's commit list in the built app. Checks that reduced motion
// zeroes the region's transition through the tokens alone (ADR-0019 clause 7),
// and that the open list pushes only the cards below it down by its own
// height (ADR-0019 clauses 5 and 6, ADR-0022 clause 1).

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { AHEAD_REPOS, buildAheadFixture } from './fixtures/buildFixtures';

const APP_DIR = path.resolve(__dirname, '..');

/** The 0.5px tolerance of ADR-0022 clause 1. */
const TOLERANCE = 0.5;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

let base: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  // realpath, because macOS temp folders sit behind a /var symlink.
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-disclosure-')));
  const root = path.join(base, 'repos');
  const configDir = path.join(base, 'config');
  const userDataDir = path.join(base, 'userData');
  mkdirSync(configDir);
  mkdirSync(userDataDir);
  buildAheadFixture(root, path.join(base, 'origins'), configDir);
  writeFileSync(path.join(userDataDir, 'settings.json'), JSON.stringify({ roots: [root] }));

  app = await _electron.launch({ args: [APP_DIR, `--user-data-dir=${userDataDir}`], cwd: APP_DIR });
  page = await app.firstWindow();
  const timeout = 30_000;
  await expect.poll(async () => (await page.getByTestId('repo-name').allTextContents()).sort(), { timeout }).toEqual([
    ...AHEAD_REPOS,
  ]);
  await expect(page.getByRole('status', { name: 'Loading details' })).toHaveCount(0, { timeout });
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout });
});

test.afterEach(async () => {
  await app?.close();
  rmSync(base, { recursive: true, force: true });
});

const transitionDuration = (region: Locator) => region.evaluate((element) => getComputedStyle(element).transitionDuration);

/**
 * Resolves once `region` itself ends its `grid-template-rows` transition, the
 * one the Disclosure stylesheet animates, or at once if it has no duration.
 * `transitionend` bubbles, so the listener ignores events from descendants
 * and for other properties.
 */
const heightTransitionEnd = (region: Locator) =>
  region.evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        if (parseFloat(getComputedStyle(element).transitionDuration) === 0) {
          resolve();
          return;
        }
        const onEnd = (event: Event) => {
          if (event.target !== element || (event as TransitionEvent).propertyName !== 'grid-template-rows') return;
          element.removeEventListener('transitionend', onEnd);
          resolve();
        };
        element.addEventListener('transitionend', onEnd);
      }),
  );

/** Clicks `trigger` and resolves once its region's height transition has ended. */
async function expand(trigger: Locator, region: Locator): Promise<void> {
  const ended = heightTransitionEnd(region);
  await trigger.click();
  await ended;
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(region.getByTestId('commit-list')).toBeVisible();
}

const box = async (locator: Locator): Promise<Box> => {
  const found = await locator.boundingBox();
  if (found === null) throw new Error('element is not visible');
  return found;
};

test('reduced motion zeroes the commit list transition, and no emulation keeps it', async () => {
  const card = page.getByTestId('repo-card').first();
  const trigger = card.getByTestId('ahead-commits-button');
  const region = card.getByTestId('ahead-commits');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expand(trigger, region);
  expect(await transitionDuration(region)).toBe('0s');

  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  // `null` drops the emulation. The host's own setting then applies, so the
  // test reads it and skips when Reduce motion is on.
  await page.emulateMedia({ reducedMotion: null });
  const hostReduces = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  test.skip(hostReduces, 'this machine has Reduce motion on, so the unemulated duration is 0s too');
  await expand(trigger, region);
  expect(parseFloat(await transitionDuration(region))).toBeGreaterThan(0);
});

// Each fake `transitionend` arrives while the region is still opening. A wait
// that took it would end with the content still clipped.
const strayEnds = [
  { from: 'a descendant', property: 'grid-template-rows', onChild: true },
  { from: 'the region', property: 'opacity', onChild: false },
] as const;

for (const { from, property, onChild } of strayEnds) {
  test(`the height wait ignores a ${property} transitionend from ${from}`, async () => {
    const hostReduces = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
    test.skip(hostReduces, 'this machine has Reduce motion on, so the region has no transition to wait for');
    const card = page.getByTestId('repo-card').first();
    const region = card.getByTestId('ahead-commits');

    const ended = heightTransitionEnd(region);
    await card.getByTestId('ahead-commits-button').click();
    await region.evaluate(
      (element, { property, onChild }) => {
        const target = onChild ? element.firstElementChild! : element;
        target.dispatchEvent(new TransitionEvent('transitionend', { bubbles: true, propertyName: property }));
      },
      { property, onChild },
    );
    await ended;

    const clipped = await region.evaluate((element) => {
      const content = element.firstElementChild!;
      return content.scrollHeight - content.clientHeight;
    });
    expect(clipped).toBeLessThanOrEqual(TOLERANCE);
  });
}

test('an open commit list in the second card moves only the cards below it, by its height', async () => {
  const cards = page.getByTestId('repo-card');
  await expect(cards).toHaveCount(AHEAD_REPOS.length);
  const before = await Promise.all((await cards.all()).map(box));

  const second = cards.nth(1);
  const region = second.getByTestId('ahead-commits');
  expect((await region.boundingBox())?.height ?? 0, 'a closed region has no height').toBe(0);
  await expand(second.getByTestId('ahead-commits-button'), region);

  const grown = (await box(region)).height;
  expect(grown).toBeGreaterThan(0);
  const after = await Promise.all((await cards.all()).map(box));

  for (const key of ['x', 'y', 'width', 'height'] as const) {
    expect(Math.abs(after[0]![key] - before[0]![key]), `first card ${key}`).toBeLessThanOrEqual(TOLERANCE);
  }
  expect(Math.abs(after[1]!.y - before[1]!.y), 'second card y').toBeLessThanOrEqual(TOLERANCE);
  expect(Math.abs(after[1]!.height - before[1]!.height - grown), 'second card height').toBeLessThanOrEqual(TOLERANCE);
  for (let i = 2; i < before.length; i++) {
    expect(Math.abs(after[i]!.y - before[i]!.y - grown), `card ${i + 1} y`).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs(after[i]!.height - before[i]!.height), `card ${i + 1} height`).toBeLessThanOrEqual(TOLERANCE);
  }
});
