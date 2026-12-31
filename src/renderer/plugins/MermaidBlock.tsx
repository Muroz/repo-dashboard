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
// The removed styles also held each label's font and the SVG's size. Mermaid
// sizes boxes by measuring text in the font it is given, so the block passes
// the token font to Mermaid and sets the same font on every `text` element as
// attributes. It sets the SVG's `width` and `height` from its `viewBox`, so the
// frame around the diagram fits its height.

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

/** Sets the font Mermaid measured the labels with on every `text` element, as attributes. */
function applyTokenFont(svg: SVGSVGElement, tokens: Pick<MermaidThemeVariables, 'fontFamily' | 'fontSize'>): void {
  for (const text of svg.querySelectorAll('text')) {
    text.setAttribute('font-family', tokens.fontFamily);
    text.setAttribute('font-size', tokens.fontSize);
  }
}

// Mermaid uses the id as an element id and inside the SVG's CSS selectors, so
// the block makes a plain ASCII name rather than use React's `useId`.
let drawCount = 0;

// Mermaid merges config from the source itself: an `%%{init: ...}%%` directive
// or a front-matter `config:` block. It drops every key named here, at any
// depth, so hostile source can't turn HTML labels back on, add its own CSS or
// replace the token colours and font.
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
] as const;

/** The SVG Mermaid drew, and the token values it drew with. */
interface Drawing {
  svg: string;
  tokens: MermaidThemeVariables;
}

async function draw(source: string): Promise<Drawing> {
  const tokens = readMermaidThemeVariables();
  mermaid.initialize({
    secure: [...LOCKED_CONFIG_KEYS],
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    // Mermaid measures labels in this font; `applyTokenFont` draws them in it.
    fontFamily: tokens.fontFamily,
    // Mermaid types this as a number, but its text measurement reads the size
    // through `parseFontSize`, which also takes a CSS size such as `13px`.
    fontSize: tokens.fontSize as unknown as number,
    // Without this, a failed render leaves Mermaid's own error diagram in the page.
    suppressErrorRendering: true,
    theme: 'base',
    themeVariables: tokens,
  });
  // `parse` rejects source Mermaid can't read, so `render` only sees valid diagrams.
  await mermaid.parse(source);
  drawCount += 1;
  const { svg } = await mermaid.render(`mermaid-block-${drawCount}`, source);
  return { svg, tokens };
}

const styles = stylex.create({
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
    removeStyles(svg);
    applyTokenColours(svg, drawing.tokens);
    applyTokenFont(svg, drawing.tokens);
    sizeFromViewBox(svg);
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
