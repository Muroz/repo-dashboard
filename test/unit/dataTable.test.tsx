// @vitest-environment jsdom
// DataTable, the one table component (ADR-0071 clauses 6 and 7): its markup,
// how it fits rows to the columns, which column fills the width, where it
// marks numeric cells, and that cell text stays text (ADR-0049 clause 3).

import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DataTable,
  holdsLongWord,
  keepsOnOneLine,
  layoutColumns,
  pickFillColumn,
  textLength,
  type ColumnLayout,
  type DataTableColumn,
} from '../../src/renderer/components/patterns/DataTable';

afterEach(cleanup);

const HOSTILE = '<img src=x>';

const col = (id: string, numeric = false): DataTableColumn => ({ id, header: id.toUpperCase(), numeric });

function draw(columns: DataTableColumn[], rows: ReactNode[][]) {
  const { container } = render(<DataTable columns={columns} rows={rows} />);
  const headers = [...container.querySelectorAll('th')];
  const bodyRows = [...container.querySelectorAll('tbody tr')].map((tr) => [...tr.children]);
  return { container, headers, bodyRows };
}

describe('DataTable markup', () => {
  it('draws one table, a thead row of th scope="col" and a tbody row per row in column order', () => {
    const { container, headers, bodyRows } = draw(
      [col('a'), col('b'), col('c')],
      [
        ['1', '2', '3'],
        ['4', '5', '6'],
      ],
    );
    expect(container.querySelectorAll('table')).toHaveLength(1);
    expect(container.querySelectorAll('thead tr')).toHaveLength(1);
    expect(container.querySelectorAll('thead th')).toHaveLength(3);
    expect(headers.map((th) => [th.textContent, th.getAttribute('scope')])).toEqual([
      ['A', 'col'],
      ['B', 'col'],
      ['C', 'col'],
    ]);
    expect(bodyRows.map((row) => row.map((cell) => [cell.tagName, cell.textContent]))).toEqual([
      [['TD', '1'], ['TD', '2'], ['TD', '3']],
      [['TD', '4'], ['TD', '5'], ['TD', '6']],
    ]);
  });

  it('draws an empty td for each missing cell and drops cells past the last column', () => {
    const { bodyRows } = draw(
      [col('a'), col('b'), col('c')],
      [['only'], ['1', '2', '3', 'extra', 'more'], []],
    );
    expect(bodyRows.map((row) => row.map((cell) => cell.textContent))).toEqual([
      ['only', '', ''],
      ['1', '2', '3'],
      ['', '', ''],
    ]);
    for (const row of bodyRows) for (const cell of row) expect(cell.tagName).toBe('TD');
  });

  it('draws only the rows of a later, shorter result', () => {
    const { container, rerender } = render(
      <DataTable columns={[col('a')]} rows={[['one'], ['two'], ['three']]} />,
    );
    rerender(<DataTable columns={[col('a')]} rows={[['four']]} />);
    expect([...container.querySelectorAll('tbody tr')].map((tr) => tr.textContent)).toEqual(['four']);
  });
});

describe('DataTable fill column', () => {
  const fills = (headers: Element[]) => headers.map((th) => th.getAttribute('data-fill'));

  it('marks the column with the longest cell text', () => {
    const { headers } = draw([col('a'), col('b'), col('c')], [
      ['short', 'a much longer description', 'x'],
      ['tiny', 'mid', 'longer than mid'],
    ]);
    expect(fills(headers)).toEqual([null, 'true', null]);
  });

  it('picks the first column on a tie', () => {
    const { headers } = draw([col('a'), col('b')], [['abc', 'xyz']]);
    expect(fills(headers)).toEqual(['true', null]);
  });

  it('skips numeric columns, even when their text is longest', () => {
    const { headers } = draw([col('n', true), col('a')], [['123456789', 'ab']]);
    expect(fills(headers)).toEqual([null, 'true']);
  });

  it('marks no column when every column is numeric', () => {
    const { headers } = draw([col('n', true), col('m', true)], [['1', '2']]);
    expect(fills(headers)).toEqual([null, null]);
  });

  it('counts number cells and the string children of element cells, at any depth', () => {
    const { headers } = draw([col('a'), col('b'), col('c')], [
      ['abcd', 1234567, <strong key="s">ab<em>cdefgh</em></strong>],
    ]);
    // 4, 7 and 8 characters.
    expect(fills(headers)).toEqual([null, null, 'true']);
  });

  it('ignores cells past the last column', () => {
    const { headers } = draw([col('a'), col('b')], [['abc', 'ab', 'a very long dropped cell']]);
    expect(fills(headers)).toEqual(['true', null]);
  });

  it('marks only the th', () => {
    const { container } = draw([col('a')], [['x']]);
    expect(container.querySelectorAll('[data-fill]')).toHaveLength(1);
    expect(container.querySelector('[data-fill]')!.tagName).toBe('TH');
  });
});

describe('DataTable fill column by average text', () => {
  const fills = (headers: Element[]) => headers.map((th) => th.getAttribute('data-fill'));
  // Whether the first body row's cells stay on one line.
  const oneLine = (bodyRows: Element[][]) => bodyRows[0]!.map((td) => td.getAttribute('data-one-line'));
  const longWords = (headers: Element[]) => headers.map((th) => th.getAttribute('data-long-word'));

  it('fills Outcome, not the Started date, in a Deliveries-shaped table and keeps Started on one line', () => {
    const { headers, bodyRows } = draw([col('started'), col('outcome'), col('rounds', true), col('cost', true)], [
      ['2026-12-30 21:29', 'merged after the second review round', '2', '5.65'],
      ['2026-12-31 08:02', 'rejected: tests failed on the build step', '1', '1.20'],
    ]);
    expect(fills(headers)).toEqual([null, 'true', null, null]);
    expect(oneLine(bodyRows)).toEqual(['true', null, 'true', 'true']);
    expect(longWords(headers)).toEqual([null, null, null, null]);
  });

  it('fills What it does in a What changed-shaped table and breaks a File path longer than 32 characters', () => {
    const { headers, bodyRows } = draw([col('file'), col('what it does'), col('change')], [
      ['src/renderer/components/patterns/DataTable.tsx', 'Lets long cells wrap and picks the fill column by average text', 'modified'],
      ['test/unit/dataTable.test.tsx', 'Covers the new fill rule', 'modified'],
    ]);
    expect(fills(headers)).toEqual([null, 'true', null]);
    expect(longWords(headers)).toEqual(['true', null, null]);
    expect(oneLine(bodyRows)).toEqual([null, null, 'true']);
  });

  it('fills Change and gives What it does the prose width when both hold prose beside File paths', () => {
    const { headers } = draw([col('file'), col('what it does'), col('change')], [
      ['src/renderer/components/patterns/DataTable.tsx', 'Picks the fill column', 'Gives the spare width to a prose column instead of the paths'],
      ['test/unit/dataTable.test.tsx', 'Covers the new fill rule', 'Adds a case shaped like the What changed table'],
    ]);
    expect(fills(headers)).toEqual([null, null, 'true']);
    expect(longWords(headers)).toEqual(['true', null, null]);
    expect(headers.map((th) => th.getAttribute('data-prose'))).toEqual([null, 'true', null]);
  });

  it('picks the longest average, not the one longest cell', () => {
    const { headers } = draw([col('a'), col('b')], [
      ['a single very long outlier cell', 'twelve chars'],
      ['x', 'twelve chars'],
      ['y', 'twelve chars'],
    ]);
    expect(fills(headers)).toEqual([null, 'true']);
  });

  it('never keeps the fill column on one line, even when its cells are single words', () => {
    const { headers, bodyRows } = draw([col('a'), col('b')], [['abcdef', 'xyz']]);
    expect(fills(headers)).toEqual(['true', null]);
    expect(oneLine(bodyRows)).toEqual([null, 'true']);
    expect(headers.map((th) => th.getAttribute('data-one-line'))).toEqual([null, 'true']);
  });

  it('lets a non-fill column wrap when a cell holds spaces and more than 20 characters', () => {
    const { bodyRows } = draw([col('a'), col('b'), col('c')], [
      ['twenty chars exactly', 'a much longer description than the others here', 'twenty-one characters'],
      ['x', 'y', 'z'],
    ]);
    // 'twenty-one characters' is 21 characters with a space.
    expect(oneLine(bodyRows)).toEqual(['true', null, null]);
  });

  it('wraps a long header over a date column and keeps the dates on one line', () => {
    const { headers, bodyRows } = draw(
      [{ id: 'started', header: 'Started at, in local time on this machine' }, col('outcome')],
      [['2026-12-30 21:29', 'merged after review']],
    );
    expect(fills(headers)).toEqual([null, 'true']);
    expect(headers[0]!.getAttribute('data-one-line')).toBeNull();
    expect(oneLine(bodyRows)).toEqual(['true', null]);
  });
});

describe('layoutColumns', () => {
  // The fill is the second column, with the longest average text.
  const FILL = 'a description long enough to be the fill column of every row here, always';
  const LONG_WORD = 'src/renderer/components/patterns/DataTable.tsx';
  type Case = [string, DataTableColumn, string, Omit<ColumnLayout, 'fill'>];
  it.each<Case>([
    ['a short word', col('a'), 'merged', { longWord: false, prose: false, headOneLine: true, bodyOneLine: true }],
    ['a date', col('a'), '2026-12-30 21:29', { longWord: false, prose: false, headOneLine: true, bodyOneLine: true }],
    ['a 32-character word', col('a'), 'x'.repeat(32), { longWord: false, prose: false, headOneLine: true, bodyOneLine: true }],
    ['a 33-character word', col('a'), 'x'.repeat(33), { longWord: true, prose: false, headOneLine: false, bodyOneLine: false }],
    ['a long path', col('a'), LONG_WORD, { longWord: true, prose: false, headOneLine: false, bodyOneLine: false }],
    ['a long path among words', col('a'), `see ${LONG_WORD}`, { longWord: true, prose: false, headOneLine: false, bodyOneLine: false }],
    ['a long word in the header', { id: 'a', header: LONG_WORD }, 'ok', { longWord: true, prose: false, headOneLine: false, bodyOneLine: false }],
    ['a long spaced header', { id: 'a', header: 'a header with spaces past twenty' }, 'ok', { longWord: false, prose: false, headOneLine: false, bodyOneLine: true }],
    ['a short sentence', col('a'), 'a sentence that runs past twenty', { longWord: false, prose: true, headOneLine: true, bodyOneLine: false }],
    ['a numeric sentence', col('n', true), 'a sentence that runs past twenty', { longWord: false, prose: false, headOneLine: true, bodyOneLine: false }],
    ['a numeric value', col('n', true), '1,204.00', { longWord: false, prose: false, headOneLine: true, bodyOneLine: true }],
    ['a long numeric word', col('n', true), '1'.repeat(40), { longWord: true, prose: false, headOneLine: false, bodyOneLine: false }],
  ])('lays out a non-fill column holding %s', (_name, column, cell, expected) => {
    const layout = layoutColumns([column, col('fill')], [[cell, FILL]]);
    expect(layout[0]).toEqual({ fill: false, ...expected });
  });

  it('never marks the fill column as a long-word, prose or one-line column', () => {
    const layout = layoutColumns([col('a'), col('b')], [['ok', `${LONG_WORD} and more text`]]);
    expect(layout[1]).toEqual({ fill: true, longWord: false, prose: false, headOneLine: false, bodyOneLine: false });
  });
});

describe('pickFillColumn', () => {
  it('returns -1 when every column is numeric', () => {
    expect(pickFillColumn([col('n', true), col('m', true)], [['1', '22'], ['333', '4']])).toBe(-1);
  });

  it('returns the leftmost non-numeric column when there are no rows', () => {
    expect(pickFillColumn([col('n', true), col('a'), col('b')], [])).toBe(1);
  });

  it('fills a column of short words rather than a longer date column', () => {
    const columns = [col('started'), col('outcome'), col('rounds', true), col('cost', true)];
    const rows = [
      ['2026-12-30 21:29', 'merged', '2', '5.65'],
      ['2026-12-31 08:02', 'rejected', '1', '1.20'],
    ];
    expect(pickFillColumn(columns, rows)).toBe(1);
  });

  it('counts a date column with an empty cell as digit text', () => {
    expect(pickFillColumn([col('started'), col('outcome')], [['2026-12-30 21:29', 'ok'], ['', 'ok']])).toBe(1);
  });

  it('counts a column with one word among dates as text', () => {
    expect(pickFillColumn([col('a'), col('b')], [['2026-12-30 21:29', 'ok'], ['pending', 'ok']])).toBe(0);
  });

  it('fills the longest digit column when no other text column exists', () => {
    expect(pickFillColumn([col('n', true), col('day'), col('when')], [['1', '2026-12-30', '2026-12-30 21:29']])).toBe(2);
  });

  it('counts an empty column as digit text, so a date column fills beside it', () => {
    expect(pickFillColumn([col('blank'), col('when')], [['', '2026-12-30 21:29'], [null, '2026-12-31 08:02']])).toBe(1);
  });

  it('fills the longer prose column, Change, over longer space-free File paths in a What changed-shaped table', () => {
    const columns = [col('file'), col('what it does'), col('change')];
    const rows = [
      ['src/renderer/components/patterns/DataTable.tsx', 'Picks the fill column', 'Gives the spare width to a prose column'],
      ['test/unit/dataTable.test.tsx', 'Covers the fill rule', 'Adds a What changed-shaped case'],
    ];
    expect(pickFillColumn(columns, rows)).toBe(2);
  });

  it('fills a column whose spaces are in one cell only over a longer space-free column', () => {
    expect(pickFillColumn([col('path'), col('note')], [['src/a/long/path/to/file.ts', 'ok'], ['src/b.ts', 'a b']])).toBe(1);
  });

  it('fills the longest space-free column when no column holds spaces', () => {
    const columns = [col('n', true), col('file'), col('kind')];
    const rows = [
      ['1', 'src/renderer/components/patterns/DataTable.tsx', 'modified'],
      ['2', 'test/unit/dataTable.test.tsx', 'added'],
    ];
    expect(pickFillColumn(columns, rows)).toBe(1);
  });

  it('ignores spaces in a numeric column', () => {
    expect(pickFillColumn([col('n', true), col('file'), col('tag')], [['1 2 3', 'src/a/b/c.ts', 'x']])).toBe(1);
  });

  it('averages over every row, counting a missing cell as empty', () => {
    expect(pickFillColumn([col('a'), col('b')], [['abcd', 'abc'], ['abcd'], ['abcd', 'abcdefghij']])).toBe(1);
  });
});

describe('keepsOnOneLine', () => {
  it.each<[string, string[], boolean]>([
    ['one-word cells', ['src/a/very/long/path/with/no/spaces.tsx', 'x'], true],
    ['a date with a space', ['2026-12-30 21:29'], true],
    ['an empty column', [''], true],
    ['no texts', [], true],
    ['a long spaced cell', ['2026-12-30 21:29', 'a sentence that runs past twenty'], false],
  ])('%s', (_name, texts, expected) => {
    expect(keepsOnOneLine(texts)).toBe(expected);
  });
});

describe('holdsLongWord', () => {
  it.each<[string, string[], boolean]>([
    ['short words', ['merged', 'a sentence of short words'], false],
    ['a 32-character word', ['y'.repeat(32)], false],
    ['a 33-character word', ['ok', 'y'.repeat(33)], true],
    ['a long word after a space', [`see ${'y'.repeat(33)}`], true],
    ['no texts', [], false],
  ])('%s', (_name, texts, expected) => {
    expect(holdsLongWord(texts)).toBe(expected);
  });
});

describe('textLength', () => {
  it.each<[string, ReactNode, number]>([
    ['a string', 'abc', 3],
    ['a number', -12.5, 5],
    ['null, undefined and booleans', [null, undefined, true, false], 0],
    ['an array', ['ab', 'cd', 3], 5],
    ['an element with no children', <br key="b" />, 0],
    ['nested elements', <span key="s">a<b>bc</b>{['d', <i key="i">ef</i>]}</span>, 6],
  ])('counts %s', (_name, node, expected) => {
    expect(textLength(node)).toBe(expected);
  });
});

describe('DataTable numeric columns', () => {
  it('sets data-numeric="true" on every th and td of a numeric column and on no other cell', () => {
    const { container, headers, bodyRows } = draw(
      [col('name'), col('count', true), col('flag', false)],
      [
        ['a', '1', 'x'],
        ['b'],
      ],
    );
    expect(headers.map((th) => th.getAttribute('data-numeric'))).toEqual([null, 'true', null]);
    expect(bodyRows.map((row) => row.map((cell) => cell.getAttribute('data-numeric')))).toEqual([
      [null, 'true', null],
      [null, 'true', null],
    ]);
    expect(container.querySelectorAll('[data-numeric]')).toHaveLength(3);
  });
});

describe('DataTable hostile text', () => {
  it('shows a header and a cell holding <img src=x> as text and adds no img element', () => {
    const { container, headers, bodyRows } = draw([{ id: 'h', header: HOSTILE }], [[HOSTILE]]);
    expect(headers[0]!.textContent).toBe(HOSTILE);
    expect(bodyRows[0]![0]!.textContent).toBe(HOSTILE);
    expect(container.querySelector('img')).toBeNull();
  });
});
