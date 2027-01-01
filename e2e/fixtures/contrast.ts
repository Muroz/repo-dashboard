// The e2e text contrast check (ADR-0073 clause 5). It measures the WCAG 2.x
// contrast ratio of every visible HTML text and SVG `text`, `tspan` and
// `textPath` element against the background it gets by compositing each
// ancestor's `background-color` and `opacity`, alpha included. It checks text
// only: borders, icons and shapes drawn behind SVG text are not backgrounds
// here.

import type { Page } from '@playwright/test';

/** The lowest contrast ratio text may have: WCAG 2.x level AA for body text. */
export const MIN_TEXT_CONTRAST = 4.5;

/** How much of an element's text a failure line shows. */
const TEXT_LIMIT = 80;

export interface Failure {
  text: string;
  ratio: number;
}

/**
 * Resolves when every visible text element in `page` reaches
 * `MIN_TEXT_CONTRAST`. Otherwise it rejects with one line per failing element,
 * holding the element's text, cut to 80 characters, and its ratio to two
 * decimals.
 *
 * An element is not checked when it, or an ancestor, has `display: none`,
 * `opacity: 0` or a zero width or height, or when its computed
 * `visibility` is not `visible`. Computed `visibility` inherits, so this also
 * skips text inside a `visibility: hidden` ancestor, unless the text sets
 * `visibility: visible` again and so shows. A `display: contents` ancestor has
 * no box, so its size, opacity and background do not count.
 *
 * Opacity on the element or an ancestor blends that element's background and
 * text into what lies below, so the check measures the colours as painted.
 * Text whose paint colour is fully transparent is not checked.
 */
export async function expectTextContrast(page: Page): Promise<void> {
  const failures = await page.evaluate(findLowContrast, MIN_TEXT_CONTRAST);
  if (failures.length === 0) return;
  const lines = failures.map(({ text, ratio }) => `"${text.slice(0, TEXT_LIMIT)}" ratio ${ratio.toFixed(2)} < ${MIN_TEXT_CONTRAST}`);
  throw new Error(`Text contrast under ${MIN_TEXT_CONTRAST} in ${failures.length} element(s):\n${lines.join('\n')}`);
}

/**
 * Runs in the page, so it may use nothing from this module's scope. Returns
 * the visible text elements whose ratio is under `min`. Layout tests, which
 * run in Chromium already, call it directly; with `min` set to `Infinity` it
 * returns the ratio of every visible text element.
 */
export function findLowContrast(min: number): Failure[] {
  type Rgba = [number, number, number, number];
  const RGB = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/;
  let canvas: CanvasRenderingContext2D | null | undefined;

  // Chromium serialises most computed colours as `rgb()` or `rgba()` with a
  // number alpha. Any other form, such as `oklch()` or a percentage alpha,
  // goes through a canvas pixel. Returns undefined for a value that is not a
  // colour, such as a `fill` of `none` or `url(#paint)`.
  const parse = (value: string): Rgba | undefined => {
    const match = RGB.exec(value.trim());
    if (match) return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
    if (!CSS.supports('color', value)) return undefined;
    if (canvas === undefined) {
      const element = document.createElement('canvas');
      element.width = 1;
      element.height = 1;
      canvas = element.getContext('2d', { willReadFrequently: true });
    }
    if (!canvas) return undefined;
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = value;
    canvas.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = canvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };

  /** `top` drawn over the opaque `bottom` with source-over. */
  const over = (top: Rgba, bottom: Rgba): Rgba => {
    const a = top[3];
    return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
  };

  const luminance = ([r, g, b]: Rgba): number => {
    const linear = (channel: number): number => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  };

  const ancestry = (element: Element): Element[] => {
    const chain: Element[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) chain.push(node);
    return chain;
  };

  // Chromium gives SVG text inside `defs`, `clipPath` and the other containers
  // drawn only by reference a zero-size box, so the size test skips it too.
  const isShown = (element: Element): boolean => {
    if (getComputedStyle(element).visibility !== 'visible') return false;
    return ancestry(element).every((node) => {
      const style = getComputedStyle(node);
      if (style.display === 'none') return false;
      // A `display: contents` element has no box of its own, so no size and
      // no opacity.
      if (style.display === 'contents') return true;
      if (Number(style.opacity) === 0) return false;
      const rect = node.getBoundingClientRect();
      return rect.width !== 0 && rect.height !== 0;
    });
  };

  // Paints each node of `chain`, root first, over the opaque `below`: its
  // background, then the rest of the chain, then `text` if given, all blended
  // as one group by the node's `opacity`, as the browser does. A
  // `display: contents` node paints neither its background nor its opacity.
  // Inside SVG only an outermost `svg` paints its `background-color`.
  const paint = (chain: Element[], below: Rgba, text?: Rgba): Rgba => {
    const [node, ...rest] = chain;
    if (!node) return text ? over(text, below) : below;
    const style = getComputedStyle(node);
    if (style.display === 'contents') return paint(rest, below, text);
    const paintsBackground = !(node instanceof SVGElement) || (node.localName === 'svg' && !(node.parentElement instanceof SVGElement));
    const layer = paintsBackground ? parse(style.backgroundColor) : undefined;
    const inside = paint(rest, layer ? over(layer, below) : below, text);
    return over([inside[0], inside[1], inside[2], Number(style.opacity)], below);
  };

  // Text comes from text nodes, grouped by their parent element. In SVG only
  // `text`, `tspan` and `textPath` draw their text, each in its own `fill`.
  // HTML inside a `foreignObject` still counts as HTML.
  const SVG_TEXT = new Set(['text', 'tspan', 'textPath']);
  const texts = new Map<Element, string[]>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim() ?? '';
    const parent = node.parentElement;
    if (text === '' || !parent) continue;
    if (parent instanceof SVGElement && !SVG_TEXT.has(parent.localName)) continue;
    texts.set(parent, [...(texts.get(parent) ?? []), text]);
  }

  const failures: Failure[] = [];
  for (const [element, parts] of texts) {
    if (!isShown(element)) continue;
    const style = getComputedStyle(element);
    // HTML text paints in `-webkit-text-fill-color`, which is `color` unless
    // set. SVG text paints in `fill`, scaled by `fill-opacity`.
    const paintColour = parse(element instanceof SVGElement ? style.fill : style.webkitTextFillColor || style.color);
    // A paint server such as a gradient has no one colour to measure.
    if (!paintColour) continue;
    const alpha = element instanceof SVGElement ? paintColour[3] * Number(style.fillOpacity) : paintColour[3];
    // Fully transparent text draws nothing to measure.
    if (alpha === 0) continue;
    const foreground: Rgba = [paintColour[0], paintColour[1], paintColour[2], alpha];
    // Chromium paints opaque white when the root sets no background.
    const chain = ancestry(element).reverse();
    const white: Rgba = [255, 255, 255, 1];
    const back = paint(chain, white);
    const front = paint(chain, white, foreground);
    const text = parts.join(' ');
    const [light, dark] = [luminance(front), luminance(back)].sort((a, b) => b - a) as [number, number];
    const ratio = (light + 0.05) / (dark + 0.05);
    if (ratio < min) failures.push({ text: text.replace(/\s+/g, ' '), ratio });
  }
  return failures;
}
