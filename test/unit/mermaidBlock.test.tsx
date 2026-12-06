// @vitest-environment jsdom
// MermaidBlock draws a document's mermaid fence with the bundled Mermaid in
// strict mode, with SVG text labels and colours from the design tokens, and
// shows the source as code when Mermaid can't draw it (ADR-0049 clauses 7
// and 8). Mermaid itself is mocked: jsdom can't lay out SVG text.

import { readFileSync } from 'node:fs';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginsApi } from '../../src/shared/types';
import { DocumentView } from '../../src/renderer/plugins/DocumentView';
import { LOCKED_CONFIG_KEYS, MERMAID_THEME_TOKENS, MermaidBlock } from '../../src/renderer/plugins/MermaidBlock';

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
