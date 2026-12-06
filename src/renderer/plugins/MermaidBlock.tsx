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

import * as stylex from '@stylexjs/stylex';
import mermaid from 'mermaid';
import { useEffect, useState } from 'react';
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

async function draw(source: string): Promise<string> {
  mermaid.initialize({
    secure: [...LOCKED_CONFIG_KEYS],
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    // Without this, a failed render leaves Mermaid's own error diagram in the page.
    suppressErrorRendering: true,
    theme: 'base',
    themeVariables: readMermaidThemeVariables(),
  });
  // `parse` rejects source Mermaid can't read, so `render` only sees valid diagrams.
  await mermaid.parse(source);
  drawCount += 1;
  const { svg } = await mermaid.render(`mermaid-block-${drawCount}`, source);
  return svg;
}

const styles = stylex.create({
  diagram: {
    color: 'var(--color-text)',
    maxWidth: '100%',
    overflowX: 'auto',
  },
});

/** What the last finished draw produced, and for which source. `svg` is null when it failed. */
interface Drawn {
  source: string;
  svg: string | null;
}

export interface MermaidBlockProps {
  /** The mermaid fence's text, as the plugin returned it. */
  source: string;
}

export function MermaidBlock({ source }: MermaidBlockProps) {
  const [drawn, setDrawn] = useState<Drawn | null>(null);

  useEffect(() => {
    // Set false on unmount or when `source` changes, so a draw that finishes
    // late never replaces a newer one or updates an unmounted block.
    let current = true;
    draw(source).then(
      (svg) => {
        if (current) setDrawn({ source, svg });
      },
      () => {
        if (current) setDrawn({ source, svg: null });
      },
    );
    return () => {
      current = false;
    };
  }, [source]);

  // Until the draw for this source finishes, show an empty box rather than an
  // older diagram.
  if (drawn?.source !== source) {
    return <div aria-busy="true" {...stylex.props(styles.diagram)} />;
  }
  if (drawn.svg === null) {
    return <CodeBlock code={source} language="mermaid" />;
  }
  return (
    <div
      {...stylex.props(styles.diagram)}
      // Mermaid built this SVG in strict mode with SVG text labels (ADR-0049 clause 2).
      dangerouslySetInnerHTML={{ __html: drawn.svg }}
    />
  );
}
