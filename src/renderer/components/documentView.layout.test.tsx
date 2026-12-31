// The document primitive measured in Chromium: headings take the document
// heading tokens and stay below a page section heading, running text keeps a
// 72ch line and the document line height, and code, tables and Mermaid
// diagrams keep the document's full width (ADR-0070 clauses 7 to 9).

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINE_HEIGHT_DOCUMENT } from '../../../test/layout/documentTokens';
import type { PluginsApi } from '../../shared/types';
import { DocumentView } from '../plugins/DocumentView';

afterEach(cleanup);

/** What `font-size: var(token)` computes to, in pixels. */
function resolvedFontSize(token: string): number {
  const probe = document.createElement('div');
  probe.style.setProperty('font-size', `var(${token})`);
  document.body.append(probe);
  const value = getComputedStyle(probe).fontSize;
  probe.remove();
  expect(value).not.toBe('');
  return parseFloat(value);
}

const LONG_TEXT = Array.from({ length: 60 }, () => 'measure').join(' ');

const MARKDOWN = [
  '# One',
  '## Two',
  '### Three',
  '#### Four',
  '##### Five',
  '###### Six',
  '',
  LONG_TEXT,
  '',
  `- ${LONG_TEXT}`,
  '',
  `> ${LONG_TEXT}`,
  '',
  '```sh',
  'echo hi',
  '```',
  '',
  '| A | B |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  '```mermaid',
  'graph TD',
  '  A --> B',
  '```',
].join('\n');

/** The document root and its blocks, in the order `MARKDOWN` writes them. */
function renderDocument() {
  const { container } = render(
    <DocumentView markdown={MARKDOWN} openLink={vi.fn<PluginsApi['openLink']>().mockResolvedValue({ ok: true })} />,
  );
  const root = container.firstElementChild as HTMLElement;
  const blocks = [...root.children] as HTMLElement[];
  expect(blocks).toHaveLength(12);
  const at = (index: number) => blocks[index]!;
  return {
    root,
    headings: blocks.slice(0, 6),
    paragraph: at(6),
    list: at(7),
    quote: at(8),
    code: at(9),
    table: at(10),
    mermaid: at(11),
  };
}

describe('document headings', () => {
  it('sizes Markdown H1 to H4 from the doc heading tokens and H5 and H6 from doc-h4', () => {
    const { headings } = renderDocument();
    const expected = [
      '--font-size-doc-h1',
      '--font-size-doc-h2',
      '--font-size-doc-h3',
      '--font-size-doc-h4',
      '--font-size-doc-h4',
      '--font-size-doc-h4',
    ].map(resolvedFontSize);
    expect(headings.map((heading) => parseFloat(getComputedStyle(heading!).fontSize))).toEqual(expected);
  });

  it('keeps every document heading smaller than a page section heading', () => {
    const { headings } = renderDocument();
    const section = resolvedFontSize('--font-size-section-heading');
    for (const heading of headings) {
      expect(parseFloat(getComputedStyle(heading!).fontSize)).toBeLessThan(section);
    }
  });
});

describe('document text measure', () => {
  it('limits paragraphs, lists and blockquotes to 72ch at the document line height', () => {
    const { root, paragraph, list, quote } = renderDocument();
    const probe = document.createElement('div');
    probe.style.setProperty('width', '72ch');
    root.append(probe);
    const measure = probe.getBoundingClientRect().width;
    probe.remove();
    expect(measure).toBeGreaterThan(0);
    expect(measure).toBeLessThan(root.getBoundingClientRect().width);

    const lineHeight = parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(LINE_HEIGHT_DOCUMENT),
    );
    expect(lineHeight).toBeGreaterThan(0);

    for (const element of [paragraph, list, quote]) {
      const style = getComputedStyle(element!);
      expect(parseFloat(style.maxWidth)).toBeCloseTo(measure, 1);
      expect(parseFloat(style.lineHeight)).toBeCloseTo(lineHeight * parseFloat(style.fontSize), 1);
    }
    // A list or quote also has its indent and border outside the max-width;
    // a paragraph has neither, so its long line fills exactly the measure.
    expect(paragraph.getBoundingClientRect().width).toBeCloseTo(measure, 1);
  });

  it('keeps code blocks, tables and Mermaid diagrams at the full document width', () => {
    const { root, code, table, mermaid } = renderDocument();
    const width = root.getBoundingClientRect().width;
    expect(code!.querySelector('pre')).not.toBeNull();
    expect(table!.querySelector('table')).not.toBeNull();
    for (const element of [code, table, table!.querySelector('table'), mermaid]) {
      expect(element!.getBoundingClientRect().width).toBeCloseTo(width, 1);
    }
  });
});
