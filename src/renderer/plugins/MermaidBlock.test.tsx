// @vitest-environment jsdom
// The app's CSP blocks the `<style>` element and `style` attributes in the SVG
// Mermaid returns, so MermaidBlock removes them and sets the token colours as
// `fill` and `stroke` attributes. Mermaid is mocked with SVGs shaped like
// Mermaid 12's flowchart, sequence, class, ER, pie and mindmap output, and the root
// holds the dark theme's token values from tokens.css.

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readTokenBlocks, resolveToken, themeTokens } from '../../../test/unit/helpers/parseTokens';
import { MermaidBlock } from './MermaidBlock';

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  parse: vi.fn<(source: string) => Promise<unknown>>(),
  render: vi.fn<(id: string, source: string) => Promise<{ svg: string }>>(),
}));
vi.mock('mermaid', () => ({ default: mermaid }));

const FLOWCHART = `<svg id="mermaid-block-1" width="100%" xmlns="http://www.w3.org/2000/svg" class="flowchart" style="max-width: 236px; background-color: white;" viewBox="0 0 236 310" role="graphics-document document" aria-roledescription="flowchart-v2">
<style>#mermaid-block-1{font-family:sans-serif;font-size:16px;fill:#333;}#mermaid-block-1 .node rect{fill:#ECECFF;stroke:#9370DB;stroke-width:1px;}#mermaid-block-1 .flowchart-link{stroke:#333333;fill:none;}</style>
<g>
<marker id="mermaid-block-1_flowchart-v2-pointEnd" class="marker flowchart-v2" viewBox="0 0 10 10" refX="5" refY="5" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto"><path d="M 0 0 L 10 5 L 0 10 z" class="arrowMarkerPath" style="stroke-width: 1; stroke-dasharray: 1, 0;"></path></marker>
<marker id="mermaid-block-1_flowchart-v2-circleEnd" class="marker flowchart-v2" viewBox="0 0 10 10" refX="11" refY="5" markerUnits="userSpaceOnUse" markerWidth="11" markerHeight="11" orient="auto"><circle cx="5" cy="5" r="5" class="arrowMarkerPath" style="stroke-width: 1; stroke-dasharray: 1, 0;"></circle></marker>
<g class="root">
<g class="clusters"><g class="cluster" id="Review" data-look="classic"><rect style="" x="8" y="8" width="220" height="294"></rect><g class="cluster-label" transform="translate(88, 8)"><g><rect class="background" style="stroke: none"></rect><text y="-10.1" style=""><tspan class="text-outer-tspan" x="0" y="-0.1em" dy="1.1em"><tspan font-style="normal" class="text-inner-tspan" font-weight="normal">Review</tspan></tspan></text></g></g></g></g>
<g class="edgePaths"><path d="M118,87L118,136" id="L_A_B_0" class="edge-thickness-normal edge-pattern-solid edge-thickness-normal edge-pattern-solid flowchart-link" style=";" data-edge="true" data-et="edge" data-id="L_A_B_0" marker-end="url(#mermaid-block-1_flowchart-v2-pointEnd)"></path></g>
<g class="edgeLabels"><g class="edgeLabel" transform="translate(118, 112)"><g class="label" data-id="L_A_B_0" transform="translate(-12, -12)"><rect class="background" style="stroke: none" x="-2" y="1" width="28" height="22"></rect><text y="-10.1" style=""><tspan class="text-outer-tspan" x="0" y="-0.1em" dy="1.1em"><tspan font-style="normal" class="text-inner-tspan" font-weight="normal">yes</tspan></tspan></text></g></g></g>
<g class="nodes">
<g class="node default" id="flowchart-A-0" data-look="classic" transform="translate(118, 64)"><rect class="basic label-container" style="" x="-42" y="-23" width="84" height="46"></rect><g class="label" style="" transform="translate(0, -8)"><rect></rect><g><rect class="background" style="stroke: none"></rect><text y="-10.1" style=""><tspan class="text-outer-tspan" x="0" y="-0.1em" dy="1.1em"><tspan font-style="normal" class="text-inner-tspan" font-weight="normal">Draft</tspan></tspan></text></g></g></g>
<g class="node default" id="flowchart-B-1" data-look="classic" transform="translate(118, 220)"><polygon points="62,0 124,-62 62,-124 0,-62" class="label-container" transform="translate(-62, 62)" style="fill: #ff0000"></polygon><g class="label" style="" transform="translate(0, -8)"><rect></rect><g><rect class="background" style="stroke: none"></rect><text y="-10.1" style=""><tspan class="text-outer-tspan" x="0" y="-0.1em" dy="1.1em"><tspan font-style="normal" class="text-inner-tspan" font-weight="normal">Ship?</tspan></tspan></text></g></g></g>
<g class="node default" id="flowchart-C-2" data-look="classic" transform="translate(118, 280)"><circle class="basic label-container" style="" r="20" cx="0" cy="0"></circle><g class="label" style="" transform="translate(0, -8)"><rect></rect><g><rect class="background" style="stroke: none"></rect><text y="-10.1" style=""><tspan class="text-outer-tspan" x="0" y="-0.1em" dy="1.1em"><tspan font-style="normal" class="text-inner-tspan" font-weight="normal">Done</tspan></tspan></text></g></g></g>
<g class="node default" id="flowchart-D-3" data-look="classic"><ellipse class="label-container" rx="30" ry="15" style=""></ellipse></g>
<g class="node default" id="flowchart-E-4" data-look="classic"><g class="basic label-container outer-path"><path d="M-30,-15 a15,15 0 0 0 0,30 h60 a15,15 0 0 0 0,-30 Z" stroke="#9370DB" fill="#ECECFF" style=""></path></g><line x1="-30" y1="0" x2="30" y2="0" stroke="#9370DB"></line></g>
</g>
<g class="edgePath"><path d="M10,10L20,20" class="path" marker-end="url(#mermaid-block-1_flowchart-v2-crossEnd)" style="fill: none;"></path></g>
<g class="edgeLabels"><rect class="labelBkg" x="0" y="0" width="10" height="10"></rect></g>
<marker id="mermaid-block-1_flowchart-v2-crossEnd" class="marker cross flowchart-v2"><polygon points="0,0 10,5 0,10"></polygon></marker>
</g></g></svg>`;

const SEQUENCE = `<svg aria-roledescription="sequence" role="graphics-document document" viewBox="-50 -10 500 320" style="max-width: 500px;" xmlns="http://www.w3.org/2000/svg" width="100%" id="mermaid-block-2">
<g><rect x="200" y="250" fill="#eaeaea" stroke="#666" width="150" height="65" name="Teammate" rx="3" ry="3" class="actor actor-bottom"></rect><text x="275" y="282.5" dominant-baseline="central" alignment-baseline="central" class="actor actor-box" style="text-anchor: middle; font-size: 16px; font-weight: 400;"><tspan x="275" dy="0">Teammate</tspan></text></g>
<g><rect x="0" y="250" fill="#eaeaea" stroke="#666" width="150" height="65" name="Author" rx="3" ry="3" class="actor actor-bottom"></rect><text x="75" y="282.5" dominant-baseline="central" alignment-baseline="central" class="actor actor-box" style="text-anchor: middle; font-size: 16px; font-weight: 400;"><tspan x="75" dy="0">Author</tspan></text></g>
<g><line id="actor1" x1="275" y1="65" x2="275" y2="250" class="actor-line 200" stroke-width="0.5px" stroke="#999" name="Teammate"></line><g id="root-1"><rect x="200" y="0" fill="#eaeaea" stroke="#666" width="150" height="65" name="Teammate" rx="3" ry="3" class="actor actor-top"></rect><text x="275" y="32.5" dominant-baseline="central" alignment-baseline="central" class="actor actor-box" style="text-anchor: middle; font-size: 16px; font-weight: 400;"><tspan x="275" dy="0">Teammate</tspan></text></g></g>
<g><line id="actor0" x1="75" y1="65" x2="75" y2="250" class="actor-line 200" stroke-width="0.5px" stroke="#999" name="Author"></line><g id="root-0"><rect x="0" y="0" fill="#eaeaea" stroke="#666" width="150" height="65" name="Author" rx="3" ry="3" class="actor actor-top"></rect><text x="75" y="32.5" dominant-baseline="central" alignment-baseline="central" class="actor actor-box" style="text-anchor: middle; font-size: 16px; font-weight: 400;"><tspan x="75" dy="0">Author</tspan></text></g></g>
<style>#mermaid-block-2{font-family:sans-serif;fill:#333;}#mermaid-block-2 .actor{stroke:#ccc;fill:#ECECFF;}#mermaid-block-2 text.actor&gt;tspan{fill:black;}</style>
<g></g>
<defs><marker id="mermaid-block-2-arrowhead" refX="7.9" refY="5" markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="12" orient="auto-start-reverse"><path d="M -1 0 L 10 5 L 0 10 z"></path></marker></defs>
<defs><marker id="mermaid-block-2-crosshead" markerWidth="15" markerHeight="8" orient="auto" refX="4" refY="4.5"><path fill="none" stroke="#000000" style="stroke-dasharray: 0, 0;" stroke-width="1pt" d="M 1,2 L 6,7 M 6,2 L 1,7"></path></marker></defs>
<defs><marker id="mermaid-block-2-filled-head" refX="15.5" refY="7" markerWidth="20" markerHeight="28" orient="auto"><path d="M 18,7 L9,13 L14,7 L9,1 Z"></path></marker></defs>
<g><rect x="270" y="113" fill="#EDF2AE" stroke="#666" width="10" height="70" class="activation0"></rect></g>
<g><line x1="20" y1="90" x2="430" y2="90" class="loopLine"></line><polygon points="20,90 70,90 70,103 61.6,110 20,110" class="labelBox"></polygon><text x="45" y="103" text-anchor="middle" dominant-baseline="middle" alignment-baseline="middle" class="labelText" style="font-size: 16px; font-weight: 400;">loop</text></g>
<g><rect x="300" y="120" fill="#EDF2AE" stroke="#666" width="150" height="39" class="note"></rect><text x="375" y="125" text-anchor="middle" dominant-baseline="middle" alignment-baseline="middle" class="noteText" dy="1em" style="font-size: 16px; font-weight: 400;"><tspan x="375">Reads each change</tspan></text></g>
<text x="174" y="80" text-anchor="middle" dominant-baseline="middle" alignment-baseline="middle" class="messageText" dy="1em" style="font-size: 16px; font-weight: 400;">Send the draft</text>
<line x1="76" y1="113" x2="266" y2="113" class="messageLine0" stroke-width="2" stroke="none" marker-end="url(#mermaid-block-2-arrowhead)" style="fill: none;"></line>
<text x="177" y="174" text-anchor="middle" dominant-baseline="middle" alignment-baseline="middle" class="messageText" dy="1em" style="font-size: 16px; font-weight: 400;">Comments</text>
<line x1="274" y1="207" x2="79" y2="207" class="messageLine1" stroke-width="2" stroke="none" style="stroke-dasharray: 3, 3; fill: none;" marker-end="url(#mermaid-block-2-filled-head)"></line>
<path d="M 76,230 C 150,230 200,230 270,230" class="messageLine0" stroke-width="2" stroke="none" marker-end="url(#mermaid-block-2-crosshead)" style="fill: none;"></path>
<g><rect x="0" y="0" fill="rgb(200, 150, 255)" width="450" height="300" class="rect"></rect><text x="225" y="10" class="text">Team</text></g>
<g class="actor-man actor-top" name="Reviewer" style="stroke: #9370DB;"><line id="actor-man-torso3" x1="500" y1="25" x2="500" y2="45"></line><line id="actor-man-arms3" x1="482" y1="33" x2="518" y2="33"></line><line x1="482" y1="60" x2="500" y2="45"></line><circle cx="500" cy="10" r="15"></circle><text x="500" y="70" class="actor actor-man"><tspan x="500">Reviewer</tspan></text></g>
<g class="actor actor-top"><path d="M 600,10 a 10,5 0 0 0 0,40 h 50 a 10,5 0 0 0 0,-40 Z"></path><text x="625" y="30" class="actor actor-box"><tspan x="625">Store</tspan></text></g>
<defs><marker id="mermaid-block-2-sequencenumber" refX="15" refY="15" markerWidth="60" markerHeight="40" orient="auto"><circle cx="15" cy="15" r="6"></circle></marker></defs>
<line x1="76" y1="113" x2="76" y2="113" stroke-width="0" marker-start="url(#mermaid-block-2-sequencenumber)"></line>
<text x="76" y="117" font-family="sans-serif" font-size="12px" text-anchor="middle" class="sequenceNumber">1</text>
<g><line x1="20" y1="150" x2="430" y2="150" class="loopLine" style="stroke-dasharray: 3, 3;"></line><text x="225" y="95" class="loopText"><tspan x="225">[each change]</tspan></text><text x="225" y="155" class="sectionTitle">[otherwise]</text></g>
</svg>`;

// A class diagram. No `COLOUR_RULES` entry targets its boxes and lines, so only
// the generic shape, line and text rules colour them, while the marker rules
// colour its line ends. Its line-end markers
// are Mermaid's, ids included: the `-margin` and colour-suffixed ids are
// variants Mermaid also draws.
const CLASS = `<svg id="mermaid-block-3" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width: 200px;" viewBox="0 0 200 200" aria-roledescription="class">
<style>#mermaid-block-3 g.classGroup rect{fill:#ECECFF;stroke:#9370DB;}#mermaid-block-3 .relation{stroke:#333;fill:none;}</style>
<defs><marker id="mermaid-block-3_class-extensionStart" class="marker extension class"><path d="M 1,7 L18,13 V 1 Z"></path></marker></defs>
<marker id="mermaid-block-3_class-extensionStart-margin" class="marker extension class"><polygon points="10,7 18,13 18,1" style="stroke-width: 2;"></polygon></marker>
<defs><marker id="mermaid-block-3_class-aggregationEnd" class="marker aggregation class"><path d="M 18,7 L9,13 L1,7 L9,1 Z"></path></marker></defs>
<defs><marker id="mermaid-block-3_class-aggregationEnd_ff0000" class="marker aggregation class"><path d="M 18,7 L9,13 L1,7 L9,1 Z"></path></marker></defs>
<defs><marker id="mermaid-block-3_class-lollipopStart" class="marker lollipop class"><circle fill="transparent" cx="7" cy="7" r="6"></circle></marker></defs>
<defs><marker id="mermaid-block-3_class-compositionEnd" class="marker composition class"><path d="M 18,7 L9,13 L1,7 L9,1 Z"></path></marker></defs>
<defs><marker id="mermaid-block-3_class-dependencyEnd" class="marker dependency class"><path d="M 18,7 L9,13 L14,7 L9,1 Z"></path></marker></defs>
<g class="classGroup"><rect x="0" y="0" width="100" height="60" style=""></rect><line x1="0" y1="20" x2="100" y2="20" class="divider"></line><text x="50" y="12"><tspan x="50">Repo</tspan></text></g>
<path d="M50,60L50,120" class="relation" style="fill: none;" marker-start="url(#mermaid-block-3_class-extensionStart)"></path>
<polyline points="50,120 80,150 120,150" class="relation"></polyline>
<circle cx="50" cy="130" r="5" class="lollipop"></circle>
</svg>`;

// An ER diagram's line ends, which Mermaid's `.marker` rule draws hollow, and a
// requirement diagram's contains marker, whose circle Mermaid leaves unfilled.
const ER = `<svg id="mermaid-block-4" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width: 200px;" viewBox="0 0 200 200" aria-roledescription="er">
<style>#mermaid-block-4 .marker{fill:none !important;stroke:#333 !important;}</style>
<defs><marker id="mermaid-block-4_er-onlyOneStart" class="marker onlyOne er"><path d="M9,0 L9,18 M15,0 L15,18"></path></marker></defs>
<defs><marker id="mermaid-block-4_er-zeroOrOneEnd" class="marker zeroOrOne er"><circle fill="white" cx="9" cy="9" r="6"></circle><path d="M21,0 L21,18"></path></marker></defs>
<defs><marker id="mermaid-block-4_er-oneOrMoreEnd" class="marker oneOrMore er"><path d="M3,9 L3,27 M9,18 Q27,0 45,18 Q27,36 9,18"></path></marker></defs>
<defs><marker id="mermaid-block-4_er-zeroOrMoreStart" class="marker zeroOrMore er"><circle fill="white" cx="48" cy="18" r="6"></circle><path d="M0,18 Q18,0 36,18 Q18,36 0,18"></path></marker></defs>
<defs><marker id="mermaid-block-4_requirement-requirement_containsStart"><g><circle cx="10" cy="10" r="9" fill="none"></circle><line x1="1" x2="19" y1="10" y2="10"></line></g></marker></defs>
<g class="node default" id="entity-CUSTOMER"><rect class="basic label-container" style="" x="-50" y="-20" width="100" height="40"></rect><g class="label"><text><tspan class="text-outer-tspan">CUSTOMER</tspan></text></g></g>
<path d="M0,20L0,80" class="relationshipLine" marker-start="url(#mermaid-block-4_er-onlyOneStart)" style="fill: none;"></path>
</svg>`;

// Flowchart line ends that Mermaid's arrow map marks unfilled.
const OPEN_HEADS = `<svg id="mermaid-block-5" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width: 200px;" viewBox="0 0 200 200" aria-roledescription="flowchart-v2">
<style>#mermaid-block-5 .arrowMarkerPath{fill:#333;}</style>
<marker id="mermaid-block-5_flowchart-v2-openArrowEnd" class="marker openArrow flowchart-v2"><path d="M 1 1 L 11 6 L 1 11" class="arrowMarkerPath" style="fill: none;"></path></marker>
<marker id="mermaid-block-5_flowchart-v2-hollowCircleStart" class="marker hollowCircle flowchart-v2"><circle cx="5" cy="5" r="3.6" class="arrowMarkerPath" style="fill: none;"></circle></marker>
<marker id="mermaid-block-5_flowchart-v2-hierarchyEnd" class="marker hierarchy flowchart-v2"><path d="M 0 0 L 6 5 L 0 10 M 4 0 L 10 5 L 4 10" class="arrowMarkerPath" style="fill: none;"></path></marker>
<text x="10" y="10"><tspan>Open</tspan></text>
</svg>`;

// A pie chart, whose slices carry their colour as a `fill` attribute, and a
// mindmap node box drawn as a path that Mermaid fills from its stylesheet.
const PIE = `<svg id="mermaid-block-6" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width: 300px;" viewBox="0 0 300 200" aria-roledescription="pie">
<style>#mermaid-block-6 .pieCircle{stroke:black;}#mermaid-block-6 .section-0 .node-bkg{fill:#ECECFF;}</style>
<g transform="translate(100,100)"><path d="M0,-80A80,80,0,0,1,0,80L0,0Z" fill="#8b5cf6" class="pieCircle"></path><path d="M0,80A80,80,0,0,1,0,-80L0,0Z" fill="#22d3ee" class="pieCircle"></path><text transform="translate(40,0)" class="slice" style="text-anchor: middle;">50%</text></g>
<g class="mindmap-node section-0"><path class="node-bkg node-default" d="M-40 15 v-30 h80 v30 Z"></path><line class="node-line-0" x1="-40" y1="15" x2="40" y2="15"></line><text><tspan class="text-outer-tspan">Root</tspan></text></g>
</svg>`;

const DIAGRAMS = { flowchart: FLOWCHART, sequence: SEQUENCE, class: CLASS, er: ER, openHeads: OPEN_HEADS, pie: PIE };
type Kind = keyof typeof DIAGRAMS;
const KINDS = Object.keys(DIAGRAMS) as Kind[];

const blocks = readTokenBlocks();
const dark = themeTokens(blocks, 'dark');
const TEXT = resolveToken(dark, '--color-text');
const RAISED = resolveToken(dark, '--color-surface-raised');
const BORDER = resolveToken(dark, '--color-border-strong');
const MUTED = resolveToken(dark, '--color-text-muted');

const root = document.documentElement;

beforeEach(() => {
  for (const [token, value] of Object.entries({
    '--color-text': TEXT,
    '--color-surface-raised': RAISED,
    '--color-border-strong': BORDER,
    '--color-text-muted': MUTED,
  })) {
    root.style.setProperty(token, value);
  }
  mermaid.parse.mockResolvedValue(true);
  mermaid.render.mockImplementation(async (_id, source) => ({ svg: DIAGRAMS[source as keyof typeof DIAGRAMS] }));
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  root.removeAttribute('style');
});

/** Draws `kind` and returns the inserted SVG. */
async function drawn(kind: Kind): Promise<SVGSVGElement> {
  const { container } = render(<MermaidBlock source={kind} />);
  await act(async () => {});
  return container.querySelector('svg')!;
}

/** Every element matching `selector`, failing when there is none so a row can't pass on nothing. */
function all(svg: SVGSVGElement, selector: string): Element[] {
  const found = [...svg.querySelectorAll(selector)];
  expect(found.length, selector).toBeGreaterThan(0);
  return found;
}

function expectColours(elements: Element[], fill: string | undefined, stroke: string | undefined) {
  for (const element of elements) {
    if (fill !== undefined) expect(element.getAttribute('fill'), element.outerHTML).toBe(fill);
    if (stroke !== undefined) expect(element.getAttribute('stroke'), element.outerHTML).toBe(stroke);
  }
}

describe('MermaidBlock token colours', () => {
  it('uses four different dark theme values, so a part given the wrong token fails', () => {
    expect(new Set([TEXT, RAISED, BORDER, MUTED]).size).toBe(4);
    for (const value of [TEXT, RAISED, BORDER, MUTED]) expect(value).toMatch(/^#[0-9a-f]{3,6}$/i);
  });

  it.each(KINDS)('fills every text and tspan in the %s with --color-text and no stroke', async (kind) => {
    const svg = await drawn(kind);
    expectColours(all(svg, 'text'), TEXT, 'none');
    expectColours(all(svg, 'tspan'), TEXT, 'none');
  });

  // Each row names a part, the selector that finds it in the fixture, and the
  // fill and stroke it must get. A row whose selector finds nothing fails.
  it.each<[Kind, string, string, string, string]>([
    ['flowchart', 'rect, diamond, circle and ellipse nodes', '.node > rect.label-container, .node > polygon, .node > circle, .node > ellipse', RAISED, BORDER],
    ['flowchart', 'the subgraph box', '.cluster > rect', RAISED, BORDER],
    ['flowchart', 'a node drawn as a path', '.node > g.label-container > path', RAISED, BORDER],
    ['flowchart', 'a line inside a node', '.node > line', RAISED, BORDER],
    ['flowchart', 'edges', '.flowchart-link, g.edgePath > path', 'none', MUTED],
    ['flowchart', 'arrow heads drawn as path, circle and polygon', 'marker path, marker circle, marker polygon', MUTED, MUTED],
    ['flowchart', 'the boxes behind labels', '.node .label rect, .cluster-label rect, .edgeLabel rect, .labelBkg', RAISED, 'none'],
    ['sequence', 'top actor boxes', 'rect.actor-top', RAISED, BORDER],
    ['sequence', 'bottom actor boxes', 'rect.actor-bottom', RAISED, BORDER],
    ['sequence', 'notes, activation bars and loop labels', 'rect.note, rect.activation0, polygon.labelBox', RAISED, BORDER],
    ['sequence', 'a stick-figure actor', '.actor-man > circle, .actor-man > line', RAISED, BORDER],
    ['sequence', 'an actor drawn as a path', 'g.actor > path', RAISED, BORDER],
    ['sequence', 'a rect or box block', 'rect.rect', RAISED, BORDER],
    ['sequence', 'messages drawn as line and path', 'line.messageLine0, line.messageLine1, path.messageLine0', 'none', MUTED],
    ['sequence', 'lifelines, loop borders and the dashed divider', '.actor-line, .loopLine', 'none', MUTED],
    ['sequence', 'arrow, cross and filled heads', "marker:not([id$='-sequencenumber']) path", MUTED, MUTED],
    ['sequence', 'the autonumber circle', "marker[id$='-sequencenumber'] circle", RAISED, MUTED],
    ['sequence', 'the line that carries the autonumber', "line[marker-start*='sequencenumber']", 'none', MUTED],
    ['class', 'shapes, with no class-specific rule', 'g.classGroup > rect, svg > circle', RAISED, BORDER],
    ['class', 'lines, with no class-specific rule', 'path.relation, line.divider, polyline', 'none', MUTED],
    // Hollow line ends stay hollow, under every id Mermaid gives them, and the
    // filled ones beside them stay filled.
    ['class', 'inheritance triangles, plain and margin', "marker[id*='-extension'] path, marker[id*='-extension'] polygon", 'none', MUTED],
    ['class', 'aggregation diamonds, plain and colour-suffixed', "marker[id*='-aggregation'] path", 'none', MUTED],
    ['class', 'the lollipop circle', "marker[id*='-lollipop'] circle", RAISED, MUTED],
    ['class', 'composition and dependency heads, which Mermaid fills', "marker[id*='-composition'] path, marker[id*='-dependency'] path", MUTED, MUTED],
    ['er', "crow's feet and their bars", 'marker path', 'none', MUTED],
    ['er', 'the zero circles Mermaid fills white', 'marker circle', 'none', MUTED],
    ['er', 'the entity box', '.node > rect', RAISED, BORDER],
    ['openHeads', 'open arrows, hollow circles and hierarchy heads', 'marker path, marker circle', 'none', MUTED],
    // A path keeps a fill Mermaid gave it as an attribute.
    ['pie', 'pie slices', "path.pieCircle[fill='#8b5cf6']", '#8b5cf6', MUTED],
    ['pie', 'the second pie slice', "path.pieCircle[fill='#22d3ee']", '#22d3ee', MUTED],
    ['pie', 'a mindmap node box drawn as a path', 'path.node-bkg', RAISED, BORDER],
    ['pie', 'the line under a mindmap node', 'line.node-line-0', 'none', MUTED],
  ])('colours the %s %s', async (kind, _part, selector, fill, stroke) => {
    const svg = await drawn(kind);
    expectColours(all(svg, selector), fill, stroke);
  });

  it('gives the autonumber, loop, section and stick-figure labels the text colour', async () => {
    const svg = await drawn('sequence');
    expectColours(all(svg, 'text.sequenceNumber, text.loopText, text.sectionTitle, text.actor-man, text.text'), TEXT, 'none');
  });

  it('strips styles and colours the new SVG again when the source changes', async () => {
    const { container, rerender } = render(<MermaidBlock source="flowchart" />);
    await act(async () => {});
    expect(container.querySelector('svg')?.getAttribute('aria-roledescription')).toBe('flowchart-v2');

    rerender(<MermaidBlock source="sequence" />);
    await act(async () => {});
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('aria-roledescription')).toBe('sequence');
    expectColours(all(svg, 'text'), TEXT, 'none');
    expectColours(all(svg, 'rect.actor'), RAISED, BORDER);
    expect(svg.querySelectorAll('style')).toHaveLength(0);
    expect(svg.querySelectorAll('[style]')).toHaveLength(0);
  });

  it.each(KINDS)(
    'leaves no style attribute or <style> element in the %s and changes no class',
    async (kind) => {
      const fixture = new DOMParser().parseFromString(DIAGRAMS[kind], 'image/svg+xml');
      // The fixture really holds what the block must remove.
      expect(fixture.querySelectorAll('style').length).toBeGreaterThan(0);
      expect(fixture.querySelectorAll('[style]').length).toBeGreaterThan(0);

      const svg = await drawn(kind);
      expect(svg.querySelectorAll('style')).toHaveLength(0);
      expect(svg.hasAttribute('style')).toBe(false);
      expect(svg.querySelectorAll('[style]')).toHaveLength(0);

      const classes = (element: Element) => [element, ...element.querySelectorAll('*')].map((el) => el.getAttribute('class'));
      const withoutStyle = (element: Element) => {
        for (const style of element.querySelectorAll('style')) style.remove();
        return element;
      };
      expect(classes(svg)).toEqual(classes(withoutStyle(fixture.documentElement)));
      // The viewBox stays as Mermaid set it, and the size comes from it.
      const viewBox = fixture.documentElement.getAttribute('viewBox')!;
      const [, , width, height] = viewBox.split(' ');
      expect(svg.getAttribute('viewBox')).toBe(viewBox);
      expect(svg.getAttribute('width')).toBe(width);
      expect(svg.getAttribute('height')).toBe(height);
    },
  );

  it('removes the style attribute that a source `style` line gives a node', async () => {
    const svg = await drawn('flowchart');
    expectColours([svg.querySelector('#flowchart-B-1 > polygon')!], RAISED, BORDER);
  });

  it('colours with the values the tokens hold when the block draws', async () => {
    root.style.setProperty('--color-text', '#123456');
    const svg = await drawn('sequence');
    expectColours(all(svg, 'text'), '#123456', undefined);
  });
});
