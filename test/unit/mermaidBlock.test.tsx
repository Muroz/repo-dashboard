// @vitest-environment jsdom
// MermaidBlock draws a document's mermaid fence with the bundled Mermaid in
// strict mode, with SVG text labels and colours from the design tokens, and
// shows the source as code when Mermaid can't draw it (ADR-0049 clauses 7
// and 8). Mermaid itself is mocked: jsdom can't lay out SVG text.

import { readFileSync } from 'node:fs';
import * as stylex from '@stylexjs/stylex';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginsApi } from '../../src/shared/types';
import { DocumentView } from '../../src/renderer/plugins/DocumentView';
import {
  LOCKED_CONFIG_KEYS,
  MERMAID_THEME_TOKENS,
  MermaidBlock,
  readMermaidThemeVariables,
} from '../../src/renderer/plugins/MermaidBlock';

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  parse: vi.fn<(source: string) => Promise<unknown>>(),
  render: vi.fn<(id: string, source: string) => Promise<{ svg: string }>>(),
}));
vi.mock('mermaid', () => ({ default: mermaid }));

const svgFor = (source: string) => `<svg data-source="${source}"><text>drawn</text></svg>`;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const root = document.documentElement;
const tokenNames = Object.values(MERMAID_THEME_TOKENS);

beforeEach(() => {
  mermaid.parse.mockResolvedValue(true);
  mermaid.render.mockImplementation(async (_id, source) => ({ svg: svgFor(source) }));
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  for (const token of tokenNames) root.style.removeProperty(token);
});

/** The diagram's SVG, leaving out icons such as the code block's copy button. */
function diagram(container: HTMLElement): SVGSVGElement | undefined {
  return [...container.querySelectorAll('svg')].find((svg) => !svg.closest('button'));
}

/** Renders and lets every pending draw settle. */
async function renderSettled(element: ReactElement) {
  const result = render(element);
  await act(async () => {});
  return result;
}

describe('MermaidBlock', () => {
  it('initialises Mermaid in strict mode with SVG text labels', async () => {
    await renderSettled(<MermaidBlock source="graph TD; A-->B" />);

    expect(mermaid.initialize).toHaveBeenCalledTimes(1);
    const config = mermaid.initialize.mock.calls[0]![0];
    expect(config).toMatchObject({
      startOnLoad: false,
      securityLevel: 'strict',
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      suppressErrorRendering: true,
      theme: 'base',
    });
  });

  it('names only tokens that tokens.css declares', () => {
    const css = readFileSync('src/renderer/styles/tokens.css', 'utf8');
    for (const token of tokenNames) expect(css).toContain(`${token}:`);
  });

  it('passes the root computed value of each named token as its theme variable', async () => {
    // A distinct value per token, so a variable that reads the wrong token fails.
    const tokenValues = new Map([...new Set(tokenNames)].map((token, index) => [token, `#0000${index}${index}`]));
    for (const [token, value] of tokenValues) {
      // Whitespace around a custom property's value is part of it; the block trims it.
      root.style.setProperty(token, ` ${value} `);
    }

    await renderSettled(<MermaidBlock source="graph TD; A-->B" />);

    const computed = getComputedStyle(root);
    const expected = Object.fromEntries(
      Object.entries(MERMAID_THEME_TOKENS).map(([name, token]) => [name, computed.getPropertyValue(token).trim()]),
    );
    const { themeVariables } = mermaid.initialize.mock.calls[0]![0];
    expect(themeVariables).toEqual(expected);
    expect(themeVariables).toEqual(
      Object.fromEntries(Object.entries(MERMAID_THEME_TOKENS).map(([name, token]) => [name, tokenValues.get(token)])),
    );
  });

  it('reads the values tokens.css sets on the root', async () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/renderer/styles/tokens.css', 'utf8');
    document.head.append(style);
    try {
      await renderSettled(<MermaidBlock source="graph TD; A-->B" />);

      const computed = getComputedStyle(root);
      const { themeVariables } = mermaid.initialize.mock.calls[0]![0];
      for (const [name, token] of Object.entries(MERMAID_THEME_TOKENS)) {
        expect(computed.getPropertyValue(token).trim()).not.toBe('');
        expect(themeVariables[name]).toBe(computed.getPropertyValue(token).trim());
      }
    } finally {
      style.remove();
    }
  });

  it('reads the tokens again each time it draws', async () => {
    root.style.setProperty('--color-text', '#111111');
    const { rerender } = await renderSettled(<MermaidBlock source="graph TD; A-->B" />);
    root.style.setProperty('--color-text', '#222222');
    rerender(<MermaidBlock source="graph TD; A-->C" />);
    await act(async () => {});

    expect(mermaid.initialize.mock.calls.map(([config]) => config.themeVariables.textColor)).toEqual([
      '#111111',
      '#222222',
    ]);
  });

  it('inserts the SVG Mermaid returns for valid source', async () => {
    const source = 'graph TD; A-->B';
    const { container } = await renderSettled(<MermaidBlock source={source} />);

    expect(mermaid.parse).toHaveBeenCalledWith(source);
    expect(mermaid.render).toHaveBeenCalledWith(expect.stringMatching(/^mermaid-block-\d+$/), source);
    expect(diagram(container)!.getAttribute('data-source')).toBe(source);
    expect(container.querySelector('pre')).toBeNull();
  });

  it('gives each draw its own element id', async () => {
    await renderSettled(
      <>
        <MermaidBlock source="graph TD; A-->B" />
        <MermaidBlock source="graph TD; C-->D" />
      </>,
    );
    const ids = mermaid.render.mock.calls.map(([id]) => id);
    expect(new Set(ids).size).toBe(2);
  });

  it('shows invalid source as a code block and no SVG', async () => {
    mermaid.parse.mockRejectedValue(new Error('Parse error on line 1'));
    const source = 'graph TD; A-->';
    const { container } = await renderSettled(<MermaidBlock source={source} />);

    expect(container.querySelector('pre code')!.textContent).toBe(source);
    expect(screen.getByText('mermaid')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy();
    expect(diagram(container)).toBeUndefined();
    expect(mermaid.render).not.toHaveBeenCalled();
  });

  it('shows the source as a code block when Mermaid fails to draw it', async () => {
    mermaid.render.mockRejectedValue(new Error('draw failed'));
    const source = 'graph TD; A-->B';
    const { container } = await renderSettled(<MermaidBlock source={source} />);

    expect(container.querySelector('pre code')!.textContent).toBe(source);
    expect(diagram(container)).toBeUndefined();
  });

  it('keeps the source as text when it holds markup', async () => {
    mermaid.parse.mockRejectedValue(new Error('Parse error'));
    const source = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const { container } = await renderSettled(<MermaidBlock source={source} />);

    expect(container.querySelector('img, script')).toBeNull();
    expect(container.querySelector('pre code')!.textContent).toBe(source);
  });

  it('shows nothing until the draw finishes', () => {
    mermaid.parse.mockReturnValue(new Promise(() => {}));
    const { container } = render(<MermaidBlock source="graph TD; A-->B" />);

    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(container.querySelector('svg, pre')).toBeNull();
  });

  it('ignores a draw that finishes after the source changed', async () => {
    const oldDraw = deferred<{ svg: string }>();
    mermaid.render.mockImplementation((_id, source) =>
      source === 'old' ? oldDraw.promise : Promise.resolve({ svg: svgFor(source) }),
    );

    const { container, rerender } = render(<MermaidBlock source="old" />);
    rerender(<MermaidBlock source="new" />);
    await act(async () => {});
    expect(diagram(container)!.getAttribute('data-source')).toBe('new');
    await act(async () => {
      oldDraw.resolve({ svg: svgFor('old') });
    });

    expect(diagram(container)!.getAttribute('data-source')).toBe('new');
  });

  it('ignores a failure that arrives after the source changed', async () => {
    const oldParse = deferred<unknown>();
    mermaid.parse.mockImplementation((source) => (source === 'old' ? oldParse.promise : Promise.resolve(true)));

    const { container, rerender } = render(<MermaidBlock source="old" />);
    rerender(<MermaidBlock source="new" />);
    await act(async () => {});
    await act(async () => {
      oldParse.reject(new Error('Parse error'));
    });

    expect(diagram(container)!.getAttribute('data-source')).toBe('new');
    expect(container.querySelector('pre')).toBeNull();
  });
});

describe('config from the diagram source', () => {
  type RealMermaid = typeof import('mermaid').default;

  /** The config the block passes to `initialize`, taken from a real render of the block. */
  async function blockConfig() {
    await renderSettled(<MermaidBlock source="graph TD; A-->B" />);
    return mermaid.initialize.mock.calls[0]![0];
  }

  /** Runs `source` through the real Mermaid's config merge and returns the config it ends with. */
  async function mergedConfig(source: string) {
    const real = (await vi.importActual<{ default: RealMermaid }>('mermaid')).default;
    real.initialize(await blockConfig());
    await real.parse(source);
    return real.mermaidAPI.getConfig();
  }

  // The real Mermaid needs a colour in every theme variable, so these rows load the real tokens.
  const tokensStyle = document.createElement('style');
  tokensStyle.textContent = readFileSync('src/renderer/styles/tokens.css', 'utf8');
  beforeEach(() => {
    document.head.append(tokensStyle);
  });
  afterEach(() => {
    tokensStyle.remove();
  });
  const tokenValue = (token: string) => getComputedStyle(root).getPropertyValue(token).trim();

  const front = (config: string) => `---\nconfig:\n${config}\n---\ngraph TD; A-->B`;
  const init = (config: string) => `%%{init: ${config}}%%\ngraph TD; A-->B`;

  // A hostile value for each locked key. Typed as a Record so a key added to
  // LOCKED_CONFIG_KEYS without a row here fails the type check.
  const hostileOverrides: Record<(typeof LOCKED_CONFIG_KEYS)[number], string> = {
    // Emptying `secure` would unlock the keys after it, so the row tries both at once.
    secure: '{"secure": [], "htmlLabels": true}',
    securityLevel: '{"securityLevel": "loose"}',
    startOnLoad: '{"startOnLoad": true}',
    maxTextSize: '{"maxTextSize": 1}',
    suppressErrorRendering: '{"suppressErrorRendering": false}',
    maxEdges: '{"maxEdges": 1}',
    htmlLabels: '{"htmlLabels": true}',
    flowchart: '{"flowchart": {"htmlLabels": true}}',
    theme: '{"theme": "dark"}',
    themeVariables: '{"themeVariables": {"primaryColor": "#ff0000", "lineColor": "#ff0000"}}',
    themeCSS: '{"themeCSS": ".node rect { fill: red; }"}',
    themeCss: '{"themeCss": ".node rect { fill: red; }"}',
    fontFamily: '{"fontFamily": "Comic Sans MS"}',
    fontSize: '{"fontSize": 40}',
    altFontFamily: '{"altFontFamily": "Comic Sans MS"}',
    darkMode: '{"darkMode": true}',
    dompurifyConfig: '{"dompurifyConfig": {"ADD_TAGS": ["script"]}}',
  };

  // JSON is YAML flow syntax, so each override also works as a front-matter `config:` value.
  const hostileSources = Object.entries(hostileOverrides).flatMap(([key, json]) => [
    [key, 'an init directive', init(json)],
    [key, 'an initialize directive', `%%{initialize: ${json}}%%\ngraph TD; A-->B`],
    [key, 'front matter', `---\nconfig: ${json}\n---\ngraph TD; A-->B`],
  ]);

  it.each(hostileSources)('ignores %s in %s: %s', async (_key, _kind, source) => {
    const baseline = await mergedConfig('graph TD; A-->B');
    const config = await mergedConfig(source);

    // The rows' keys, not LOCKED_CONFIG_KEYS, so a key dropped from that list fails here.
    for (const key of Object.keys(hostileOverrides)) {
      expect((config as Record<string, unknown>)[key], key).toEqual((baseline as Record<string, unknown>)[key]);
    }
  });

  it.each([
    ['an init directive', init('{"htmlLabels": true}')],
    ['front matter', front('  flowchart:\n    htmlLabels: true')],
    ['front matter', front('  themeVariables:\n    primaryColor: "#ff0000"\n    lineColor: "#ff0000"')],
  ])('keeps the block values and token colours against %s: %s', async (_kind, source) => {
    const config = await mergedConfig(source);

    expect(config.htmlLabels).toBe(false);
    expect(config.flowchart?.htmlLabels).toBe(false);
    expect(config.securityLevel).toBe('strict');
    expect(config.themeCSS).toBeUndefined();
    expect((config as Record<string, unknown>).themeCss).toBeUndefined();
    expect(config.theme).toBe('base');
    expect(config.darkMode).not.toBe(true);
    expect(config.fontFamily).not.toBe('Comic Sans MS');
    expect(config.themeVariables?.primaryColor).toBe(tokenValue(MERMAID_THEME_TOKENS.primaryColor));
    expect(config.themeVariables?.lineColor).toBe(tokenValue(MERMAID_THEME_TOKENS.lineColor));
  });

  it('still parses ordinary source and applies unlocked directive keys', async () => {
    const plain = await mergedConfig('graph TD; A-->B');
    expect(plain).toMatchObject({
      secure: [...LOCKED_CONFIG_KEYS],
      securityLevel: 'strict',
      startOnLoad: false,
      suppressErrorRendering: true,
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      theme: 'base',
    });
    expect(plain.themeVariables?.primaryColor).toBe(tokenValue(MERMAID_THEME_TOKENS.primaryColor));

    const wrapped = await mergedConfig(init('{"wrap": true}'));
    expect(wrapped.wrap).toBe(true);
    expect(wrapped.htmlLabels).toBe(false);
  });

  it('keeps the token font against a serif, size 40 init directive', async () => {
    const config = await mergedConfig(init('{"fontFamily": "serif", "fontSize": 40}'));

    expect(tokenValue(MERMAID_THEME_TOKENS.fontFamily)).not.toBe('');
    expect(config.fontFamily).toBe(tokenValue(MERMAID_THEME_TOKENS.fontFamily));
    expect(config.fontSize).toBe(tokenValue(MERMAID_THEME_TOKENS.fontSize));
  });
});

describe('the size, font and frame of a drawn diagram', () => {
  const TEXT_SVG = '<text>A</text><g><text><tspan>B</tspan></text></g>';
  const svgWith = (attributes: string, body = TEXT_SVG) =>
    `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;

  /** Draws `svg` as Mermaid's result for any source and returns the inserted SVG. */
  async function drawnSvg(svg: string, source = 'graph TD; A-->B') {
    mermaid.render.mockResolvedValue({ svg });
    const { container } = await renderSettled(<MermaidBlock source={source} />);
    return diagram(container)!;
  }

  it.each([
    ['spaces', '-50 -10 500 320', '500', '320'],
    ['commas', '0,0,200,100', '200', '100'],
    ['commas, spaces and padding', ' 0, 0 ,12.5  7.25 ', '12.5', '7.25'],
  ])('sets width and height from a viewBox split by %s', async (_kind, viewBox, width, height) => {
    const svg = await drawnSvg(svgWith(`viewBox="${viewBox}" width="100%"`));

    expect(svg.getAttribute('width')).toBe(width);
    expect(svg.getAttribute('height')).toBe(height);
  });

  it.each([
    ['no viewBox', ''],
    ['too few numbers', 'viewBox="0 0 100"'],
    ['too many numbers', 'viewBox="0 0 100 50 5"'],
    ['a value that is not a number', 'viewBox="0 0 abc 50"'],
    ['a non-finite width', 'viewBox="0 0 Infinity 50"'],
    ['a non-finite height', 'viewBox="0 0 100 NaN"'],
    ['a non-finite origin', 'viewBox="Infinity 0 100 50"'],
    ['a zero width', 'viewBox="0 0 0 50"'],
    ['a negative width', 'viewBox="0 0 -100 50"'],
    ['a zero height', 'viewBox="0 0 100 0"'],
    ['a negative height', 'viewBox="0 0 100 -50"'],
    ['an empty viewBox', 'viewBox=""'],
  ])('keeps the width and height Mermaid gave and shows the diagram for %s', async (_kind, viewBox) => {
    const svg = await drawnSvg(svgWith(`${viewBox} width="100%" height="77"`));

    expect(svg.getAttribute('width')).toBe('100%');
    expect(svg.getAttribute('height')).toBe('77');
    expect(svg.textContent).toBe('AB');
  });

  it('sizes the new SVG from its own viewBox when the source changes', async () => {
    mermaid.render.mockImplementation(async (_id, source) => ({
      svg: {
        small: svgWith('viewBox="0 0 120 80" width="100%"'),
        large: svgWith('viewBox="0 0 640 480" width="100%"'),
        unsized: svgWith('viewBox="0 0 0 0" width="100%"'),
      }[source]!,
    }));
    const { container, rerender } = await renderSettled(<MermaidBlock source="small" />);
    expect(diagram(container)!.getAttribute('width')).toBe('120');
    expect(diagram(container)!.getAttribute('height')).toBe('80');

    rerender(<MermaidBlock source="large" />);
    await act(async () => {});
    expect(diagram(container)!.getAttribute('width')).toBe('640');
    expect(diagram(container)!.getAttribute('height')).toBe('480');

    // An SVG whose viewBox doesn't parse gets no size left over from the last one.
    rerender(<MermaidBlock source="unsized" />);
    await act(async () => {});
    expect(diagram(container)!.getAttribute('width')).toBe('100%');
    expect(diagram(container)!.hasAttribute('height')).toBe(false);
  });

  it('passes the token font family and size to Mermaid as top-level config', async () => {
    root.style.setProperty('--font-family-sans', 'Token Sans, sans-serif');
    root.style.setProperty('--font-size-md', '13px');
    await renderSettled(<MermaidBlock source="graph TD; A-->B" />);

    const { fontFamily, fontSize } = readMermaidThemeVariables();
    expect(fontFamily).toBe('Token Sans, sans-serif');
    expect(fontSize).toBe('13px');
    const config = mermaid.initialize.mock.calls[0]![0];
    expect(config.fontFamily).toBe(fontFamily);
    expect(config.fontSize).toBe(fontSize);
    expect(config).toMatchObject({ securityLevel: 'strict', htmlLabels: false });
  });

  it('sets the font it passed to Mermaid on every text element as attributes', async () => {
    root.style.setProperty('--font-family-sans', 'Token Sans, sans-serif');
    root.style.setProperty('--font-size-md', '13px');
    const svg = await drawnSvg(
      svgWith('viewBox="0 0 10 10"', '<text font-family="serif" font-size="40">A</text><g><text>B</text></g>'),
    );

    const { fontFamily, fontSize } = mermaid.initialize.mock.calls[0]![0];
    const texts = [...svg.querySelectorAll('text')];
    expect(texts).toHaveLength(2);
    for (const text of texts) {
      expect(text.getAttribute('font-family')).toBe(fontFamily);
      expect(text.getAttribute('font-size')).toBe(fontSize);
    }
  });

  it('draws the token font when the source asks for serif at size 40', async () => {
    root.style.setProperty('--font-family-sans', 'Token Sans, sans-serif');
    root.style.setProperty('--font-size-md', '13px');
    const source = '%%{init: {"fontFamily": "serif", "fontSize": 40}}%%\nsequenceDiagram\n  A->>B: hi';
    // The mock writes the directive's font into the SVG, as if Mermaid had obeyed it.
    const svg = await drawnSvg(
      svgWith('viewBox="0 0 10 10"', '<text font-family="serif" font-size="40" style="font-size: 40px">A</text>'),
      source,
    );

    expect(mermaid.render).toHaveBeenCalledWith(expect.any(String), source);
    const text = svg.querySelector('text')!;
    expect(text.getAttribute('font-family')).toBe('Token Sans, sans-serif');
    expect(text.getAttribute('font-size')).toBe('13px');
  });

  it('locks fontSize besides every key it locked before', () => {
    expect([...LOCKED_CONFIG_KEYS]).toEqual(
      expect.arrayContaining([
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
      ]),
    );
  });

  it('leaves no style attribute or <style> element after it sizes and sets the font', async () => {
    const svg = await drawnSvg(
      svgWith(
        'viewBox="0 0 10 10" style="max-width: 10px;"',
        '<style>text{font-size:40px}</style><g style="fill:red"><text style="font-size: 16px">A</text><rect style=""/></g>',
      ),
    );

    expect(svg.getAttribute('width')).toBe('10');
    expect(svg.querySelector('text')!.getAttribute('font-size')).not.toBeNull();
    expect(svg.querySelectorAll('style')).toHaveLength(0);
    expect(svg.hasAttribute('style')).toBe(false);
    expect(svg.querySelectorAll('[style]')).toHaveLength(0);
  });

  // StyleX names an atomic class after its property and value, so these copies
  // give the classes the block's own styles must produce.
  const expected = stylex.create({
    diagram: {
      color: 'var(--color-text)',
      maxWidth: '100%',
      overflowX: 'auto',
    },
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
  const classesOf = (props: { className?: string | undefined }) => (props.className ?? '').split(' ').filter(Boolean);
  const DIAGRAM = classesOf(stylex.props(expected.diagram));
  // The frame's own classes; `overflowX` is in both styles, so it doesn't tell them apart.
  const FRAME_ONLY = classesOf(stylex.props(expected.frame)).filter((name) => !DIAGRAM.includes(name));
  // Other components share single classes such as `display: flex`, so an
  // element counts as framed only when it carries every frame class.
  const framed = (container: HTMLElement) =>
    [...container.querySelectorAll('*')].filter((element) => FRAME_ONLY.every((name) => element.classList.contains(name)));

  it('frames the container of a drawn diagram', async () => {
    const svg = await drawnSvg(svgWith('viewBox="0 0 10 10"'));
    const box = svg.parentElement!;

    expect(FRAME_ONLY.length).toBeGreaterThanOrEqual(6);
    expect([...box.classList]).toEqual(expect.arrayContaining([...DIAGRAM, ...FRAME_ONLY]));
    expect(framed(box.parentElement!)).toEqual([box]);
  });

  it('shows the busy box with the diagram style and no frame until the draw finishes', () => {
    mermaid.parse.mockReturnValue(new Promise(() => {}));
    const { container } = render(<MermaidBlock source="graph TD; A-->B" />);

    const busy = container.querySelector('[aria-busy="true"]')!;
    expect(busy.className).toBe(stylex.props(expected.diagram).className);
    expect(framed(container)).toEqual([]);
  });

  it('shows a source that fails to draw as code with no frame', async () => {
    mermaid.render.mockRejectedValue(new Error('draw failed'));
    const { container } = await renderSettled(<MermaidBlock source="graph TD; A-->B" />);

    expect(container.querySelector('pre code')).not.toBeNull();
    expect(framed(container)).toEqual([]);
  });
});

describe('DocumentView with a mermaid fence', () => {
  it('draws the fence through MermaidBlock instead of a code block', async () => {
    const openLink = vi.fn<PluginsApi['openLink']>();
    const source = 'graph TD\n  A-->B';
    const { container } = await renderSettled(
      <DocumentView markdown={`Before\n\n\`\`\`mermaid\n${source}\n\`\`\``} openLink={openLink} />,
    );

    expect(mermaid.initialize).toHaveBeenCalledWith(expect.objectContaining({ securityLevel: 'strict' }));
    expect(mermaid.parse).toHaveBeenCalledWith(source);
    expect(diagram(container)!.getAttribute('data-source')).toBe(source);
    expect(container.querySelector('pre')).toBeNull();
  });
});
