// @vitest-environment jsdom
// The plugin view primitives (R-107 and R-108 in docs/prd.md, ADR-0049):
// each component shows every field its schema defines, renders plugin strings
// only as text, and PluginView keeps drawing the other entries when one is bad.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  BadgePrimitive,
  ListPrimitive,
  StatsPrimitive,
  TablePrimitive,
} from '../../src/shared/pluginViews';
import { Badge } from '../../src/renderer/plugins/Badge';
import { List } from '../../src/renderer/plugins/List';
import { PLUGIN_ERROR_TITLES } from '../../src/renderer/plugins/PluginErrorCard';
import {
  BROKEN_PRIMITIVE_MESSAGE,
  PluginView,
  UNKNOWN_PRIMITIVE_MESSAGE,
} from '../../src/renderer/plugins/PluginView';
import { Stats } from '../../src/renderer/plugins/Stats';
import { Table } from '../../src/renderer/plugins/Table';
import { PLUGIN_TONE_COLORS, toneColors } from '../../src/renderer/plugins/tones';
import { readTokenBlocks } from './helpers/parseTokens';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
    const { container } = render(<List primitive={list} />);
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
    const { container } = render(<List primitive={{ type: 'list', groups: [{ items: [item] }] }} />);
    const spans = [...container.querySelector('li')!.querySelectorAll('span')];
    expect(spans.map((span) => span.textContent)).toEqual(texts);
  });

  it('puts each group in its own list, and a group with no title draws none', () => {
    const { container } = render(<List primitive={list} />);
    expect(container.querySelectorAll('ul')).toHaveLength(2);
    expect([...container.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Tasks', 'Running']);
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

  it('shows the title as a caption, columns in thead and rows in tbody', () => {
    const { container } = render(<Table primitive={table} />);
    expect(container.querySelector('caption')?.textContent).toBe('Branches');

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

  it('draws no caption when the plugin gives no title', () => {
    const { container } = render(<Table primitive={{ type: 'table', columns: ['A'], rows: [] }} />);
    expect(container.querySelector('caption')).toBeNull();
  });
});

describe('hostile plugin strings render as text', () => {
  it.each([
    ['a badge label', <Badge primitive={{ type: 'badge', label: HOSTILE, tone: 'error' }} />],
    ['a stats title', <Stats primitive={{ type: 'stats', title: HOSTILE, items: [] }} />],
    ['a stats label', <Stats primitive={{ type: 'stats', items: [{ label: HOSTILE, value: 1 }] }} />],
    ['a stats value', <Stats primitive={{ type: 'stats', items: [{ label: 'x', value: HOSTILE }] }} />],
    ['a list title', <List primitive={{ type: 'list', title: HOSTILE, groups: [] }} />],
    ['a list group title', <List primitive={{ type: 'list', groups: [{ title: HOSTILE, items: [] }] }} />],
    ['a list item title', <List primitive={{ type: 'list', groups: [{ items: [{ title: HOSTILE }] }] }} />],
    [
      'a list item detail',
      <List primitive={{ type: 'list', groups: [{ items: [{ title: 'x', detail: HOSTILE }] }] }} />,
    ],
    ['a list item meta', <List primitive={{ type: 'list', groups: [{ items: [{ title: 'x', meta: HOSTILE }] }] }} />],
    ['a table title', <Table primitive={{ type: 'table', title: HOSTILE, columns: ['x'], rows: [] }} />],
    ['a table column heading', <Table primitive={{ type: 'table', columns: [HOSTILE], rows: [] }} />],
    ['a table cell', <Table primitive={{ type: 'table', columns: ['x'], rows: [[HOSTILE]] }} />],
  ])('shows %s verbatim and makes no img element', (_name, element) => {
    const { container } = render(element);
    expect(screen.getByText(HOSTILE).textContent).toBe(HOSTILE);
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('PluginView', () => {
  const badge: BadgePrimitive = { type: 'badge', label: 'Healthy', tone: 'success' };
  const table: TablePrimitive = { type: 'table', columns: ['Col'], rows: [['cell']] };
  const schemaTitle = PLUGIN_ERROR_TITLES.SCHEMA;

  it('draws an unknown type as an error card and still draws the entries around it', () => {
    render(<PluginView primitives={[badge, { type: 'bogus' }, table]} />);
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
    render(<PluginView primitives={[entry, badge]} />);
    expect(screen.getByText(UNKNOWN_PRIMITIVE_MESSAGE)).toBeTruthy();
    expect(screen.getByText('Healthy')).toBeTruthy();
  });

  it('draws each known type with its own component', () => {
    const { container } = render(
      <PluginView
        primitives={[
          badge,
          { type: 'stats', items: [{ label: 'Count', value: 2 }] },
          { type: 'list', groups: [{ items: [{ title: 'Item' }] }] },
          table,
        ]}
      />,
    );
    expect(container.querySelector('[data-tone="success"]')?.textContent).toBe('Healthy');
    expect(container.querySelector('dt')?.textContent).toBe('Count');
    expect(container.querySelector('li')?.textContent).toBe('Item');
    expect(container.querySelector('td')?.textContent).toBe('cell');
    expect(screen.queryByRole('group')).toBeNull();
  });

  it.each([
    ['a list whose groups is not an array', { type: 'list', groups: 5 }],
    ['a badge with an unknown tone', { type: 'badge', label: 'x', tone: 'purple' }],
    ['a badge whose tone is an inherited key', { type: 'badge', label: 'x', tone: 'toString' }],
    ['a list item with an unknown tone', { type: 'list', groups: [{ items: [{ title: 'x', tone: 'nope' }] }] }],
    ['a table cell that is an object', { type: 'table', columns: ['a'], rows: [[{ html: HOSTILE }]] }],
  ])('draws %s as an error card and keeps the others', (_name, entry) => {
    silenceReactErrors();
    const { container } = render(<PluginView primitives={[badge, entry, table]} />);
    const card = screen.getByRole('group', { name: schemaTitle });
    expect(within(card).getByText(BROKEN_PRIMITIVE_MESSAGE)).toBeTruthy();
    expect(screen.getByText('Healthy')).toBeTruthy();
    expect(screen.getByText('cell')).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });

  it('draws an entry again once a later run fixes it', () => {
    silenceReactErrors();
    const { rerender } = render(<PluginView primitives={[{ type: 'list', groups: 5 }]} />);
    expect(screen.getByText(BROKEN_PRIMITIVE_MESSAGE)).toBeTruthy();

    rerender(<PluginView primitives={[{ type: 'list', groups: [{ items: [{ title: 'Fixed' }] }] }]} />);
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
