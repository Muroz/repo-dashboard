// A document's mermaid block, drawn as an SVG by the bundled Mermaid (ADR-0049
// clause 7). The source is hostile plugin output (clause 16), so Mermaid runs
// with `securityLevel: 'strict'`, which encodes HTML tags in labels and turns
// off click handlers, and with `htmlLabels: false`, so labels are SVG text rather than
// HTML. This is the one plugin view that inserts markup: the SVG Mermaid
// returns (clause 2). When Mermaid can't parse or draw the source, the block
// shows the source as code instead (clause 8).
//
// Colours and type come from the design tokens, read when the block draws.
// `tokens.css` already resolves the light or dark theme, so the block never
// detects the theme itself (ADR-0025). A diagram on screen keeps its colours
// until it draws again.
//
// Mermaid puts every colour in a `<style>` element and `style` attributes
// inside the SVG. The app's Content-Security-Policy (`style-src 'self'` in
// `src/renderer/index.html`) blocks both, so the block removes them and sets
// the token colours as `fill` and `stroke` presentation attributes instead,
// which the policy allows.
//
// The removed styles also held each label's font, its `text-anchor` and the
// SVG's size. The block sets the anchor again as an attribute. Mermaid
// sizes each shape by measuring its label, so the label must be measured in
// the font it is drawn in. Sequence diagrams measure in their own `sequence`
// font keys, so the block passes the token font as those keys too. Flowchart
// labels carry no font of their own while Mermaid measures them, and the CSP
// blocks Mermaid's stylesheet, so they take the font of the element Mermaid
// draws into. The block draws into a hidden element set to the token font.
// It then sets the same font on every `text` element as attributes, and sizes
// the SVG to the box its content covers, so the frame fits the diagram.

import * as stylex from '@stylexjs/stylex';
import mermaid from 'mermaid';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CodeBlock } from './CodeBlock';

/** Each Mermaid theme variable the block sets, and the token it reads. */
export const MERMAID_THEME_TOKENS = {
  background: '--color-surface',
  primaryColor: '--color-surface-raised',
  primaryTextColor: '--color-text',
  primaryBorderColor: '--color-border-strong',
  secondaryColor: '--color-accent-subtle',
  tertiaryColor: '--color-surface-hover',
  lineColor: '--color-text-muted',
  textColor: '--color-text',
  fontFamily: '--font-family-sans',
  fontSize: '--font-size-md',
} as const;

export type MermaidThemeVariables = Record<keyof typeof MERMAID_THEME_TOKENS, string>;

/** The value of each token in `MERMAID_THEME_TOKENS` as the document root computes it now. */
export function readMermaidThemeVariables(): MermaidThemeVariables {
  const computed = getComputedStyle(document.documentElement);
  const entries = Object.entries(MERMAID_THEME_TOKENS).map(([name, token]) => [
    name,
    computed.getPropertyValue(token).trim(),
  ]);
  return Object.fromEntries(entries) as MermaidThemeVariables;
}

type ColourVariable = 'primaryColor' | 'primaryTextColor' | 'primaryBorderColor' | 'lineColor';

/** The `path`, `polygon` and `circle` children of each marker whose id holds `-<name>`. */
function markerShapes(names: readonly string[]): string {
  return names.flatMap((name) => ['path', 'polygon', 'circle'].map((shape) => `marker[id*='-${name}'] ${shape}`)).join(', ');
}

/**
 * Line ends that Mermaid draws hollow, named as in Mermaid's marker ids.
 * Mermaid makes most of them hollow in its stylesheet or in `style`
 * attributes, which the block removes, and the generic marker rule would fill
 * the rest, so the block lists them. A marker id is `<svg id>_<diagram>-<name>Start` or
 * `...End`, sometimes followed by `-margin` or a colour, hence the match on
 * part of the id.
 */
const HOLLOW_MARKERS = [
  'extension',
  'aggregation',
  'onlyOne',
  'zeroOrOne',
  'oneOrMore',
  'zeroOrMore',
  'openArrow',
  'hollowCircle',
  'hierarchy',
  'requirement_contains',
] as const;

/**
 * The SVG parts the block colours, and the theme variable each attribute takes.
 * `'none'` is no colour: without Mermaid's styles a line's path would be filled.
 * The rules run in order and a later rule wins. The first three give every
 * shape and line a colour, so no part of any diagram type keeps the SVG default
 * of a black fill and no stroke. The rules after them recolour the parts that
 * differ.
 */
const COLOUR_RULES: readonly {
  selector: string;
  fill?: ColourVariable | 'none';
  stroke?: ColourVariable | 'none';
}[] = [
  // Closed shapes: nodes, subgraph boxes, actor boxes, notes, activation bars,
  // loop labels, and `rect` and `box` blocks.
  { selector: 'rect, circle, ellipse, polygon', fill: 'primaryColor', stroke: 'primaryBorderColor' },
  // Every path, line and polyline: edges, messages, lifelines, loop borders and
  // their dividers, and the paths that later rules recolour.
  { selector: 'path, line, polyline', stroke: 'lineColor' },
  // A path that Mermaid gave a `fill` attribute, such as a pie slice, keeps it.
  // Every other path is taken for a line and left unfilled.
  { selector: 'line, polyline, path:not([fill])', fill: 'none' },
  // Mindmap and timeline node boxes, drawn as paths.
  { selector: 'path.node-bkg', fill: 'primaryColor', stroke: 'primaryBorderColor' },
  // Shapes drawn as paths and lines: flowchart stadiums and cylinders, and the
  // database, queue and stick-figure actors.
  {
    selector: '.node path, .node line, .actor, .actor *, .actor-man *',
    fill: 'primaryColor',
    stroke: 'primaryBorderColor',
  },
  // The box behind a label, with no border.
  { selector: '.node .label rect, .cluster-label rect, .edgeLabel rect, .labelBkg', fill: 'primaryColor', stroke: 'none' },
  // Arrow heads, crosses, filled heads and circles at line ends.
  { selector: 'marker path, marker polygon, marker circle', fill: 'lineColor', stroke: 'lineColor' },
  // Hollow line ends: inheritance and aggregation triangles, ER crow's feet,
  // open heads and hollow circles. A lollipop shows the surface inside.
  { selector: markerShapes(HOLLOW_MARKERS), fill: 'none', stroke: 'lineColor' },
  { selector: markerShapes(['lollipop']), fill: 'primaryColor', stroke: 'lineColor' },
  // The circle behind an autonumber. The number on it takes the text colour,
  // so the circle takes the surface rather than the line colour.
  { selector: "marker[id$='-sequencenumber'] circle", fill: 'primaryColor', stroke: 'lineColor' },
  { selector: 'text, tspan', fill: 'primaryTextColor', stroke: 'none' },
];

/**
 * Sets the token colours on the parts of a Mermaid SVG as `fill` and `stroke`
 * attributes. It only sets attributes: it adds no class, `style` attribute or
 * element.
 */
export function applyTokenColours(svg: SVGSVGElement, tokens: Pick<MermaidThemeVariables, ColourVariable>): void {
  for (const { selector, fill, stroke } of COLOUR_RULES) {
    for (const element of svg.querySelectorAll(selector)) {
      if (fill !== undefined) element.setAttribute('fill', fill === 'none' ? 'none' : tokens[fill]);
      if (stroke !== undefined) element.setAttribute('stroke', stroke === 'none' ? 'none' : tokens[stroke]);
    }
  }
}

const TEXT_ANCHORS = new Set(['start', 'middle', 'end']);

/**
 * The labels that Mermaid's stylesheet centres with `text-anchor: middle`:
 * flowchart node labels. Mermaid places them by their centre, so without this
 * a label starts at its node's centre and runs past the node's right edge.
 */
const MIDDLE_ANCHORED_TEXT = '.node .label text, .rough-node .label text';

/**
 * The `text-anchor` that each element's `style` attribute gives, when it is
 * one of `start`, `middle` or `end`. Mermaid centres sequence labels this way.
 */
function inlineTextAnchors(svg: SVGSVGElement): Map<Element, string> {
  const anchors = new Map<Element, string>();
  for (const element of svg.querySelectorAll('[style]')) {
    for (const declaration of (element.getAttribute('style') ?? '').split(';')) {
      const [property, value = '', ...rest] = declaration.split(':').map((part) => part.trim().toLowerCase());
      if (property === 'text-anchor' && rest.length === 0 && TEXT_ANCHORS.has(value)) anchors.set(element, value);
    }
  }
  return anchors;
}

/**
 * Sets as attributes the `text-anchor` values that the removed styles held:
 * first the stylesheet's, then each `style` attribute's, which win over the
 * stylesheet as they did in CSS.
 */
function applyTextAnchors(svg: SVGSVGElement, inline: Map<Element, string>): void {
  for (const text of svg.querySelectorAll(MIDDLE_ANCHORED_TEXT)) text.setAttribute('text-anchor', 'middle');
  for (const [element, anchor] of inline) element.setAttribute('text-anchor', anchor);
}

/** Removes every `<style>` element and `style` attribute from `svg`, which the CSP would block anyway. */
function removeStyles(svg: SVGSVGElement): void {
  for (const style of svg.querySelectorAll('style')) style.remove();
  svg.removeAttribute('style');
  for (const element of svg.querySelectorAll('[style]')) element.removeAttribute('style');
}

/**
 * The width and height in a `viewBox` value, or null unless it holds exactly
 * four finite numbers, split by whitespace or commas, with a positive width
 * and height.
 */
export function parseViewBox(viewBox: string | null): { width: number; height: number } | null {
  if (viewBox === null) return null;
  const parts = viewBox.trim().split(/[\s,]+/);
  if (parts.length !== 4) return null;
  const numbers = parts.map(Number);
  if (!numbers.every(Number.isFinite)) return null;
  const [, , width, height] = numbers as [number, number, number, number];
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

/**
 * Sets the SVG's `width` and `height` attributes from its `viewBox`. Mermaid
 * often gives `width="100%"` and no height, which leaves the SVG as wide as its
 * container and, without Mermaid's `max-width` style, as tall as that width
 * implies. When the `viewBox` doesn't parse, the block keeps Mermaid's
 * attributes.
 */
function sizeFromViewBox(svg: SVGSVGElement): void {
  const size = parseViewBox(svg.getAttribute('viewBox'));
  if (size === null) return;
  svg.setAttribute('width', String(size.width));
  svg.setAttribute('height', String(size.height));
}

/**
 * Space kept around the content box, in SVG units. `getBBox` leaves out
 * strokes, and a stroke drawn at the default width of 1 reaches half a unit
 * past its shape's edge.
 */
const STROKE_MARGIN = 0.5;

/**
 * Sets the SVG's `viewBox`, `width` and `height` to the box its drawn content
 * covers, plus `STROKE_MARGIN` on each side. Mermaid's own `viewBox` was
 * worked out from the labels it measured, so it can cut off a label that is
 * drawn wider, or leave space that nothing fills. When `getBBox` is missing or
 * gives no area, as in jsdom, the block falls back to `sizeFromViewBox`.
 */
function sizeToContent(svg: SVGSVGElement): void {
  const box = typeof svg.getBBox === 'function' ? svg.getBBox() : null;
  if (box === null || !(box.width > 0 && box.height > 0)) {
    sizeFromViewBox(svg);
    return;
  }
  const width = box.width + 2 * STROKE_MARGIN;
  const height = box.height + 2 * STROKE_MARGIN;
  svg.setAttribute('viewBox', `${box.x - STROKE_MARGIN} ${box.y - STROKE_MARGIN} ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
}

/** The token font as the block passes it to Mermaid and draws it. */
interface TokenFont {
  family: string;
  /** The size in px, or null when the size token is not a px length. */
  size: number | null;
  /** The size token's value, which the block writes as the `font-size` attribute. */
  cssSize: string;
}

/**
 * The token font, with the size also as a number of px. Mermaid's sequence
 * diagrams do sums with their font sizes, so the block passes them a number.
 * `tokens.css` sets the size token in px; any other value gives a null size.
 */
export function tokenFont(tokens: Pick<MermaidThemeVariables, 'fontFamily' | 'fontSize'>): TokenFont {
  const match = /^(\d+(?:\.\d+)?)px$/.exec(tokens.fontSize);
  return { family: tokens.fontFamily, size: match === null ? null : Number(match[1]), cssSize: tokens.fontSize };
}

/**
 * The font keys of Mermaid's config: the top-level keys and the `sequence`
 * keys, which sequence diagrams measure their labels in. With a null size
 * only the family keys are set, and Mermaid measures in its default size.
 */
export function mermaidFontConfig(font: TokenFont) {
  const sizes =
    font.size === null
      ? {}
      : { actorFontSize: font.size, noteFontSize: font.size, messageFontSize: font.size };
  return {
    fontFamily: font.family,
    ...(font.size === null ? {} : { fontSize: font.size }),
    sequence: {
      actorFontFamily: font.family,
      noteFontFamily: font.family,
      messageFontFamily: font.family,
      ...sizes,
    },
  };
}

/** Sets the font Mermaid measured the labels with on every `text` element, as attributes. */
function applyTokenFont(svg: SVGSVGElement, font: TokenFont): void {
  for (const text of svg.querySelectorAll('text')) {
    text.setAttribute('font-family', font.family);
    text.setAttribute('font-size', font.cssSize);
  }
}

// Mermaid uses the id as an element id and inside the SVG's CSS selectors, so
// the block makes a plain ASCII name rather than use React's `useId`.
let drawCount = 0;

// Mermaid merges config from the source itself: an `%%{init: ...}%%` directive
// or a front-matter `config:` block. It drops every key named here, at any
// depth, so hostile source can't turn HTML labels back on, add its own CSS or
// replace the token colours and font. The `actor`, `note` and `message` keys
// sit under `sequence`.
export const LOCKED_CONFIG_KEYS = [
  'secure',
  'securityLevel',
  'startOnLoad',
  'maxTextSize',
  'suppressErrorRendering',
  'maxEdges',
  'htmlLabels',
  'flowchart',
  'theme',
  'themeVariables',
  'themeCSS',
  'themeCss',
  'fontFamily',
  'fontSize',
  'altFontFamily',
  'darkMode',
  'dompurifyConfig',
  'actorFontFamily',
  'actorFontSize',
  'actorFontWeight',
  'noteFontFamily',
  'noteFontSize',
  'noteFontWeight',
  'messageFontFamily',
  'messageFontSize',
  'messageFontWeight',
] as const;

/** The SVG Mermaid drew, and the token values it drew with. */
interface Drawing {
  svg: string;
  tokens: MermaidThemeVariables;
  font: TokenFont;
}

async function draw(source: string): Promise<Drawing> {
  const tokens = readMermaidThemeVariables();
  const font = tokenFont(tokens);
  mermaid.initialize({
    secure: [...LOCKED_CONFIG_KEYS],
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    // Mermaid measures labels in this font; `applyTokenFont` draws them in it.
    ...mermaidFontConfig(font),
    // Without this, a failed render leaves Mermaid's own error diagram in the page.
    suppressErrorRendering: true,
    theme: 'base',
    themeVariables: tokens,
  });
  // `parse` rejects source Mermaid can't read, so `render` only sees valid diagrams.
  await mermaid.parse(source);
  drawCount += 1;
  // Flowchart labels inherit their font from this element while Mermaid measures them.
  const host = document.createElement('div');
  const hostProps = stylex.props(styles.measure);
  if (hostProps.className !== undefined) host.className = hostProps.className;
  document.body.append(host);
  try {
    const { svg } = await mermaid.render(`mermaid-block-${drawCount}`, source, host);
    return { svg, tokens, font };
  } finally {
    host.remove();
  }
}

const styles = stylex.create({
  // The element Mermaid draws into. It sets the same tokens as
  // `MERMAID_THEME_TOKENS.fontFamily` and `.fontSize`. It keeps layout, so
  // `getBBox` can measure, and the page's width, which some diagram types read
  // from the parent, as when Mermaid drew into the body. Nothing in it shows
  // or scrolls the page.
  measure: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: '100%',
    height: 0,
    overflow: 'hidden',
    visibility: 'hidden',
    pointerEvents: 'none',
    fontFamily: 'var(--font-family-sans)',
    fontSize: 'var(--font-size-md)',
  },
  diagram: {
    color: 'var(--color-text)',
    maxWidth: '100%',
    overflowX: 'auto',
  },
  // Only a drawn diagram gets the frame. The SVG is the one flex item, so it
  // sits centred with no line box below it. `safe` starts a diagram wider than
  // the frame at its left edge, so the scroll reaches all of it.
  frame: {
    display: 'flex',
    justifyContent: 'safe center',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-sm)',
    padding: 'var(--space-panel)',
    overflowX: 'auto',
  },
});

/** What the last finished draw produced, and for which source. `drawing` is null when it failed. */
interface Drawn {
  source: string;
  drawing: Drawing | null;
}

export interface MermaidBlockProps {
  /** The mermaid fence's text, as the plugin returned it. */
  source: string;
}

export function MermaidBlock({ source }: MermaidBlockProps) {
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const diagramRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Set false on unmount or when `source` changes, so a draw that finishes
    // late never replaces a newer one or updates an unmounted block.
    let current = true;
    draw(source).then(
      (drawing) => {
        if (current) setDrawn({ source, drawing });
      },
      () => {
        if (current) setDrawn({ source, drawing: null });
      },
    );
    return () => {
      current = false;
    };
  }, [source]);

  const drawing = drawn?.source === source ? drawn.drawing : null;
  // A layout effect runs after React inserts the SVG and before the browser
  // paints, so the diagram never shows without its colours. React leaves the
  // inserted markup alone until `drawing.svg` changes.
  useLayoutEffect(() => {
    const svg = diagramRef.current?.querySelector('svg');
    if (drawing === null || !svg) return;
    const anchors = inlineTextAnchors(svg);
    removeStyles(svg);
    applyTextAnchors(svg, anchors);
    applyTokenColours(svg, drawing.tokens);
    applyTokenFont(svg, drawing.font);
    sizeToContent(svg);
  }, [drawing]);

  // Until the draw for this source finishes, show an empty box rather than an
  // older diagram.
  if (drawn?.source !== source) {
    return <div aria-busy="true" {...stylex.props(styles.diagram)} />;
  }
  if (drawing === null) {
    return <CodeBlock code={source} language="mermaid" />;
  }
  return (
    <div
      ref={diagramRef}
      {...stylex.props(styles.diagram, styles.frame)}
      // Mermaid built this SVG in strict mode with SVG text labels (ADR-0049 clause 2).
      dangerouslySetInnerHTML={{ __html: drawing.svg }}
    />
  );
}
