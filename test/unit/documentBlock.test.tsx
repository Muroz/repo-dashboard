// @vitest-environment jsdom
// The document primitive shifts every Markdown heading down one element level
// and sizes headings only from the document heading tokens (ADR-0070 clause
// 7). Heading text stays a React text child (ADR-0049 clause 3).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginsApi } from '../../src/shared/types';
import { DOC_HEADING_LEVELS, DocumentView } from '../../src/renderer/plugins/DocumentView';

afterEach(cleanup);

// Vitest runs from the repo root. Under jsdom, import.meta.url is not a file URL.
const DOCUMENT_VIEW = resolve('src/renderer/plugins/DocumentView.tsx');

const DOC_HEADING_SIZES = [1, 2, 3, 4].map((level) => `var(--font-size-doc-h${level})`);

/** Entries whose font size is body or code text, not a heading. */
const NON_HEADING_ENTRIES = new Set(['root', 'inlineCode', 'table']);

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
 * Reads `source` as TSX and checks the font sizes in its `stylex.create`
 * object. The `h1` to `h4` entries must set `fontSize` to the matching
 * `--font-size-doc-h*` token, and every other `fontSize` outside the
 * `root`, `inlineCode` and `table` entries must be one of those four values.
 * Returns one message per problem, so an empty list is a pass.
 */
export function checkDocumentHeadingSizes(source: string): string[] {
  const file = ts.createSourceFile('DocumentView.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const styles = findStylexCreate(file);
  if (!styles) return ['no stylex.create object literal found'];

  const problems: string[] = [];
  const sizes = new Map<string, string | undefined>();
  for (const entry of styles.properties) {
    if (!ts.isPropertyAssignment(entry)) continue;
    const name = propertyName(entry.name);
    if (!name || !ts.isObjectLiteralExpression(entry.initializer)) continue;
    for (const property of entry.initializer.properties) {
      if (!ts.isPropertyAssignment(property) || propertyName(property.name) !== 'fontSize') continue;
      const value = ts.isStringLiteralLike(property.initializer) ? property.initializer.text : undefined;
      sizes.set(name, value);
    }
  }

  DOC_HEADING_SIZES.forEach((expected, index) => {
    const name = `h${index + 1}`;
    const value = sizes.get(name);
    if (value !== expected) problems.push(`${name} sets fontSize ${value ?? 'nothing'}, expected ${expected}`);
  });
  for (const [name, value] of sizes) {
    if (NON_HEADING_ENTRIES.has(name)) continue;
    if (value === undefined || !DOC_HEADING_SIZES.includes(value)) {
      problems.push(`${name} sets fontSize ${value ?? 'to a non-literal value'}, not a document heading token`);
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

  it('shows raw HTML in a heading as literal text', () => {
    const { container } = render(
      <DocumentView markdown="# <b>x</b>" openLink={vi.fn<PluginsApi['openLink']>()} />,
    );
    const heading = container.querySelector('h2')!;
    expect(heading.textContent).toBe('<b>x</b>');
    expect(container.querySelector('b')).toBeNull();
  });
});

describe('checkDocumentHeadingSizes', () => {
  it('passes the real DocumentView.tsx', () => {
    expect(checkDocumentHeadingSizes(readFileSync(DOCUMENT_VIEW, 'utf8'))).toEqual([]);
  });

  it('reports an h2 sized from the general type scale', () => {
    const sample = [
      "const styles = stylex.create({",
      "  h1: { fontSize: 'var(--font-size-doc-h1)' },",
      "  h2: { fontSize: 'var(--font-size-xl)' },",
      "  h3: { fontSize: 'var(--font-size-doc-h3)' },",
      "  h4: { fontSize: 'var(--font-size-doc-h4)' },",
      '});',
    ].join('\n');
    expect(checkDocumentHeadingSizes(sample)).toEqual([
      'h2 sets fontSize var(--font-size-xl), expected var(--font-size-doc-h2)',
      'h2 sets fontSize var(--font-size-xl), not a document heading token',
    ]);
  });

  it('reports a heading size set in another entry', () => {
    const sample = [
      "const styles = stylex.create({",
      "  root: { fontSize: 'var(--font-size-md)' },",
      "  h1: { fontSize: 'var(--font-size-doc-h1)' },",
      "  h2: { fontSize: 'var(--font-size-doc-h2)' },",
      "  h3: { fontSize: 'var(--font-size-doc-h3)' },",
      "  h4: { fontSize: 'var(--font-size-doc-h4)' },",
      "  heading: { fontSize: 'var(--font-size-2xl)' },",
      '});',
    ].join('\n');
    expect(checkDocumentHeadingSizes(sample)).toEqual([
      'heading sets fontSize var(--font-size-2xl), not a document heading token',
    ]);
  });

  it('reports a missing stylex.create object', () => {
    expect(checkDocumentHeadingSizes('const styles = {};')).toEqual(['no stylex.create object literal found']);
  });
});
