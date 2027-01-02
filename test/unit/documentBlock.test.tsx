// @vitest-environment jsdom
// The document primitive shifts every Markdown heading down one element level
// and takes heading sizes and weights only from the document heading tokens
// (ADR-0070 clause 7, ADR-0075 clause 7). Heading text stays a React text
// child (ADR-0049 clause 3).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginsApi } from '../../src/shared/types';
import { DOC_HEADING_LEVELS, DocumentView, plainText } from '../../src/renderer/plugins/DocumentView';

// Records each DataTable call and still draws the real table.
const dataTable = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock('../../src/renderer/components/patterns/DataTable', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/components/patterns/DataTable')>();
  return {
    ...actual,
    DataTable: (props: Parameters<typeof actual.DataTable>[0]) => {
      dataTable.calls.push(props);
      return actual.DataTable(props);
    },
  };
});

afterEach(() => {
  cleanup();
  dataTable.calls.length = 0;
});

// Vitest runs from the repo root. Under jsdom, import.meta.url is not a file URL.
const DOCUMENT_VIEW = resolve('src/renderer/plugins/DocumentView.tsx');

const FONT_PROPERTIES = ['fontSize', 'fontWeight'] as const;
type FontProperty = (typeof FONT_PROPERTIES)[number];

const TOKEN_FAMILY: Record<FontProperty, string> = { fontSize: '--font-size-doc-h', fontWeight: '--font-weight-doc-h' };

/** The token each Markdown level's entry must use. H5 and H6 reuse H4's (ADR-0075 clause 7). */
function expectedToken(property: FontProperty, level: number): string {
  return `var(${TOKEN_FAMILY[property]}${Math.min(level, 4)})`;
}

const DOC_HEADING_TOKENS: Record<FontProperty, string[]> = {
  fontSize: [1, 2, 3, 4].map((level) => expectedToken('fontSize', level)),
  fontWeight: [1, 2, 3, 4].map((level) => expectedToken('fontWeight', level)),
};

/** Entries whose font size or weight is body, bold or code text, not a heading. */
const NON_HEADING_ENTRIES = new Set(['root', 'inlineCode', 'table', 'bold']);

function propertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
}

function findStylexCreate(node: ts.Node): ts.ObjectLiteralExpression | undefined {
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'stylex' &&
    node.expression.name.text === 'create'
  ) {
    const [argument] = node.arguments;
    if (argument && ts.isObjectLiteralExpression(argument)) return argument;
  }
  return ts.forEachChild(node, findStylexCreate);
}

/**
 * Reads `source` as TSX and checks the font sizes and weights in its
 * `stylex.create` object. The `h1` to `h6` entries, keyed by Markdown level,
 * must set `fontSize` and `fontWeight` to the matching `--font-size-doc-h*`
 * and `--font-weight-doc-h*` tokens, with H5 and H6 on the h4 pair. The shared
 * `heading` entry must set neither, and every other `fontSize` or `fontWeight`
 * outside the `root`, `inlineCode`, `table` and `bold` entries must be one of
 * the document heading tokens. Returns one message per problem, so an empty
 * list is a pass.
 */
export function checkDocumentHeadingStyles(source: string): string[] {
  const file = ts.createSourceFile('DocumentView.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const styles = findStylexCreate(file);
  if (!styles) return ['no stylex.create object literal found'];

  const problems: string[] = [];
  const values: Record<FontProperty, Map<string, string | undefined>> = { fontSize: new Map(), fontWeight: new Map() };
  for (const entry of styles.properties) {
    if (!ts.isPropertyAssignment(entry)) continue;
    const name = propertyName(entry.name);
    if (!name || !ts.isObjectLiteralExpression(entry.initializer)) continue;
    for (const property of entry.initializer.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const key = propertyName(property.name);
      if (key !== 'fontSize' && key !== 'fontWeight') continue;
      const value = ts.isStringLiteralLike(property.initializer) ? property.initializer.text : undefined;
      values[key].set(name, value);
    }
  }

  for (const property of FONT_PROPERTIES) {
    for (const level of [1, 2, 3, 4, 5, 6]) {
      const name = `h${level}`;
      const expected = expectedToken(property, level);
      const value = values[property].get(name);
      if (value !== expected) problems.push(`${name} sets ${property} ${value ?? 'nothing'}, expected ${expected}`);
    }
    if (values[property].has('heading')) problems.push(`heading sets ${property}; only the h1 to h6 entries may`);
    for (const [name, value] of values[property]) {
      if (NON_HEADING_ENTRIES.has(name) || name === 'heading') continue;
      if (value === undefined || !DOC_HEADING_TOKENS[property].includes(value)) {
        problems.push(`${name} sets ${property} ${value ?? 'to a non-literal value'}, not a document heading token`);
      }
    }
  }
  return problems;
}

const render6 = () =>
  render(
    <DocumentView
      markdown={['# a', '## b', '### c', '#### d', '##### e', '###### f'].join('\n')}
      openLink={vi.fn<PluginsApi['openLink']>()}
    />,
  );

describe('DOC_HEADING_LEVELS', () => {
  it('maps each Markdown level one element deeper, down to h6', () => {
    expect(DOC_HEADING_LEVELS).toEqual({ 1: 'h2', 2: 'h3', 3: 'h4', 4: 'h5', 5: 'h6', 6: 'h6' });
  });

  it('renders # a to ###### f as h2, h3, h4, h5, h6 and h6, with no h1', () => {
    const { container } = render6();
    const headings = [...container.querySelectorAll('h1, h2, h3, h4, h5, h6')];
    expect(headings.map((element) => [element.tagName.toLowerCase(), element.textContent])).toEqual([
      ['h2', 'a'],
      ['h3', 'b'],
      ['h4', 'c'],
      ['h5', 'd'],
      ['h6', 'e'],
      ['h6', 'f'],
    ]);
    expect(container.querySelector('h1')).toBeNull();
  });

  it('styles H1 to H4 apart and gives H5 and H6 the H4 style', () => {
    const { container } = render6();
    const classes = [...container.querySelectorAll('h2, h3, h4, h5, h6')].map((element) => element.className);
    expect(classes.every((name) => name !== '')).toBe(true);
    expect(new Set(classes.slice(0, 4)).size).toBe(4);
    // StyleX gives equal declarations the same atomic classes, so H5 and H6
    // match H4 only when their entries hold the h4 size and weight.
    expect(classes[4]).toBe(classes[3]);
    expect(classes[5]).toBe(classes[3]);
  });

  it('shows raw HTML in a heading as literal text', () => {
    const { container } = render(
      <DocumentView markdown="# <b>x</b>" openLink={vi.fn<PluginsApi['openLink']>()} />,
    );
    const heading = container.querySelector('h2')!;
    expect(heading.textContent).toBe('<b>x</b>');
    expect(container.querySelector('b')).toBeNull();
  });
});

describe('Markdown tables', () => {
  const MARKDOWN = [
    '| Item | Cost | <img src=x> |',
    '| - | - | - |',
    '| **Build** | 5.65 | see [docs](https://example.com/) |',
    '| *Test* | 1204.00 | `<img src=x>` |',
    '| Lint |  | <img src=x> |',
  ].join('\n');

  it('renders through DataTable, with inline cells and numeric columns from their plain text', () => {
    const { container } = render(<DocumentView markdown={MARKDOWN} openLink={vi.fn<PluginsApi['openLink']>()} />);
    expect(dataTable.calls).toHaveLength(1);
    const props = dataTable.calls[0] as { columns: unknown; rows: unknown[][] };
    expect(props.columns).toEqual([
      { id: '0', header: 'Item', numeric: false },
      { id: '1', header: 'Cost', numeric: true },
      { id: '2', header: '<img src=x>', numeric: false },
    ]);
    expect(props.rows).toHaveLength(3);
    expect(props.rows.every((row) => row.length === 3)).toBe(true);

    const cells = [...container.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')]);
    expect(cells[0]![0]!.querySelector('strong')?.textContent).toBe('Build');
    expect(cells[1]![0]!.querySelector('em')?.textContent).toBe('Test');
    expect(cells[0]![2]!.querySelector('a')?.getAttribute('href')).toBe('https://example.com/');
    expect(cells[1]![2]!.querySelector('code')?.textContent).toBe('<img src=x>');
    expect(cells.map((row) => row.map((cell) => cell.textContent))).toEqual([
      ['Build', '5.65', 'see docs'],
      ['Test', '1204.00', '<img src=x>'],
      ['Lint', '', '<img src=x>'],
    ]);
    expect(container.querySelector('th:nth-child(3)')!.textContent).toBe('<img src=x>');
    expect(container.querySelector('img')).toBeNull();
    // The third column holds the longest text: `<img src=x>`, 11 characters, once as code and once as plain text.
    expect(container.querySelector('th[data-fill="true"]')!.textContent).toBe('<img src=x>');
  });

  it('flattens inline formatting to plain text', () => {
    expect(
      plainText([
        { type: 'text', text: 'a ' },
        { type: 'bold', content: [{ type: 'italic', content: [{ type: 'text', text: 'b' }] }] },
        { type: 'code', text: ' c' },
        { type: 'link', href: 'https://example.com/', content: [{ type: 'text', text: ' d' }] },
      ]),
    ).toBe('a b c d');
  });
});

/** A `stylex.create` sample with correct h1 to h6 entries, with `edit` applied to its lines. */
function sample(edit: (lines: string[]) => string[] = (lines) => lines): string {
  const entries = [1, 2, 3, 4, 5, 6].map(
    (level) =>
      `  h${level}: { fontSize: '${expectedToken('fontSize', level)}', fontWeight: '${expectedToken('fontWeight', level)}' },`,
  );
  return ['const styles = stylex.create({', ...edit(entries), '});'].join('\n');
}

describe('checkDocumentHeadingStyles', () => {
  it('passes the real DocumentView.tsx', () => {
    expect(checkDocumentHeadingStyles(readFileSync(DOCUMENT_VIEW, 'utf8'))).toEqual([]);
  });

  it('passes a correct sample with body, bold and code entries', () => {
    const text = sample((lines) => [
      "  root: { fontSize: 'var(--font-size-md)' },",
      "  bold: { fontWeight: 'var(--font-weight-semibold)' },",
      "  inlineCode: { fontSize: 'var(--font-size-sm)' },",
      "  heading: { margin: 0 },",
      ...lines,
    ]);
    expect(checkDocumentHeadingStyles(text)).toEqual([]);
  });

  it('reports an h2 sized from the general type scale', () => {
    const text = sample((lines) => lines.map((line) => line.replace('var(--font-size-doc-h2)', 'var(--font-size-xl)')));
    expect(checkDocumentHeadingStyles(text)).toEqual([
      'h2 sets fontSize var(--font-size-xl), expected var(--font-size-doc-h2)',
      'h2 sets fontSize var(--font-size-xl), not a document heading token',
    ]);
  });

  it('reports an h3 weight from the general type scale', () => {
    const text = sample((lines) =>
      lines.map((line) => line.replace('var(--font-weight-doc-h3)', 'var(--font-weight-semibold)')),
    );
    expect(checkDocumentHeadingStyles(text)).toEqual([
      'h3 sets fontWeight var(--font-weight-semibold), expected var(--font-weight-doc-h3)',
      'h3 sets fontWeight var(--font-weight-semibold), not a document heading token',
    ]);
  });

  it('reports an h5 or h6 that leaves the h4 pair', () => {
    const text = sample((lines) =>
      lines.map((line) =>
        line.startsWith('  h5') ? line.replace('var(--font-size-doc-h4)', 'var(--font-size-doc-h3)') : line,
      ),
    );
    expect(checkDocumentHeadingStyles(text)).toEqual([
      'h5 sets fontSize var(--font-size-doc-h3), expected var(--font-size-doc-h4)',
    ]);
  });

  it('reports a missing h6 entry', () => {
    const text = sample((lines) => lines.slice(0, 5));
    expect(checkDocumentHeadingStyles(text)).toEqual([
      'h6 sets fontSize nothing, expected var(--font-size-doc-h4)',
      'h6 sets fontWeight nothing, expected var(--font-weight-doc-h4)',
    ]);
  });

  it('reports a size or weight on the shared heading entry, even from a doc token', () => {
    const text = sample((lines) => [
      "  heading: { fontSize: 'var(--font-size-doc-h1)', fontWeight: 'var(--font-weight-semibold)' },",
      ...lines,
    ]);
    expect(checkDocumentHeadingStyles(text)).toEqual([
      'heading sets fontSize; only the h1 to h6 entries may',
      'heading sets fontWeight; only the h1 to h6 entries may',
    ]);
  });

  it('reports a heading size set in another entry', () => {
    const text = sample((lines) => [...lines, "  title: { fontSize: 'var(--font-size-2xl)' },"]);
    expect(checkDocumentHeadingStyles(text)).toEqual([
      'title sets fontSize var(--font-size-2xl), not a document heading token',
    ]);
  });

  it('reports a missing stylex.create object', () => {
    expect(checkDocumentHeadingStyles('const styles = {};')).toEqual(['no stylex.create object literal found']);
  });
});
