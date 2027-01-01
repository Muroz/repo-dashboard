// @vitest-environment jsdom
// The plugin view primitives (R-107 and R-108 in docs/flow/prd.md, ADR-0049):
// each component shows every field its schema defines, renders plugin strings
// only as text, and PluginView keeps drawing the other entries when one is bad.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as stylex from '@stylexjs/stylex';
import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  BadgePrimitive,
  ListPrimitive,
  StatsPrimitive,
  TablePrimitive,
} from '../../src/shared/pluginViews';
import { Badge } from '../../src/renderer/plugins/Badge';
import { CodeBlock, COPIED_LABEL, COPIED_MS, COPY_LABEL } from '../../src/renderer/plugins/CodeBlock';
import { DiffView, diffLineKind, diffLineKinds, diffLines, type DiffLineKind } from '../../src/renderer/plugins/DiffView';
import { List } from '../../src/renderer/plugins/List';
import { PLUGIN_ERROR_TITLES } from '../../src/renderer/plugins/PluginErrorCard';
import {
  BROKEN_PRIMITIVE_MESSAGE,
  NO_JOB_PRIMITIVE_MESSAGE,
  PluginView,
  UNKNOWN_PRIMITIVE_MESSAGE,
  type PluginViewJob,
} from '../../src/renderer/plugins/PluginView';
import { Stats } from '../../src/renderer/plugins/Stats';
import { isNumericColumn, Table } from '../../src/renderer/plugins/Table';
import { PLUGIN_TONE_COLORS, toneColors } from '../../src/renderer/plugins/tones';
import { createJobsStore, JobsStoreProvider, type JobsStore } from '../../src/renderer/store/jobsStore';
import type { PluginDecision, PluginJobUpdate } from '../../src/shared/types';
import { readTokenBlocks } from './helpers/parseTokens';

const FOLD_SCOPE = { pluginPath: '/plugins/alpha', viewId: 'overview', repoRealpath: null };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const HOSTILE = '<img src=x onerror=alert(1)>';

/** Every value in the element's inline style, which is where StyleX puts dynamic values. */
function inlineValues(element: Element): string[] {
  const { style } = element as HTMLElement;
  const values: string[] = [];
  for (let i = 0; i < style.length; i += 1) values.push(style.getPropertyValue(style.item(i)).trim());
  return values.sort();
}

function schemaEnum(file: string, pick: (schema: any) => unknown): string[] {
  const schema = JSON.parse(readFileSync(path.resolve('protocol/schemas/primitives', file), 'utf8'));
  return [...(pick(schema) as string[])].sort();
}

// React logs every error a boundary catches; keep the test output readable.
function silenceReactErrors(): void {
  vi.spyOn(console, 'error').mockImplementation(() => {});
}

describe('Badge', () => {
  it.each(['neutral', 'accent', 'success', 'warning', 'error'] as const)(
    'shows the label in the %s status tokens',
    (tone) => {
      const badge: BadgePrimitive = { type: 'badge', label: 'Ready', tone };
      const { container } = render(<Badge primitive={badge} />);
      const element = container.firstElementChild!;
      expect(element.textContent).toBe('Ready');
      expect(element.getAttribute('data-tone')).toBe(tone);
      expect(inlineValues(element)).toEqual(
        [`var(--color-status-${tone}-bg)`, `var(--color-status-${tone}-fg)`].sort(),
      );
    },
  );
});

describe('Stats', () => {
  const stats: StatsPrimitive = {
    type: 'stats',
    title: 'Pipeline',
    items: [
      { label: 'Open tasks', value: 4 },
      { label: 'Status', value: 'green' },
      { label: 'Zero', value: 0 },
    ],
  };

  it('shows the title and each label with its string or number value', () => {
    const { container } = render(<Stats primitive={stats} />);
    expect(screen.getByText('Pipeline')).toBeTruthy();
    const terms = [...container.querySelectorAll('dt')].map((dt) => dt.textContent);
    const values = [...container.querySelectorAll('dd')].map((dd) => dd.textContent);
    expect(terms).toEqual(['Open tasks', 'Status', 'Zero']);
    expect(values).toEqual(['4', 'green', '0']);
  });

  it('draws no title when the plugin gives none', () => {
    const { container } = render(<Stats primitive={{ type: 'stats', items: [{ label: 'A', value: 1 }] }} />);
    expect(container.querySelector('p')).toBeNull();
  });
});

describe('List', () => {
  const list: ListPrimitive = {
    type: 'list',
    title: 'Tasks',
    groups: [
      {
        title: 'Running',
        items: [{ title: 'Build', tone: 'warning', detail: 'step 2 of 5', meta: '3 min' }],
      },
      { items: [{ title: 'Plain item' }] },
    ],
  };

  it('shows the title, each group title and each item with its tone, detail and meta', () => {
    const { container } = render(<List foldScope={FOLD_SCOPE} primitive={list} />);
    expect(screen.getByText('Tasks')).toBeTruthy();
    expect(screen.getByText('Running')).toBeTruthy();

    const [toned, plain] = [...container.querySelectorAll('li')];
    expect(within(toned!).getByText('Build')).toBeTruthy();
    expect(within(toned!).getByText('step 2 of 5')).toBeTruthy();
    expect(within(toned!).getByText('3 min')).toBeTruthy();
    expect(toned!.getAttribute('data-tone')).toBe('warning');
    expect(inlineValues(toned!)).toEqual(['var(--color-status-warning-fg)']);

    expect(plain!.textContent).toBe('Plain item');
    expect(plain!.hasAttribute('data-tone')).toBe(false);
    expect(inlineValues(plain!)).toEqual([]);
  });

  it.each([
    ['detail and meta', { title: 'T', detail: 'D', meta: 'M' }, ['T', 'D', 'M']],
    ['only detail', { title: 'T', detail: 'D' }, ['T', 'D']],
    ['only meta', { title: 'T', meta: 'M' }, ['T', 'M']],
    ['neither', { title: 'T' }, ['T']],
  ])('draws an item with %s as one span per field it has', (_name, item, texts) => {
    const { container } = render(<List foldScope={FOLD_SCOPE} primitive={{ type: 'list', groups: [{ items: [item] }] }} />);
    const spans = [...container.querySelector('li')!.querySelectorAll('span')];
    expect(spans.map((span) => span.textContent)).toEqual(texts);
  });

  it('puts each group in its own list, and a group with no title draws none', () => {
    const { container } = render(<List foldScope={FOLD_SCOPE} primitive={list} />);
    expect(container.querySelectorAll('ul')).toHaveLength(2);
    expect(screen.getByTestId('section-heading').textContent).toBe('Tasks');
    expect([...container.querySelectorAll('[role="heading"][aria-level="3"]')].map((label) => label.textContent)).toEqual(['Running 1']);
  });
});

describe('Table', () => {
  const table: TablePrimitive = {
    type: 'table',
    title: 'Branches',
    columns: ['Name', 'Ahead'],
    rows: [
      ['main', 0],
      ['feature', 3],
    ],
  };

  it('shows the title above the table, columns in thead and rows in tbody', () => {
    const { container } = render(<Table primitive={table} />);
    const title = screen.getByTestId('section-heading');
    expect(title.textContent).toBe('Branches');
    expect(title!.compareDocumentPosition(container.querySelector('table')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(container.querySelectorAll('table')).toHaveLength(1);

    const headings = [...container.querySelectorAll('thead th')];
    expect(headings.map((th) => th.textContent)).toEqual(['Name', 'Ahead']);
    expect(headings.every((th) => th.getAttribute('scope') === 'col')).toBe(true);

    const rows = [...container.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => td.textContent),
    );
    expect(rows).toEqual([
      ['main', '0'],
      ['feature', '3'],
    ]);
  });

  it('draws no title when the plugin gives none', () => {
    const { container } = render(<Table primitive={{ type: 'table', columns: ['A'], rows: [] }} />);
    expect(screen.queryByTestId('section-heading')).toBeNull();
    expect(container.querySelector('caption')).toBeNull();
  });

  it('marks each column numeric from its own cells', () => {
    const { container } = render(
      <Table
        primitive={{
          type: 'table',
          columns: ['Task', 'Cost', 'Done', 'Ahead', 'Note'],
          rows: [
            ['T-179', '$5.65', '12%', 3, ''],
            ['merged', '1,204.00', '-2.5%', 0, ''],
            ['x', '', '100%', -1],
          ],
        }}
      />,
    );
    const numeric = [...container.querySelectorAll('thead th')].map((th) => th.getAttribute('data-numeric'));
    expect(numeric).toEqual([null, 'true', 'true', 'true', null]);
    const cells = [...container.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => td.getAttribute('data-numeric')),
    );
    for (const row of cells) expect(row).toEqual([null, 'true', 'true', 'true', null]);
  });

  it('draws a Cost column of dollar amounts as numeric and the Item column as text', () => {
    const { container } = render(
      <Table
        primitive={{
          type: 'table',
          columns: ['Item', 'Cost'],
          rows: [
            ['Build minutes', '$15.65'],
            ['Storage', '$1,204.00'],
            ['Refund', '-$4'],
          ],
        }}
      />,
    );
    const headers = [...container.querySelectorAll('thead th')];
    expect(headers.map((th) => th.textContent)).toEqual(['Item', 'Cost']);
    expect(headers.map((th) => th.getAttribute('data-numeric'))).toEqual([null, 'true']);
    const cells = [...container.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => td.getAttribute('data-numeric')),
    );
    expect(cells).toEqual([
      [null, 'true'],
      [null, 'true'],
      [null, 'true'],
    ]);
  });

  it('draws only the rows of a new result with fewer rows', () => {
    const { container, rerender } = render(<Table primitive={table} />);
    rerender(<Table primitive={{ ...table, rows: [['release', 1]] }} />);
    const rows = [...container.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => td.textContent),
    );
    expect(rows).toEqual([['release', '1']]);
  });
});

describe('isNumericColumn', () => {
  it.each([
    ['decimals', ['5.65']],
    ['whole numbers', ['3', '0', '42']],
    ['percentages', ['12%', '100%', '2.5%']],
    ['negative numbers', ['-2.5', '-3', '-7%']],
    ['numbers beside empty cells', ['', '7', '', '8']],
    ['thousands commas', ['1,204.00']],
    ['a dollar sign', ['$5']],
    ['a negative dollar amount', ['-$4']],
    ['a yen sign', ['¥120']],
    ['a euro sign', ['€3']],
    ['a pound sign', ['£7.50']],
    ['grouped and plain amounts together', ['$1,204.00', '$1204.00', '-1,000,000']],
    ['spaces around a number', [' 8 ']],
    ['a blank cell beside numbers', ['7', '  ']],
  ])('is true for %s', (_name, cells) => {
    expect(isNumericColumn(cells)).toBe(true);
  });

  it.each(['$15.65', '$1,204.00', '-$4', '€3', '3', '12%', '-2.5', '1,204'])('is true for the cell %s', (cell) => {
    expect(isNumericColumn([cell])).toBe(true);
  });

  it.each(['2026-12-30 21:29', '2026-01-01', 'merged', 'T-179', ',204.00', '1,20', '1e+21'])(
    'is false for the cell %s',
    (cell) => {
      expect(isNumericColumn([cell])).toBe(false);
    },
  );

  it.each([
    ['a comma-led amount', [',204.00']],
    ['a short comma group', ['1,20']],
    ['a long comma group', ['1,2045']],
    ['a sign after the currency', ['$-4']],
    ['two currency signs', ['$€4']],
    ['an exponent', ['1e+21']],
    ['a date and time', ['2026-12-30 21:29']],
    ['a date', ['2026-01-01']],
    ['a word', ['merged']],
    ['a task id', ['T-179']],
    ['one text cell among numbers', ['1', '2', 'n/a']],
    ['a number with a trailing dot', ['3.']],
    ['a bare sign', ['-']],
    ['only empty cells', ['', '']],
    ['only empty or whitespace cells', ['', '  ', '\t']],
    ['no cells', []],
  ])('is false for %s', (_name, cells) => {
    expect(isNumericColumn(cells)).toBe(false);
  });
});

/** Replaces `navigator.clipboard` with one whose `writeText` is `writeText`. */
function mockClipboard(writeText: unknown): void {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
}

/** The attributes that set a button's box: its classes, inline style, width and height. */
function boxAttributes(element: Element): (string | null)[] {
  return ['class', 'style', 'width', 'height'].map((name) => element.getAttribute(name));
}

describe('CodeBlock', () => {
  const CODE = 'line one\n\tindented  \n<b>not bold</b>\n';

  it('copies the exact code text when the copy button is clicked', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    mockClipboard(writeText);
    render(<CodeBlock code={CODE} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: COPY_LABEL }));
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(CODE);
  });

  it('shows the code in a pre and code element, with its title and language as text', () => {
    const { container } = render(<CodeBlock code={CODE} title="Build script" language="sh" />);
    expect(container.querySelector('pre > code')?.textContent).toBe(CODE);
    expect(screen.getByText('Build script')).toBeTruthy();
    expect(screen.getByText('sh')).toBeTruthy();
  });

  it('draws no title or language when the plugin gives none', () => {
    const { container } = render(<CodeBlock code="x" />);
    expect(container.querySelector('p')).toBeNull();
    // The labels row holds only the title and language.
    expect(container.querySelector('button')!.closest('div')!.firstElementChild!.childElementCount).toBe(0);
  });

  it('keeps the copy button the same size after a click, and only its label and icon change', async () => {
    vi.useFakeTimers();
    mockClipboard(vi.fn().mockResolvedValue(undefined));
    render(<CodeBlock code={CODE} />);
    const button = screen.getByRole('button', { name: COPY_LABEL });
    const before = boxAttributes(button);
    const iconBefore = button.innerHTML;

    await act(async () => {
      fireEvent.click(button);
    });
    expect(screen.getByRole('button', { name: COPIED_LABEL })).toBe(button);
    expect(boxAttributes(button)).toEqual(before);
    expect(button.innerHTML).not.toBe(iconBefore);

    act(() => {
      vi.advanceTimersByTime(COPIED_MS - 1);
    });
    expect(button.getAttribute('aria-label')).toBe(COPIED_LABEL);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(button.getAttribute('aria-label')).toBe(COPY_LABEL);
    expect(boxAttributes(button)).toEqual(before);
    expect(button.innerHTML).toBe(iconBefore);
  });

  it('shows the check mark for the full time again after a repeated copy', async () => {
    vi.useFakeTimers();
    mockClipboard(vi.fn().mockResolvedValue(undefined));
    render(<CodeBlock code={CODE} />);
    const button = screen.getByRole('button', { name: COPY_LABEL });

    await act(async () => {
      fireEvent.click(button);
    });
    act(() => {
      vi.advanceTimersByTime(COPIED_MS - 1);
    });
    await act(async () => {
      fireEvent.click(button);
    });
    act(() => {
      vi.advanceTimersByTime(COPIED_MS - 1);
    });
    expect(button.getAttribute('aria-label')).toBe(COPIED_LABEL);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(button.getAttribute('aria-label')).toBe(COPY_LABEL);
  });

  it.each([
    ['rejects', () => vi.fn().mockRejectedValue(new Error('denied'))],
    ['throws', () => vi.fn(() => { throw new Error('denied'); })],
  ])('keeps offering to copy when the clipboard %s', async (_name, makeWriteText) => {
    const writeText = makeWriteText();
    mockClipboard(writeText);
    render(<CodeBlock code={CODE} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: COPY_LABEL }));
    });
    expect(writeText).toHaveBeenCalledWith(CODE);
    expect(screen.getByRole('button', { name: COPY_LABEL })).toBeTruthy();
  });
});

describe('DiffView', () => {
  it.each<[string, DiffLineKind]>([
    ['+++ b/src/app.ts', 'header'],
    ['--- a/src/app.ts', 'header'],
    ['+++', 'header'],
    ['---', 'header'],
    ['@@ -1,3 +1,4 @@', 'hunk'],
    ['+added', 'added'],
    ['++ two pluses', 'added'],
    ['+', 'added'],
    ['-removed', 'removed'],
    ['-- two dashes', 'removed'],
    ['-', 'removed'],
    [' context', 'context'],
    ['', 'context'],
    ['\\ No newline at end of file', 'context'],
    ['diff --git a/x b/x', 'context'],
    ['@ one at sign', 'context'],
  ])('classifies %j as %s', (line, kind) => {
    expect(diffLineKind(line)).toBe(kind);
  });

  // Each row is [line, kind] pairs. The hunk counts decide where a body ends.
  it.each<[string, [string, DiffLineKind][]]>([
    ['an ordinary file diff', [
      ['--- a/f', 'header'], ['+++ b/f', 'header'], ['@@ -1,2 +1,2 @@', 'hunk'],
      [' same', 'context'], ['-old', 'removed'], ['+new', 'added'],
    ]],
    ['a removed line that reads like a header', [
      ['@@ -1,2 +1,1 @@', 'hunk'], ['--- comment', 'removed'], ['-x', 'removed'], ['+y', 'added'],
    ]],
    ['an added line that reads like a header', [
      ['@@ -1 +1,2 @@', 'hunk'], ['-a', 'removed'], ['+++i', 'added'], ['+++ b/f', 'added'],
    ]],
    ['a second file after a finished hunk', [
      ['--- a/one', 'header'], ['+++ b/one', 'header'], ['@@ -1,1 +1,1 @@', 'hunk'],
      ['-a', 'removed'], ['+b', 'added'],
      ['--- a/two', 'header'], ['+++ b/two', 'header'], ['@@ -0,0 +1 @@', 'hunk'], ['+c', 'added'],
    ]],
    ['omitted counts, which mean one line each', [
      ['@@ -3 +3 @@', 'hunk'], ['-a', 'removed'], ['+b', 'added'], ['--- a/next', 'header'],
    ]],
    ['context lines, including an empty one, which use both counts', [
      ['@@ -1,2 +1,2 @@', 'hunk'], [' a', 'context'], ['', 'context'], ['--- a/next', 'header'],
    ]],
    ['a no-newline marker, which uses no count', [
      ['@@ -1 +1 @@', 'hunk'], ['-a', 'removed'], ['\\ No newline at end of file', 'context'],
      ['+++ b', 'added'],
    ]],
    ['a count too large, ended by a line no body line starts with', [
      ['@@ -1,99 +1,99 @@', 'hunk'], ['-a', 'removed'],
      ['diff --git a/n b/n', 'context'], ['--- a/n', 'header'], ['+++ b/n', 'header'],
    ]],
    ['a count too small, which leaves later lines classified outside a hunk', [
      ['@@ -1,0 +1,1 @@', 'hunk'], ['+a', 'added'], ['+b', 'added'], ['---', 'header'],
    ]],
    ['more of one side than its count allows', [
      ['@@ -1,1 +1,2 @@', 'hunk'], ['-a', 'removed'], ['-b', 'removed'], ['+c', 'added'],
      ['+d', 'added'], ['--- e', 'header'],
    ]],
    ['a new hunk before the last one is used up', [
      ['@@ -1,5 +1,5 @@', 'hunk'], [' a', 'context'], ['@@ -9 +9 @@', 'hunk'],
      ['-b', 'removed'], ['+c', 'added'], ['--- d', 'header'],
    ]],
    ['a hunk line with no counts it can read', [
      ['@@ garbage @@', 'hunk'], ['--- a/f', 'header'], ['-x', 'removed'],
    ]],
    ['a body line before any hunk', [
      ['--- a/f', 'header'], ['-x', 'removed'], [' y', 'context'],
    ]],
  ])('classifies each line of %s', (_name, rows) => {
    expect(diffLineKinds(rows.map(([line]) => line))).toEqual(rows.map(([, kind]) => kind));
  });

  it('draws a header-like line inside a hunk with the hunk body kind', () => {
    const { container } = render(<DiffView diff={'@@ -1 +1 @@\n--- a\n+++ b\n--- c'} />);
    const kinds = [...container.querySelectorAll('[data-line-kind]')].map((line) => line.getAttribute('data-line-kind'));
    expect(kinds).toEqual(['hunk', 'removed', 'added', 'header']);
  });

  it.each([
    ['a final newline', 'a\nb\n', ['a', 'b']],
    ['no final newline', 'a\nb', ['a', 'b']],
    ['an empty line in the middle', 'a\n\nb', ['a', '', 'b']],
    ['two final newlines', 'a\n\n', ['a', '']],
    ['an empty diff', '', ['']],
  ])('splits a diff with %s', (_name, diff, lines) => {
    expect(diffLines(diff)).toEqual(lines);
  });

  // jsdom applies no StyleX CSS, so the token checks look for the atomic
  // classes StyleX names after each property and value.
  const expected = stylex.create({
    header: { color: 'var(--color-diff-header-fg)' },
    hunk: { backgroundColor: 'var(--color-diff-hunk-bg)', color: 'var(--color-diff-hunk-fg)' },
    added: { backgroundColor: 'var(--color-diff-added-bg)', color: 'var(--color-diff-added-fg)' },
    removed: { backgroundColor: 'var(--color-diff-removed-bg)', color: 'var(--color-diff-removed-fg)' },
    context: { color: 'var(--color-diff-context-fg)' },
  });
  const tokenClasses = (kind: DiffLineKind) =>
    (stylex.props(expected[kind]).className ?? '').split(' ').filter(Boolean);

  const DIFF = [
    '--- a/app.ts',
    '+++ b/app.ts',
    '@@ -1,2 +1,2 @@',
    ' same',
    '-old',
    '+new',
    '',
  ].join('\n');

  it('draws each line as text with its kind and that kind’s colour tokens', () => {
    const { container } = render(<DiffView diff={DIFF} title="app.ts" />);
    expect(screen.getByText('app.ts')).toBeTruthy();
    const lines = [...container.querySelectorAll('pre [data-line-kind]')];
    expect(lines.map((line) => [line.textContent, line.getAttribute('data-line-kind')])).toEqual([
      ['--- a/app.ts', 'header'],
      ['+++ b/app.ts', 'header'],
      ['@@ -1,2 +1,2 @@', 'hunk'],
      [' same', 'context'],
      ['-old', 'removed'],
      ['+new', 'added'],
    ]);
    for (const line of lines) {
      const kind = line.getAttribute('data-line-kind') as DiffLineKind;
      const classes = tokenClasses(kind);
      expect(classes.length).toBeGreaterThan(0);
      for (const name of classes) expect(line.classList.contains(name), `${kind} has ${name}`).toBe(true);
    }
  });

  it('gives added, removed, hunk and context lines four distinct styles', () => {
    const { container } = render(<DiffView diff={DIFF} />);
    const classOf = (kind: DiffLineKind) => container.querySelector(`[data-line-kind="${kind}"]`)!.className;
    const styles = (['added', 'removed', 'hunk', 'context'] as const).map(classOf);
    expect(new Set(styles).size).toBe(4);
    expect(styles).not.toContain(classOf('header'));
  });

  it('draws no title when the plugin gives none', () => {
    const { container } = render(<DiffView diff="+a" />);
    expect(container.querySelector('p')).toBeNull();
  });
});

describe('hostile code and diff lines render as text', () => {
  const SCRIPT = '<script>x</script>';

  it.each([
    ['a code block', <CodeBlock code={SCRIPT} />],
    ['a code block title', <CodeBlock code="x" title={SCRIPT} />],
    ['a code block language', <CodeBlock code="x" language={SCRIPT} />],
    ['a diff context line', <DiffView diff={SCRIPT} />],
    ['an added diff line', <DiffView diff={`+${SCRIPT}`} />],
    ['a diff title', <DiffView diff="+a" title={SCRIPT} />],
  ])('shows %s verbatim and makes no script element', (_name, element) => {
    const { container } = render(element);
    expect(container.textContent).toContain(SCRIPT);
    expect(container.querySelector('script')).toBeNull();
  });
});

describe('hostile plugin strings render as text', () => {
  it.each([
    ['a badge label', <Badge primitive={{ type: 'badge', label: HOSTILE, tone: 'error' }} />],
    ['a stats title', <Stats primitive={{ type: 'stats', title: HOSTILE, items: [] }} />],
    ['a stats label', <Stats primitive={{ type: 'stats', items: [{ label: HOSTILE, value: 1 }] }} />],
    ['a stats value', <Stats primitive={{ type: 'stats', items: [{ label: 'x', value: HOSTILE }] }} />],
    ['a list title', <List foldScope={FOLD_SCOPE} primitive={{ type: 'list', title: HOSTILE, groups: [] }} />],
    ['a list group title', <List foldScope={FOLD_SCOPE} primitive={{ type: 'list', groups: [{ title: HOSTILE, items: [] }] }} />],
    ['a list item title', <List foldScope={FOLD_SCOPE} primitive={{ type: 'list', groups: [{ items: [{ title: HOSTILE }] }] }} />],
    [
      'a list item detail',
      <List foldScope={FOLD_SCOPE} primitive={{ type: 'list', groups: [{ items: [{ title: 'x', detail: HOSTILE }] }] }} />,
    ],
    ['a list item meta', <List foldScope={FOLD_SCOPE} primitive={{ type: 'list', groups: [{ items: [{ title: 'x', meta: HOSTILE }] }] }} />],
    ['a table title', <Table primitive={{ type: 'table', title: HOSTILE, columns: ['x'], rows: [] }} />],
    ['a table column heading', <Table primitive={{ type: 'table', columns: [HOSTILE], rows: [] }} />],
    ['a table cell', <Table primitive={{ type: 'table', columns: ['x'], rows: [[HOSTILE]] }} />],
  ])('shows %s verbatim and makes no img element', (_name, element) => {
    const { container } = render(element);
    expect(screen.getByText(HOSTILE).textContent).toBe(HOSTILE);
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows a table header and cell of <img src=x> as text in their th and td', () => {
    const { container } = render(
      <Table primitive={{ type: 'table', columns: ['<img src=x>'], rows: [['<img src=x>']] }} />,
    );
    expect(container.querySelector('th')!.textContent).toBe('<img src=x>');
    expect(container.querySelector('td')!.textContent).toBe('<img src=x>');
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('PluginView', () => {
  const badge: BadgePrimitive = { type: 'badge', label: 'Healthy', tone: 'success' };
  const table: TablePrimitive = { type: 'table', columns: ['Col'], rows: [['cell']] };
  const schemaTitle = PLUGIN_ERROR_TITLES.SCHEMA;

  it('draws an unknown type as an error card and still draws the entries around it', () => {
    render(<PluginView foldScope={FOLD_SCOPE} primitives={[badge, { type: 'bogus' }, table]} />);
    expect(screen.getByText('Healthy')).toBeTruthy();
    expect(screen.getByText('cell')).toBeTruthy();
    const card = screen.getByRole('group', { name: schemaTitle });
    expect(within(card).getByText(UNKNOWN_PRIMITIVE_MESSAGE)).toBeTruthy();
    expect(screen.queryByText('bogus')).toBeNull();
  });

  it.each([
    ['null', null],
    ['a string', 'badge'],
    ['a number', 7],
    ['an array', ['badge']],
    ['an object with no type', { label: 'x' }],
    ['a non-string type', { type: 1 }],
    ['an inherited key as type', { type: 'toString' }],
  ])('draws %s as an unknown entry', (_name, entry) => {
    render(<PluginView foldScope={FOLD_SCOPE} primitives={[entry, badge]} />);
    expect(screen.getByText(UNKNOWN_PRIMITIVE_MESSAGE)).toBeTruthy();
    expect(screen.getByText('Healthy')).toBeTruthy();
  });

  it('draws each known type with its own component', () => {
    const { container } = render(
      <PluginView
        foldScope={FOLD_SCOPE}
        primitives={[
          badge,
          { type: 'stats', items: [{ label: 'Count', value: 2 }] },
          { type: 'list', groups: [{ items: [{ title: 'Item' }] }] },
          table,
          { type: 'code', title: 'Code title', language: 'ts', text: 'const a = 1;\n' },
          { type: 'diff', title: 'Diff title', text: '@@ -1 +1 @@\n-a\n+b\n' },
        ]}
      />,
    );
    expect(container.querySelector('[data-tone="success"]')?.textContent).toBe('Healthy');
    expect(container.querySelector('dt')?.textContent).toBe('Count');
    expect(container.querySelector('li')?.textContent).toBe('Item');
    expect(container.querySelector('td')?.textContent).toBe('cell');
    const [code, diff] = [...container.querySelectorAll('pre')];
    expect(code!.textContent).toBe('const a = 1;\n');
    expect(screen.getByText('Code title')).toBeTruthy();
    expect(screen.getByText('ts')).toBeTruthy();
    expect(screen.getByRole('button', { name: COPY_LABEL })).toBeTruthy();
    expect([...diff!.querySelectorAll('[data-line-kind]')].map((line) => line.getAttribute('data-line-kind'))).toEqual([
      'hunk',
      'removed',
      'added',
    ]);
    expect(screen.getByText('Diff title')).toBeTruthy();
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('copies the text of a code entry exactly as the plugin gave it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    mockClipboard(writeText);
    render(<PluginView foldScope={FOLD_SCOPE} primitives={[{ type: 'code', text: '  a\r\n\tb\n' }]} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: COPY_LABEL }));
    });
    expect(writeText).toHaveBeenCalledWith('  a\r\n\tb\n');
  });

  it.each([
    ['a list whose groups is not an array', { type: 'list', groups: 5 }],
    ['a badge with an unknown tone', { type: 'badge', label: 'x', tone: 'purple' }],
    ['a badge whose tone is an inherited key', { type: 'badge', label: 'x', tone: 'toString' }],
    ['a list item with an unknown tone', { type: 'list', groups: [{ items: [{ title: 'x', tone: 'nope' }] }] }],
    ['a table cell that is an object', { type: 'table', columns: ['a'], rows: [[{ html: HOSTILE }]] }],
    ['a code entry whose text is an object', { type: 'code', text: { html: HOSTILE } }],
    ['a diff entry whose text is not a string', { type: 'diff', text: 5 }],
  ])('draws %s as an error card and keeps the others', (_name, entry) => {
    silenceReactErrors();
    const { container } = render(<PluginView foldScope={FOLD_SCOPE} primitives={[badge, entry, table]} />);
    const card = screen.getByRole('group', { name: schemaTitle });
    expect(within(card).getByText(BROKEN_PRIMITIVE_MESSAGE)).toBeTruthy();
    expect(screen.getByText('Healthy')).toBeTruthy();
    expect(screen.getByText('cell')).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });

  describe('document entries', () => {
    const doc = { type: 'document', title: 'About <b>it</b>', markdown: '# Heading\n\nSee [the docs](https://example.com/).' };
    const job = (openLink: PluginViewJob['openLink']): PluginViewJob => ({
      pluginPath: '/plugins/alpha',
      jobId: 'job-1',
      repo: null,
      state: 'running',
      done: false,
      cancellable: false,
      jobs: { answer: vi.fn(), cancel: vi.fn(), message: vi.fn() },
      openLink,
    });
    const linkClick = () => fireEvent.click(screen.getByRole('link', { name: 'the docs' }));

    it('draws the title as text and the Markdown through DocumentView, between the entries around it', () => {
      const { container } = render(<PluginView foldScope={FOLD_SCOPE} primitives={[badge, doc, table]} openLink={vi.fn()} />);
      expect(screen.getByTestId('section-heading').textContent).toBe('About <b>it</b>');
      expect(container.querySelector('b')).toBeNull();
      expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['About <b>it</b>', 'Heading']);
      expect(screen.getByText('Healthy')).toBeTruthy();
      expect(screen.getByText('cell')).toBeTruthy();
      expect(screen.queryByRole('group', { name: schemaTitle })).toBeNull();
    });

    it('draws no title for a document without a string title', () => {
      render(<PluginView foldScope={FOLD_SCOPE} primitives={[{ type: 'document', markdown: 'Plain.' }, { type: 'document', title: 5, markdown: 'Other.' }]} />);
      expect(screen.queryByRole('heading')).toBeNull();
      expect(screen.getByText('Plain.')).toBeTruthy();
      expect(screen.getByText('Other.')).toBeTruthy();
    });

    it.each([
      ['no markdown', { type: 'document', title: 'x' }],
      ['markdown that is not a string', { type: 'document', markdown: { html: HOSTILE } }],
    ])('draws a document with %s as an error card and keeps the others', (_name, entry) => {
      silenceReactErrors();
      render(<PluginView foldScope={FOLD_SCOPE} primitives={[badge, entry, table]} />);
      expect(within(screen.getByRole('group', { name: schemaTitle })).getByText(BROKEN_PRIMITIVE_MESSAGE)).toBeTruthy();
      expect(screen.getByText('Healthy')).toBeTruthy();
      expect(screen.getByText('cell')).toBeTruthy();
    });

    it("sends a link click to the view's openLink, ahead of the job's", () => {
      const openLink = vi.fn().mockResolvedValue({ ok: true });
      const jobLink = vi.fn().mockResolvedValue({ ok: true });
      render(<PluginView primitives={[doc]} openLink={openLink} job={job(jobLink)} />);
      linkClick();
      expect(openLink).toHaveBeenCalledWith('https://example.com/');
      expect(jobLink).not.toHaveBeenCalled();
    });

    it("sends a link click to the job's openLink when the view has none", () => {
      const jobLink = vi.fn().mockResolvedValue({ ok: true });
      render(<PluginView primitives={[doc]} job={job(jobLink)} />);
      linkClick();
      expect(jobLink).toHaveBeenCalledWith('https://example.com/');
    });

    it('still draws the link with neither, and a click on it navigates nowhere', () => {
      render(<PluginView foldScope={FOLD_SCOPE} primitives={[doc]} />);
      const anchor = screen.getByRole('link', { name: 'the docs' });
      const click = createEvent.click(anchor);
      fireEvent(anchor, click);
      expect(click.defaultPrevented).toBe(true);
    });
  });

  describe('job primitives', () => {
    const job: PluginViewJob = {
      pluginPath: '/plugins/alpha',
      jobId: 'job-1',
      repo: '/code/app',
      state: 'running',
      done: false,
      cancellable: true,
      jobs: { answer: vi.fn(), cancel: vi.fn(), message: vi.fn() },
      openLink: vi.fn(),
    };
    const decision = {
      type: 'decision',
      id: 'gate',
      title: 'Merge it?',
      summary: 'Checks passed.',
      options: [{ id: 'merge', label: 'Merge' }],
    };
    const progress = { type: 'progress', phase: 'Building', fraction: 0.5, lines: ['step one'] };
    const thread = {
      type: 'thread',
      id: 't',
      acceptsText: true,
      messages: [{ id: 'm', from: 'plugin', time: '2026-12-01T10:00:00Z', body: [badge] }],
    };

    /** A job whose calls all succeed, with fresh mocks for each test. */
    const callingJob = (): PluginViewJob => ({
      ...job,
      jobs: {
        answer: vi.fn().mockResolvedValue({ ok: true }),
        cancel: vi.fn().mockResolvedValue({ ok: true }),
        message: vi.fn().mockResolvedValue({ ok: true }),
      },
    });
    const KEY = { pluginPath: '/plugins/alpha', jobId: 'job-1' };

    /** A jobs store in which the job waits at `decision`, so its buttons are live. */
    function waitingStore(): JobsStore {
      let listener: ((update: PluginJobUpdate) => void) | undefined;
      const store = createJobsStore({
        listJobs: async () => [],
        setVisibleJobs: async () => undefined,
        onJobUpdate: (next) => {
          listener = next;
          return () => {};
        },
      });
      store.start();
      store.runReplied({
        ok: true,
        jobId: KEY.jobId,
        job: { ...KEY, actionId: 'build', input: {}, repo: '/code/app', startedAt: '2026-12-01T10:00:00.000Z', state: 'waiting', history: { entries: [], dropped: 0 }, lastOpenedAt: null },
      });
      listener?.({ type: 'decision', key: KEY, decision: decision as PluginDecision });
      return store;
    }

    it('draws a decision with DecisionBlock, which answers through the job', async () => {
      const calling = callingJob();
      const { container } = render(
        <JobsStoreProvider value={waitingStore()}>
          <PluginView primitives={[decision]} job={calling} />
        </JobsStoreProvider>,
      );
      expect(container.querySelector('section[data-testid="decision"]')).not.toBeNull();
      expect(screen.getByRole('heading', { name: 'Merge it?' })).toBeTruthy();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
      });
      expect(calling.jobs.answer).toHaveBeenCalledWith(
        expect.objectContaining({ ...KEY, decisionId: 'gate', choice: 'merge' }),
      );
    });

    it('draws progress with ProgressBlock, whose Cancel goes through the job', async () => {
      const calling = callingJob();
      render(<PluginView primitives={[progress]} job={calling} />);
      expect(screen.getByText('Building')).toBeTruthy();
      expect(screen.getByText('50%')).toBeTruthy();
      expect(screen.getByRole('progressbar', { name: 'Progress' })).toBeTruthy();
      expect(screen.getByLabelText('Log').textContent).toBe('step one');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Cancel job' }));
      });
      expect(calling.jobs.cancel).toHaveBeenCalledWith(KEY);
    });

    it('draws progress with no fraction or lines', () => {
      render(<PluginView primitives={[{ type: 'progress', phase: 'Waiting' }]} job={{ ...job, cancellable: false }} />);
      expect(screen.getByText('Waiting')).toBeTruthy();
      expect(screen.queryByRole('progressbar')).toBeNull();
      expect(screen.getByLabelText('Log').textContent).toBe('');
      expect(screen.queryByRole('button')).toBeNull();
    });

    it('draws a thread with ThreadBlock, its message bodies through PluginView, and sends a reply through the job', async () => {
      const calling = callingJob();
      render(<PluginView primitives={[thread]} job={calling} />);
      const messages = screen.getByRole('list', { name: 'Messages' });
      expect(within(messages).getByText('Healthy')).toBeTruthy();
      fireEvent.change(screen.getByRole('textbox', { name: 'Reply' }), { target: { value: 'hello' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      });
      expect(calling.jobs.message).toHaveBeenCalledWith({ ...KEY, text: 'hello' });
    });

    it.each([
      ['a decision', decision],
      ['progress', progress],
      ['a thread', thread],
    ])('draws %s as an error card when the view has no job', (_name, entry) => {
      render(<PluginView foldScope={FOLD_SCOPE} primitives={[badge, entry]} />);
      const card = screen.getByRole('group', { name: schemaTitle });
      expect(within(card).getByText(NO_JOB_PRIMITIVE_MESSAGE)).toBeTruthy();
      expect(screen.getByText('Healthy')).toBeTruthy();
    });
  });

  it('draws an entry again once a later run fixes it', () => {
    silenceReactErrors();
    const { rerender } = render(<PluginView foldScope={FOLD_SCOPE} primitives={[{ type: 'list', groups: 5 }]} />);
    expect(screen.getByText(BROKEN_PRIMITIVE_MESSAGE)).toBeTruthy();

    rerender(<PluginView foldScope={FOLD_SCOPE} primitives={[{ type: 'list', groups: [{ items: [{ title: 'Fixed' }] }] }]} />);
    expect(screen.queryByText(BROKEN_PRIMITIVE_MESSAGE)).toBeNull();
    expect(screen.getByText('Fixed')).toBeTruthy();
  });
});

describe('plugin tones', () => {
  it('has one entry per tone in the badge schema, and the list schema uses the same tones', () => {
    const badgeTones = schemaEnum('badge.schema.json', (s) => s.properties.tone.enum);
    const listTones = schemaEnum(
      'list.schema.json',
      (s) => s.properties.groups.items.properties.items.items.properties.tone.enum,
    );
    expect(Object.keys(PLUGIN_TONE_COLORS).sort()).toEqual(badgeTones);
    expect(listTones).toEqual(badgeTones);
  });

  it('names only tokens that tokens.css declares in both themes', () => {
    const { root, dark } = readTokenBlocks();
    const names = Object.values(PLUGIN_TONE_COLORS).flatMap(({ fg, bg }) =>
      [fg, bg].map((value) => /^var\((--[\w-]+)\)$/.exec(value)?.[1]),
    );
    expect(names).toHaveLength(10);
    for (const name of names) {
      expect(name).toMatch(/^--color-status-/);
      expect(root.has(name!), `${name} in :root`).toBe(true);
      expect(dark.has(name!), `${name} in the dark block`).toBe(true);
    }
  });

  it('refuses a tone outside the five, including an inherited key', () => {
    expect(toneColors('error')).toBe(PLUGIN_TONE_COLORS.error);
    expect(() => toneColors('purple' as never)).toThrow('Unknown plugin tone');
    expect(() => toneColors('toString' as never)).toThrow('Unknown plugin tone');
  });
});
