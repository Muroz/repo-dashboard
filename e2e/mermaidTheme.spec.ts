// Opens the example plugin's t-2 and t-3 task pages and checks the
// walkthroughs' diagrams: the colour Chromium computes for every label in dark
// mode, the frame around the diagram, and, in both themes, that each actor or
// node label fits its shape and every label fits the SVG. The
// app's CSP blocks Mermaid's own `<style>`, so colours, fonts and the SVG's
// size come only from the attributes MermaidBlock sets. The tests reach the
// page only by clicking, with networking blocked (ADR-0061 clause 11).

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { buildPluginJobsFixture, launchPluginJobsApp, readNetLog, type PluginJobsFixture } from './fixtures/pluginJobsFixture';

const TIMEOUT = 30_000;

/** The names below are the ones `protocol/examples/example-plugin/plugin.mjs` declares and returns. */
const OVERVIEW = 'Example overview';
const ROW_TITLE = 'Write the release notes';
const TASK_TITLE = 'Task t-2';
// Message, note and actor labels of the t-2 diagram.
const LABELS = ['Author', 'Teammate', 'Send the draft', 'Reads each change', 'Comments', 'Final notes', 'Approved'];

test.describe("the t-2 task page's Mermaid diagram", () => {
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

  test('frames the diagram to its height and centres it', async () => {
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      const diagram = await openTaskDiagram(page);
      const box = await diagram.evaluate((svg) => {
        // A probe resolves the token to pixels, the same way the frame's padding does.
        const probe = document.createElement('div');
        probe.style.paddingTop = 'var(--space-panel)';
        document.body.append(probe);
        const panel = parseFloat(getComputedStyle(probe).paddingTop);
        probe.remove();
        const frame = svg.parentElement!.getBoundingClientRect();
        const drawn = svg.getBoundingClientRect();
        return {
          panel,
          frameHeight: frame.height,
          svgHeight: drawn.height,
          left: drawn.left - frame.left,
          right: frame.right - drawn.right,
        };
      });

      expect(box.panel).toBeGreaterThan(0);
      expect(box.svgHeight).toBeGreaterThan(0);
      expect(box.frameHeight).toBeLessThanOrEqual(box.svgHeight + 2 * box.panel + 2);
      expect(Math.abs(box.left - box.right)).toBeLessThanOrEqual(1);
      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });

  test('draws each actor label inside its own actor box', async () => {
    const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
    try {
      const diagram = await openTaskDiagram(page);
      const pairs = await diagram.evaluate((svg) =>
        [...svg.querySelectorAll('text.actor')].map((text) => {
          // Mermaid draws each actor box and its label in one group.
          const rect = text.parentElement!.querySelector('rect.actor');
          const box = (element: Element) => {
            const { left, top, right, bottom } = element.getBoundingClientRect();
            return { left, top, right, bottom };
          };
          return { label: text.textContent, text: box(text), rect: rect && box(rect) };
        }),
      );

      // Three actors, each drawn at the top and the bottom.
      expect(pairs.map((pair) => pair.label).sort()).toEqual([
        'Author',
        'Author',
        'Main (runs plugins)',
        'Main (runs plugins)',
        'Teammate',
        'Teammate',
      ]);
      for (const { label, text, rect } of pairs) {
        expect(rect, label!).not.toBeNull();
        expect(text.left, label!).toBeGreaterThanOrEqual(rect!.left);
        expect(text.top, label!).toBeGreaterThanOrEqual(rect!.top);
        expect(text.right, label!).toBeLessThanOrEqual(rect!.right);
        expect(text.bottom, label!).toBeLessThanOrEqual(rect!.bottom);
      }
      expect(networkUrls).toEqual([]);
    } finally {
      await app.close();
    }
    expect(readNetLog(fixture)).toEqual([]);
  });
});

// Each walkthrough diagram: the overview row that opens it, its page title,
// the SVG's role description, and how to find each label and its shape.
const DIAGRAMS = [
  {
    name: 'the t-2 sequence diagram',
    row: ROW_TITLE,
    title: TASK_TITLE,
    role: 'sequence',
    // Mermaid draws each actor box and its label in one group.
    label: 'text.actor',
    shape: 'rect.actor',
    count: 6,
  },
  {
    name: 'the t-3 flowchart',
    row: 'Tidy the build script',
    title: 'Task t-3',
    role: 'flowchart-v2',
    // Each node group holds its shape, marked `label-container`, and its label.
    label: 'g.node text',
    shape: '.label-container',
    count: 5,
  },
] as const;

for (const scheme of ['light', 'dark'] as const) {
  for (const diagramCase of DIAGRAMS) {
    test.describe(`${diagramCase.name} in the ${scheme} theme`, () => {
      let base: string;
      let fixture: PluginJobsFixture;

      test.beforeEach(async () => {
        base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-mermaid-fit-')));
        fixture = await buildPluginJobsFixture(base);
      });

      test.afterEach(() => {
        rmSync(base, { recursive: true, force: true });
      });

      test('keeps every label inside its shape and the SVG, and frames the content box', async () => {
        const { app, page, networkUrls } = await launchPluginJobsApp(fixture, path.join(base, 'home'));
        try {
          await page.emulateMedia({ colorScheme: scheme });
          const diagram = await openTaskDiagram(page, diagramCase);
          const drawn = await diagram.evaluate(
            (svg, { label, shape }) => {
              const box = (element: Element) => {
                const { left, top, right, bottom } = element.getBoundingClientRect();
                return { left, top, right, bottom };
              };
              const probe = document.createElement('div');
              probe.style.paddingTop = 'var(--space-panel)';
              document.body.append(probe);
              const panel = parseFloat(getComputedStyle(probe).paddingTop);
              probe.remove();
              return {
                pairs: [...svg.querySelectorAll(label)].map((text) => {
                  const group = text.closest('g.node') ?? text.parentElement!;
                  const own = group.querySelector(shape);
                  return { label: text.textContent, text: box(text), shape: own && box(own) };
                }),
                texts: [...svg.querySelectorAll('text')].map((text) => ({ label: text.textContent, rect: box(text) })),
                svg: box(svg),
                contentHeight: (svg as unknown as SVGSVGElement).getBBox().height,
                frameHeight: svg.parentElement!.getBoundingClientRect().height,
                panel,
                hasStyle: svg.querySelector('style') !== null || svg.querySelector('[style]') !== null || svg.hasAttribute('style'),
              };
            },
            { label: diagramCase.label, shape: diagramCase.shape },
          );

          expect(drawn.pairs).toHaveLength(diagramCase.count);
          for (const { label, text, shape } of drawn.pairs) {
            expect(shape, label!).not.toBeNull();
            expect(text.left, label!).toBeGreaterThanOrEqual(shape!.left);
            expect(text.top, label!).toBeGreaterThanOrEqual(shape!.top);
            expect(text.right, label!).toBeLessThanOrEqual(shape!.right);
            expect(text.bottom, label!).toBeLessThanOrEqual(shape!.bottom);
          }
          expect(drawn.texts.length).toBeGreaterThanOrEqual(diagramCase.count);
          for (const { label, rect } of drawn.texts) {
            expect(rect.left, label!).toBeGreaterThanOrEqual(drawn.svg.left);
            expect(rect.top, label!).toBeGreaterThanOrEqual(drawn.svg.top);
            expect(rect.right, label!).toBeLessThanOrEqual(drawn.svg.right);
            expect(rect.bottom, label!).toBeLessThanOrEqual(drawn.svg.bottom);
          }
          expect(drawn.panel).toBeGreaterThan(0);
          expect(drawn.contentHeight).toBeGreaterThan(0);
          expect(drawn.frameHeight).toBeLessThanOrEqual(drawn.contentHeight + 2 * drawn.panel + 4);
          expect(drawn.hasStyle).toBe(false);
          expect(networkUrls).toEqual([]);
        } finally {
          await app.close();
        }
        expect(readNetLog(fixture)).toEqual([]);
      });
    });
  }
}

/** Opens a task page by clicks and returns its drawn diagram, the t-2 sequence diagram by default. */
async function openTaskDiagram(page: Page, diagramCase: { row: string; title: string; role: string } = DIAGRAMS[0]) {
  await page.getByRole('navigation', { name: 'Plugin pages' }).getByRole('button', { name: OVERVIEW, exact: true }).click({ timeout: TIMEOUT });
  const overview = page.getByRole('region', { name: OVERVIEW, exact: true });
  await overview.getByRole('button', { name: new RegExp(`^${diagramCase.row}`) }).click({ timeout: TIMEOUT });

  const diagram = page
    .getByRole('region', { name: diagramCase.title, exact: true })
    .locator(`svg[aria-roledescription="${diagramCase.role}"]`);
  await expect(diagram).toBeVisible({ timeout: TIMEOUT });
  return diagram;
}
