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

// Mermaid uses the id as an element id and inside the SVG's CSS selectors, so
// the block makes a plain ASCII name rather than use React's `useId`.
let drawCount = 0;

// Mermaid merges config from the source itself: an `%%{init: ...}%%` directive
// or a front-matter `config:` block. It drops every key named here, at any
// depth, so hostile source can't turn HTML labels back on, add its own CSS or
// replace the token colours.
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
      {...stylex.props(styles.diagram)}
      // Mermaid built this SVG in strict mode with SVG text labels (ADR-0049 clause 2).
      dangerouslySetInnerHTML={{ __html: drawing.svg }}
    />
  );
}
