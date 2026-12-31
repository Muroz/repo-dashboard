// @vitest-environment jsdom
// The shared page patterns (ADR-0071 clauses 1, 2, 4, 8 and 12): their
// elements, their optional parts, plugin text kept as text, and StyleX styles
// in place of a stylesheet, as in the decision block.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render } from '@testing-library/react';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { EmptyState } from '../../src/renderer/components/patterns/EmptyState';
import { PageHeader } from '../../src/renderer/components/patterns/PageHeader';
import { SectionHeading } from '../../src/renderer/components/patterns/SectionHeading';

afterEach(cleanup);

const HOSTILE = '<b>x</b>';
const PATTERNS = path.resolve(__dirname, '../../src/renderer/components/patterns');
const PLUGINS = path.resolve(__dirname, '../../src/renderer/plugins');

describe('PageHeader', () => {
  it('renders one header holding one h1 with the title, and nothing else when given only a title', () => {
    const { container } = render(<PageHeader title="Jobs" />);
    const headers = container.querySelectorAll('header');
    expect(headers).toHaveLength(1);
    const h1s = headers[0]!.querySelectorAll('h1');
    expect(h1s).toHaveLength(1);
    expect(h1s[0]!.textContent).toBe('Jobs');
    expect(container.querySelectorAll('p')).toHaveLength(0);
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(container.querySelector('[data-testid="page-header-actions"]')).toBeNull();
    expect(headers[0]!.textContent).toBe('Jobs');
  });

  it('adds one p with the context when context is given', () => {
    const { container } = render(<PageHeader title="Repo" context="~/code/repo" />);
    const header = container.querySelector('header')!;
    const ps = header.querySelectorAll('p');
    expect(ps).toHaveLength(1);
    expect(ps[0]!.textContent).toBe('~/code/repo');
    expect(header.querySelectorAll('h1')).toHaveLength(1);
  });

  it('shows an empty context as an empty p', () => {
    const { container } = render(<PageHeader title="Repo" context="" />);
    expect(container.querySelectorAll('header p')).toHaveLength(1);
  });

  it('adds the actions inside the header when actions are given', () => {
    const { container } = render(<PageHeader title="Repo" actions={<button type="button">Refresh</button>} />);
    const header = container.querySelector('header')!;
    const buttons = header.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.textContent).toBe('Refresh');
    expect(header.querySelectorAll('p')).toHaveLength(0);
  });

  it('renders title, context and actions together', () => {
    const { container } = render(
      <PageHeader title="Repo" context="main" actions={<button type="button">Refresh</button>} />,
    );
    const header = container.querySelector('header')!;
    expect(header.querySelector('h1')!.textContent).toBe('Repo');
    expect(header.querySelector('p')!.textContent).toBe('main');
    expect(header.querySelector('button')!.textContent).toBe('Refresh');
  });

  it('shows a title and context holding markup as literal text', () => {
    const { container } = render(<PageHeader title={HOSTILE} context={HOSTILE} />);
    expect(container.querySelector('h1')!.textContent).toBe(HOSTILE);
    expect(container.querySelector('p')!.textContent).toBe(HOSTILE);
    expect(container.querySelector('b')).toBeNull();
  });
});

describe('SectionHeading', () => {
  it('renders one h2 holding the children', () => {
    const { container } = render(
      <SectionHeading>
        Deliveries <span>2</span>
      </SectionHeading>,
    );
    const h2s = container.querySelectorAll('h2');
    expect(h2s).toHaveLength(1);
    expect(h2s[0]!.textContent).toBe('Deliveries 2');
    expect(h2s[0]!.querySelector('span')!.textContent).toBe('2');
    expect(container.children).toHaveLength(1);
  });

  it('shows a text child holding markup as literal text', () => {
    const { container } = render(<SectionHeading>{HOSTILE}</SectionHeading>);
    expect(container.querySelector('h2')!.textContent).toBe(HOSTILE);
    expect(container.querySelector('b')).toBeNull();
  });
});

describe('EmptyState', () => {
  it('renders one p with the message and no action when none is given', () => {
    const { container } = render(<EmptyState message="No running jobs." />);
    const ps = container.querySelectorAll('p');
    expect(ps).toHaveLength(1);
    expect(ps[0]!.textContent).toBe('No running jobs.');
    expect(ps[0]!.parentElement!.children).toHaveLength(1);
  });

  it('renders the action after the message when it is given', () => {
    const { container } = render(
      <EmptyState message="No jobs yet." action={<button type="button">Start one</button>} />,
    );
    const p = container.querySelector('p')!;
    expect(container.querySelectorAll('p')).toHaveLength(1);
    const button = container.querySelector('button')!;
    expect(button.textContent).toBe('Start one');
    expect(p.nextElementSibling).toBe(button);
  });

  it('shows a message holding markup as literal text', () => {
    const { container } = render(<EmptyState message={HOSTILE} />);
    expect(container.querySelector('p')!.textContent).toBe(HOSTILE);
    expect(container.querySelector('b')).toBeNull();
  });
});

describe('pattern and decision styles', () => {
  /** Every module specifier the file imports, read from its parsed import declarations. */
  const imports = (file: string): string[] => {
    const text = readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    return source.statements
      .filter(ts.isImportDeclaration)
      .map((statement) => (statement.moduleSpecifier as ts.StringLiteral).text);
  };

  it.each([
    path.join(PATTERNS, 'PageHeader.tsx'),
    path.join(PATTERNS, 'SectionHeading.tsx'),
    path.join(PATTERNS, 'EmptyState.tsx'),
    path.join(PATTERNS, 'DataTable.tsx'),
    path.join(PLUGINS, 'DecisionBlock.tsx'),
  ])('%s styles itself with StyleX and imports no stylesheet', (file) => {
    const specifiers = imports(file);
    expect(specifiers).toContain('@stylexjs/stylex');
    expect(specifiers.filter((specifier) => specifier.endsWith('.css'))).toEqual([]);
    expect(readFileSync(file, 'utf8')).not.toMatch(/className=/);
  });
});
