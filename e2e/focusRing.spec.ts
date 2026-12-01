// Tabs from the top of the page through the header, the list toolbar and the
// first card's controls, and checks that every focused element draws the
// `--focus-ring-*` ring (ADR-0017 clause 7). test/unit/controlFocusRing.test.tsx
// covers the controls this walk does not reach.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { AHEAD_REPOS, buildAheadFixture } from './fixtures/buildFixtures';

const APP_DIR = path.resolve(__dirname, '..');

/** More Tab presses than the page has stops before the first card's note button. */
const MAX_TABS = 80;

/**
 * Stops on the walk that a later task restyles with the Legend and dialogs,
 * so this test does not check their ring yet.
 */
const OUT_OF_SCOPE = ['button Legend'];

interface Stop {
  name: string;
  outlineStyle: string;
  outlineWidth: string;
  outlineColor: string;
  /** The first card's note button, where the walk ends. */
  last: boolean;
}

let base: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  // realpath, because macOS temp folders sit behind a /var symlink.
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-focus-')));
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

/** The focused element's name and outline, read after a Tab press. */
const readStop = (firstCardNote: string) =>
  page.evaluate((noteLabel) => {
    const element = document.activeElement as HTMLElement | null;
    if (element === null || element === document.body) return null;
    const style = getComputedStyle(element);
    const type = element instanceof HTMLInputElement ? `[${element.type}]` : '';
    const label = element.getAttribute('aria-label') ?? (element.textContent ?? '').trim();
    return {
      name: `${element.tagName.toLowerCase()}${type} ${label}`,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
      last: element.getAttribute('aria-label') === noteLabel,
    };
  }, firstCardNote);

/** The computed outline of a probe drawn from the `--focus-ring-*` tokens. */
const tokenRing = () =>
  page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.outline = 'var(--focus-ring-width) solid var(--focus-ring-color)';
    document.body.append(probe);
    const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(probe);
    probe.remove();
    return { outlineStyle, outlineWidth, outlineColor };
  });

test('every control from the toolbar to the first card note button shows a focus ring', async () => {
  const firstName = (await page.getByTestId('repo-name').first().textContent()) ?? '';
  const noteLabel = `Add note for ${firstName}`;
  await expect(page.getByRole('button', { name: noteLabel })).toBeVisible();

  // Start before the first stop on the page.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  const stops: Stop[] = [];
  for (let i = 0; i < MAX_TABS; i++) {
    await page.keyboard.press('Tab');
    const stop = await readStop(noteLabel);
    if (stop === null) continue;
    stops.push(stop);
    if (stop.last) break;
  }

  expect(stops.at(-1)?.last, `reached ${noteLabel}; stops: ${stops.map((s) => s.name).join(', ')}`).toBe(true);

  // The walk covered the toolbar and the first card's actions.
  const names = stops.map((stop) => stop.name);
  for (const expected of [
    'button Refresh',
    'input[search] Search repos',
    'input[checkbox]',
    'button Node',
    'button Go',
    'select',
    `button Open ${firstName} in VS Code`,
    `button Reveal ${firstName} in Finder`,
    `button Open ${firstName} in Terminal`,
    'button Commits ahead of',
  ]) {
    expect(names.some((name) => name.startsWith(expected)), `${expected} in ${names.join(' | ')}`).toBe(true);
  }

  // Chromium's own focus outline is `auto` in its own colour, so matching the
  // tokens proves the app's ring, not the browser default.
  const ring = await tokenRing();
  expect(ring.outlineStyle).toBe('solid');
  const wrong = stops.filter(
    (stop) =>
      !OUT_OF_SCOPE.includes(stop.name) &&
      (stop.outlineStyle !== ring.outlineStyle ||
      stop.outlineColor !== ring.outlineColor ||
      stop.outlineWidth !== ring.outlineWidth),
  );
  for (const name of OUT_OF_SCOPE) expect(names).toContain(name);
  expect(wrong.map((stop) => `${stop.name}: ${stop.outlineStyle} ${stop.outlineWidth} ${stop.outlineColor}`)).toEqual([]);
});
