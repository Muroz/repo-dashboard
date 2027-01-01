// Shows that the text contrast check in `e2e/fixtures/contrast.ts` measures
// what it should. Each case replaces the launched app's body with a sample
// whose contrast ratio the case works out here, then runs the check.

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { MIN_TEXT_CONTRAST, expectTextContrast } from './fixtures/contrast';
import { buildPluginJobsFixture, launchPluginJobsApp, waitForJobsCard, type LaunchedApp } from './fixtures/pluginJobsFixture';

type Rgba = [number, number, number, number];

/** `top` drawn over the opaque `bottom`, as the page composites it. */
function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3];
  return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
}

function luminance([r, g, b]: Rgba): number {
  const linear = (channel: number): number => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** The WCAG 2.x contrast ratio of two opaque colours. */
function ratio(a: Rgba, b: Rgba): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The WCAG 2.x contrast ratio of `text` over the opaque `back`. */
function contrast(text: Rgba, back: Rgba): number {
  return ratio(over(text, back), back);
}

/** The opaque `inside` blended over `below` by an `opacity`. */
function fade(inside: Rgba, below: Rgba, opacity: number): Rgba {
  return over([inside[0], inside[1], inside[2], opacity], below);
}

const WHITE: Rgba = [255, 255, 255, 1];
const BLACK: Rgba = [0, 0, 0, 1];
const GREY_7: Rgba = [0x77, 0x77, 0x77, 1];
const GREY_8: Rgba = [0x88, 0x88, 0x88, 1];
const LOW_RATIO = contrast(GREY_7, GREY_8);

/** A low-contrast SVG label for a `#888` root. */
const SVG_LOW = '<svg width="200" height="40"><text x="4" y="24" fill="#777">SVG label</text></svg>';

/**
 * Replaces the body with `html` and sets the root element's background to
 * `root`. The app's own stylesheets stay, so this function clears the body's
 * background and class inline.
 *
 * The app's content security policy drops `style` attributes parsed from
 * markup but allows styles set through the CSSOM, so each sample element gets
 * its `style` attribute again through `style.cssText`.
 */
async function setSample(page: Page, html: string, root: string): Promise<void> {
  await page.evaluate(
    ({ html, root }) => {
      document.documentElement.style.background = root;
      document.body.className = '';
      document.body.style.background = 'transparent';
      document.body.innerHTML = `<div data-sample>${html}</div>`;
      for (const element of document.body.querySelectorAll<HTMLElement | SVGElement>('[style]')) {
        element.style.cssText = element.getAttribute('style') ?? '';
      }
    },
    { html, root },
  );
  await expect(page.locator('[data-sample]')).toBeAttached();
}

/** A low-contrast paragraph with `style` added, for a `#888` root. */
const lowText = (text: string, style = ''): string => `<p style="color:#777;${style}">${text}</p>`;

test.describe('the text contrast check', () => {
  let base: string;
  let launched: LaunchedApp;

  test.beforeAll(async () => {
    // realpath, because macOS temp folders sit behind a /var symlink.
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-contrast-')));
    launched = await launchPluginJobsApp(await buildPluginJobsFixture(base), path.join(base, 'home'));
    // Replace the body only after the scan and plugin cards have drawn, so no
    // late render writes into it.
    await waitForJobsCard(launched.page);
  });

  test.afterAll(async () => {
    await launched?.app.close();
    rmSync(base, { recursive: true, force: true });
  });

  test('uses 4.5 as the minimum', () => {
    expect(MIN_TEXT_CONTRAST).toBe(4.5);
  });

  test('composites every ancestor background and the text colour by their alpha', async () => {
    const { page } = launched;
    const text: Rgba = [51, 51, 51, 0.4];
    const back = over([255, 255, 255, 0.25], over([0, 0, 0, 0.5], [255, 255, 255, 1]));
    const expected = contrast(text, back);
    expect(expected).toBeLessThan(MIN_TEXT_CONTRAST);
    await setSample(
      page,
      '<div style="background-color:rgba(0,0,0,0.5)"><div style="background-color:rgba(255,255,255,0.25)">' +
        '<p style="color:rgba(51,51,51,0.4)">Layered text</p></div></div>',
      '#ffffff',
    );
    await expect(expectTextContrast(page)).rejects.toThrow(`"Layered text" ratio ${expected.toFixed(2)} < 4.5`);
  });

  test('rejects low-contrast HTML text with its text and ratio', async () => {
    const { page } = launched;
    await setSample(page, lowText('Grey on grey'), '#888');
    await expect(expectTextContrast(page)).rejects.toThrow(`in 1 element(s):\n"Grey on grey" ratio ${LOW_RATIO.toFixed(2)} < 4.5`);
  });

  test('rejects low-contrast SVG text, measured by its fill, with its text and ratio', async () => {
    const { page } = launched;
    // A black `color` shows the check reads `fill`, not `color`.
    await setSample(page, '<svg width="200" height="40"><text x="4" y="24" fill="#777" style="color:#000">SVG label</text></svg>', '#888');
    await expect(expectTextContrast(page)).rejects.toThrow(`in 1 element(s):\n"SVG label" ratio ${LOW_RATIO.toFixed(2)} < 4.5`);
  });

  test('lists every failing element in one message', async () => {
    const { page } = launched;
    await setSample(page, lowText('First') + lowText('Second'), '#888');
    const line = (text: string): string => `"${text}" ratio ${LOW_RATIO.toFixed(2)} < 4.5`;
    await expect(expectTextContrast(page)).rejects.toThrow(`in 2 element(s):\n${line('First')}\n${line('Second')}`);
  });

  // Chromium may serialise a percentage alpha as a number, so both forms must
  // give the same ratio, whichever parser branch reads them.
  for (const shade of ['rgba(0,0,0,0.5)', 'rgb(0 0 0 / 50%)']) {
    test(`reads a background of ${shade} as half black`, async () => {
      const { page } = launched;
      const expected = contrast(GREY_7, over([0, 0, 0, 0.5], WHITE));
      await setSample(page, `<div style="background-color:${shade}">${lowText('Half black')}</div>`, '#fff');
      await expect(expectTextContrast(page)).rejects.toThrow(`"Half black" ratio ${expected.toFixed(2)} < 4.5`);
    });
  }

  const faded: { name: string; html: string; back: Rgba; front: Rgba }[] = [
    {
      // The group's background and text blend together over the root.
      name: 'an ancestor',
      html: '<div style="opacity:0.5;background-color:#000"><p style="color:#fff">Faded</p></div>',
      back: fade(BLACK, WHITE, 0.5),
      front: fade(WHITE, WHITE, 0.5),
    },
    {
      name: 'the element',
      html: '<p style="opacity:0.5;background-color:#fff;color:#000">Faded</p>',
      back: fade(WHITE, WHITE, 0.5),
      front: fade(BLACK, WHITE, 0.5),
    },
  ];
  for (const { name, html, back, front } of faded) {
    test(`blends text and background by the opacity of ${name}`, async () => {
      const { page } = launched;
      const expected = ratio(front, back);
      expect(expected).toBeLessThan(MIN_TEXT_CONTRAST);
      await setSample(page, html, '#fff');
      await expect(expectTextContrast(page)).rejects.toThrow(`"Faded" ratio ${expected.toFixed(2)} < 4.5`);
    });
  }

  test('cuts a long text to 80 characters', async () => {
    const { page } = launched;
    await setSample(page, lowText(`${'a'.repeat(80)}TAIL`), '#888');
    await expect(expectTextContrast(page)).rejects.toThrow(`"${'a'.repeat(80)}" ratio`);
  });

  const hidden: { name: string; html: string }[] = [
    { name: 'display: none', html: lowText('Hidden', 'display:none') },
    { name: 'a display: none ancestor', html: `<div style="display:none">${lowText('Hidden')}</div>` },
    { name: 'visibility: hidden', html: lowText('Hidden', 'visibility:hidden') },
    { name: 'a visibility: hidden ancestor', html: `<div style="visibility:hidden">${lowText('Hidden')}</div>` },
    { name: 'zero width', html: lowText('Hidden', 'width:0') },
    { name: 'a zero-width ancestor', html: `<div style="width:0">${lowText('Hidden')}</div>` },
    { name: 'zero height', html: lowText('Hidden', 'height:0;margin:0') },
    { name: 'a zero-height ancestor', html: `<div style="height:0">${lowText('Hidden')}</div>` },
    { name: 'zero width that clips', html: lowText('Hidden', 'width:0;overflow:hidden') },
    { name: 'a zero-height ancestor that clips', html: `<div style="height:0;overflow:hidden">${lowText('Hidden')}</div>` },
    { name: 'opacity: 0', html: lowText('Hidden', 'opacity:0') },
    { name: 'an opacity: 0 ancestor', html: `<div style="opacity:0">${lowText('Hidden')}</div>` },
    {
      name: 'an SVG text with display: none',
      html: '<svg width="200" height="40"><text x="4" y="24" fill="#777" style="display:none">Hidden</text></svg>',
    },
    { name: 'an SVG text in a display: none ancestor', html: `<div style="display:none">${SVG_LOW}</div>` },
    { name: 'an SVG text in a visibility: hidden ancestor', html: `<div style="visibility:hidden">${SVG_LOW}</div>` },
    { name: 'an SVG text in a zero-width ancestor', html: `<div style="width:0;overflow:hidden">${SVG_LOW}</div>` },
    ...['defs', 'symbol', 'clipPath', 'mask', 'pattern', 'marker'].map((container) => ({
      name: `an SVG text inside ${container}`,
      html: `<svg width="200" height="40"><${container} id="c"><text x="4" y="24" fill="#777">Not drawn</text></${container}></svg>`,
    })),
    // Neither `none` nor a gradient has one colour to measure.
    { name: 'an SVG fill of none', html: '<svg width="200" height="40"><text x="4" y="24" fill="none">No fill</text></svg>' },
    {
      name: 'an SVG gradient fill',
      html:
        '<svg width="200" height="40"><defs><linearGradient id="g"><stop offset="0" stop-color="#777"/>' +
        '<stop offset="1" stop-color="#777"/></linearGradient></defs><text x="4" y="24" fill="url(#g)">Gradient</text></svg>',
    },
    // Fully transparent text draws nothing.
    { name: 'color: transparent', html: '<p style="color:transparent">Hidden</p>' },
    { name: '-webkit-text-fill-color: transparent', html: lowText('Hidden', '-webkit-text-fill-color:transparent') },
    { name: 'an SVG fill-opacity of 0', html: '<svg width="200" height="40"><text x="4" y="24" fill="#777" fill-opacity="0">Hidden</text></svg>' },
    { name: 'an SVG fill alpha of 0', html: '<svg width="200" height="40"><text x="4" y="24" fill="rgba(119,119,119,0)">Hidden</text></svg>' },
  ];
  for (const { name, html } of hidden) {
    test(`skips low-contrast text with ${name}`, async () => {
      const { page } = launched;
      await setSample(page, html, '#888');
      await expect(expectTextContrast(page)).resolves.toBeUndefined();
    });
  }

  // Samples that look hidden or nested but draw their low-contrast text.
  const drawn: { name: string; html: string; text: string }[] = [
    {
      name: 'text that sets visibility: visible inside a hidden ancestor',
      html: `<div style="visibility:hidden">${lowText('Shown again', 'visibility:visible')}</div>`,
      text: 'Shown again',
    },
    { name: 'text inside a display: contents ancestor', html: `<div style="display:contents">${lowText('In contents')}</div>`, text: 'In contents' },
    // A `display: contents` box paints neither background nor opacity.
    ...['background-color:#000', 'opacity:0.5', 'opacity:0'].map((style) => ({
      name: `text inside a display: contents ancestor with ${style}`,
      html: `<div style="display:contents;${style}">${lowText('In contents')}</div>`,
      text: 'In contents',
    })),
    // SVG content below the outermost `svg` paints no `background-color`.
    {
      name: 'an SVG text with its own background-color',
      html: '<svg width="200" height="40"><text x="4" y="24" fill="#777" style="background-color:#000">SVG label</text></svg>',
      text: 'SVG label',
    },
    {
      name: 'an SVG text in a g with a background-color',
      html: '<svg width="200" height="40"><g style="background-color:#000"><text x="4" y="24" fill="#777">SVG label</text></g></svg>',
      text: 'SVG label',
    },
    {
      name: 'an SVG text in a nested svg with a background-color',
      html: '<svg width="200" height="40"><svg width="200" height="40" style="background-color:#000"><text x="4" y="24" fill="#777">SVG label</text></svg></svg>',
      text: 'SVG label',
    },
    {
      name: 'HTML text by its -webkit-text-fill-color over its color',
      html: lowText('Fill colour', 'color:#000;-webkit-text-fill-color:#777'),
      text: 'Fill colour',
    },
    {
      name: 'HTML text inside an SVG foreignObject',
      html: `<svg width="200" height="40"><foreignObject width="200" height="40">${lowText('Foreign', 'margin:0')}</foreignObject></svg>`,
      text: 'Foreign',
    },
    {
      name: 'a tspan by its own fill',
      html: '<svg width="200" height="40"><text x="4" y="24" fill="#000">Dark <tspan fill="#777">grey span</tspan></text></svg>',
      text: 'grey span',
    },
    {
      name: 'a textPath by its own fill',
      html:
        '<svg width="200" height="40"><defs><path id="p" d="M4 24 H200"/></defs>' +
        '<text fill="#000"><textPath href="#p" fill="#777">On a path</textPath></text></svg>',
      text: 'On a path',
    },
  ];
  for (const { name, html, text } of drawn) {
    test(`still checks ${name}`, async () => {
      const { page } = launched;
      await setSample(page, html, '#888');
      await expect(expectTextContrast(page)).rejects.toThrow(`in 1 element(s):\n"${text}" ratio ${LOW_RATIO.toFixed(2)} < 4.5`);
    });
  }

  test('composites the background-color of an outermost svg', async () => {
    const { page } = launched;
    await setSample(page, '<svg width="200" height="40" style="background-color:#888"><text x="4" y="24" fill="#777">SVG label</text></svg>', '#fff');
    await expect(expectTextContrast(page)).rejects.toThrow(`in 1 element(s):\n"SVG label" ratio ${LOW_RATIO.toFixed(2)} < 4.5`);
  });

  // A black fill alone would pass, so each ratio shows the alpha was applied.
  const fillAlpha: { name: string; fill: string; text: string }[] = [
    { name: 'fill-opacity', fill: 'fill="#000" fill-opacity="0.2"', text: 'Faint fill' },
    { name: 'fill-opacity times the fill alpha', fill: 'fill="rgba(0,0,0,0.5)" fill-opacity="0.4"', text: 'Faint alpha fill' },
  ];
  for (const { name, fill, text } of fillAlpha) {
    test(`scales SVG text by its ${name}`, async () => {
      const { page } = launched;
      const expected = contrast([0, 0, 0, 0.2], GREY_8);
      await setSample(page, `<svg width="200" height="40"><text x="4" y="24" ${fill}>${text}</text></svg>`, '#888');
      await expect(expectTextContrast(page)).rejects.toThrow(`in 1 element(s):\n"${text}" ratio ${expected.toFixed(2)} < 4.5`);
    });
  }

  test('resolves for black text on white', async () => {
    const { page } = launched;
    await setSample(page, '<p style="color:#000;background:#fff">Black on white</p>', '#fff');
    await expect(expectTextContrast(page)).resolves.toBeUndefined();
  });

  test('reads a colour that is not rgb() through the canvas', async () => {
    const { page } = launched;
    // `oklch(0.6 0 0)` is a mid grey, close to the `#888` root.
    await setSample(page, '<p style="color:oklch(0.6 0 0)">Wide gamut grey</p>', '#888');
    await expect(expectTextContrast(page)).rejects.toThrow(/"Wide gamut grey" ratio 1\.\d\d < 4\.5/);
  });
});
