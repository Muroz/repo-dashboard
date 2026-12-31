// @vitest-environment jsdom
// DataTable, the one table component (ADR-0071 clauses 6 and 7): its markup,
// how it fits rows to the columns, which column fills the width, where it
// marks numeric cells, and that cell text stays text (ADR-0049 clause 3).

import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { DataTable, textLength, type DataTableColumn } from '../../src/renderer/components/patterns/DataTable';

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
