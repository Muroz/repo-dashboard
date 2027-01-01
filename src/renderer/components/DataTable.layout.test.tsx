// DataTable measured in Chromium (ADR-0071 clause 7): a short column shrinks
// to its widest cell, the fill column takes the rest of the width, long cells
// wrap instead of clipping, and numeric columns align right in tabular figures.

import { cleanup, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { DataTable } from './patterns/DataTable';

afterEach(cleanup);

const CONTAINER_WIDTH = 960;
const LONG_TEXT = Array.from({ length: 60 }, () => 'description').join(' ');

/** The width of the text inside `cell`, without its padding. */
function contentWidth(cell: Element): number {
  const range = document.createRange();
  range.selectNodeContents(cell);
  return range.getBoundingClientRect().width;
}

function horizontalPadding(cell: Element): number {
  const style = getComputedStyle(cell);
  return parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
}

function renderInContainer(element: ReactElement) {
  const { container } = render(<div style={{ width: CONTAINER_WIDTH }}>{element}</div>);
  return container;
}

describe('DataTable column widths', () => {
  it('fits the date column to its content and gives the description column the rest', () => {
    const container = renderInContainer(
      <DataTable
        columns={[
          { id: 'date', header: 'Date' },
          { id: 'description', header: 'Description' },
        ]}
        rows={[
          ['2026-01-01', LONG_TEXT],
          ['2026-01-01', 'Short note'],
        ]}
      />,
    );
    const table = container.querySelector('table')!;
    const [dateHead, descriptionHead] = [...container.querySelectorAll('th')];
    expect(descriptionHead!.getAttribute('data-fill')).toBe('true');

    const dateCells = [dateHead!, ...container.querySelectorAll('tbody td:first-child')];
    const widest = Math.max(...dateCells.map(contentWidth));
    expect(widest).toBeGreaterThan(0);
    const dateWidth = dateHead!.getBoundingClientRect().width;
    // Half a pixel covers sub-pixel rounding of the text box.
    expect(dateWidth).toBeLessThanOrEqual(widest + horizontalPadding(dateHead!) + 0.5);

    expect(table.getBoundingClientRect().width).toBeCloseTo(CONTAINER_WIDTH, 0);
    expect(descriptionHead!.getBoundingClientRect().width).toBeCloseTo(CONTAINER_WIDTH - dateWidth, 0);
  });
});

describe('DataTable wrapping', () => {
  // Wider than the whole 720px table at the table's font size, so it must break.
  const LONG_WORD = 'W'.repeat(60);
  const SENTENCE = 'This sentence is long enough that it has to wrap onto more than one line in a narrow table.';

  it('never clips a cell: a word wider than the column breaks, and the table stays inside 720px', () => {
    const { container } = render(
      <div style={{ width: 720 }}>
        <DataTable
          columns={[
            { id: 'name', header: 'Name' },
            { id: 'detail', header: 'Detail' },
            { id: 'note', header: 'Note' },
          ]}
          rows={[
            ['first', LONG_WORD, 'ok'],
            ['second', SENTENCE, 'fine'],
          ]}
        />
      </div>,
    );
    const table = container.querySelector('table')!;
    expect(table.getBoundingClientRect().width).toBeLessThanOrEqual(720.5);
    const cells = [...container.querySelectorAll('th, td')];
    expect(cells).toHaveLength(9);
    for (const cell of cells) expect(cell.scrollWidth).toBe(cell.clientWidth);

    const wordCell = [...container.querySelectorAll('td')].find((td) => td.textContent === LONG_WORD)!;
    const lineHeight = parseFloat(getComputedStyle(wordCell).lineHeight);
    const range = document.createRange();
    range.selectNodeContents(wordCell);
    expect(range.getClientRects().length).toBeGreaterThan(1);
    expect(range.getBoundingClientRect().height).toBeGreaterThan(lineHeight * 1.5);
  });

  // A file name wider than the whole 720px table, and far past the 32-character
  // word cap. It has no hyphen or slash, where Chromium could break it anyway.
  const LONG_FILE_NAME = `${'GeneratedDataTableLayoutModule'.repeat(4)}.tsx`;
  // Longer than LONG_FILE_NAME, so What it does, not File, is the fill.
  const WHAT =
    'Lets long cells wrap instead of clipping them, and gives the spare width of the table to the column whose cells hold the longest text on average across every row.';

  it.each<[string, { id: string; header: string; numeric?: boolean }[], string[][], string]>([
    [
      'a path wider than the table in a non-fill File column',
      [
        { id: 'file', header: 'File' },
        { id: 'what', header: 'What it does' },
        { id: 'change', header: 'Change' },
      ],
      [
        [LONG_FILE_NAME, WHAT, 'modified'],
        ['test/unit/dataTable.test.tsx', WHAT, 'added'],
      ],
      'What it does',
    ],
    [
      'a long header over a date column',
      [
        { id: 'started', header: 'Started at, in local time on the machine that ran the job' },
        { id: 'outcome', header: 'Outcome' },
        { id: 'cost', header: 'Cost', numeric: true },
      ],
      [
        ['2026-12-30 21:29', 'merged', '5.65'],
        ['2026-12-31 08:02', 'rejected', '1.20'],
      ],
      'Outcome',
    ],
    [
      'a header word wider than the table over a date column',
      [
        { id: 'started', header: LONG_FILE_NAME },
        { id: 'outcome', header: 'Outcome' },
      ],
      [['2026-12-30 21:29', 'merged after the second review round']],
      'Outcome',
    ],
  ])('keeps %s inside 720px without clipping a cell', (_name, columns, rows, fillHeader) => {
    const { container } = render(
      <div style={{ width: 720 }}>
        <DataTable columns={columns} rows={rows} />
      </div>,
    );
    expect(container.querySelector('th[data-fill]')!.textContent).toBe(fillHeader);
    const table = container.querySelector('table')!;
    expect(table.getBoundingClientRect().width).toBeLessThanOrEqual(720.5);
    for (const cell of container.querySelectorAll('th, td')) expect(cell.scrollWidth).toBe(cell.clientWidth);
  });

  const lines = (cell: Element) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    return range.getClientRects().length;
  };

  it('breaks a long File path but splits no short word or date beside it', () => {
    const { container } = render(
      <div style={{ width: 720 }}>
        <DataTable
          columns={[
            { id: 'file', header: 'File' },
            { id: 'what', header: 'What it does' },
            { id: 'when', header: 'When' },
            { id: 'change', header: 'Change' },
          ]}
          rows={[
            [LONG_FILE_NAME, WHAT, '2026-12-30 21:29', 'modified'],
            ['test/unit/dataTable.test.tsx', WHAT, '2026-12-31 08:02', 'added'],
          ]}
        />
      </div>,
    );
    expect(container.querySelector('th[data-fill]')!.textContent).toBe('What it does');
    const fileHead = container.querySelector('th')!;
    expect(fileHead.getAttribute('data-long-word')).toBe('true');
    const [path, , when, change, shortPath] = [...container.querySelectorAll('td')];
    expect(lines(path!)).toBeGreaterThan(1);
    // The File column breaks its long path, but its short words stay whole.
    expect(lines(fileHead)).toBe(1);
    expect(lines(shortPath!)).toBe(1);
    expect(lines(when!)).toBe(1);
    expect(lines(change!)).toBe(1);
  });

  // Each long-word column has a token width. Under auto table layout a cell's
  // width is its column's minimum, so several such columns, or a container
  // narrower than two of them, must still fit.
  it.each<[string, number, string[]]>([
    ['two long-word columns at 720px', 720, ['File', 'Source']],
    ['three long-word columns at 720px', 720, ['File', 'Source', 'Target']],
    ['one long-word column at 400px', 400, ['File']],
    ['two long-word columns at 400px', 400, ['File', 'Source']],
  ])('keeps %s inside the container without clipping or splitting a header', (_name, width, headers) => {
    const { container } = render(
      <div style={{ width }}>
        <DataTable
          columns={[
            ...headers.map((header) => ({ id: header, header })),
            { id: 'what', header: 'What it does' },
            { id: 'change', header: 'Change' },
          ]}
          rows={[[...headers.map(() => LONG_FILE_NAME), WHAT, 'modified']]}
        />
      </div>,
    );
    const heads = [...container.querySelectorAll('th')];
    expect(heads.map((th) => th.getAttribute('data-long-word'))).toEqual([...headers.map(() => 'true'), null, null]);
    expect(container.querySelector('table')!.getBoundingClientRect().width).toBeLessThanOrEqual(width + 0.5);
    for (const cell of container.querySelectorAll('th, td')) expect(cell.scrollWidth).toBe(cell.clientWidth);
    for (const head of heads.slice(0, headers.length)) expect(lines(head)).toBe(1);
  });

  it('keeps both prose columns of a What changed-shaped table at least 160px wide at 960px and wraps the File paths', () => {
    const paths = [
      'src/renderer/components/patterns/DataTable.tsx',
      'src/renderer/components/repoCard/pluginSlot/PluginSlotActionButtons.layout.test.tsx',
      'test/unit/dataTable.test.tsx',
    ];
    const container = renderInContainer(
      <DataTable
        columns={[
          { id: 'file', header: 'File' },
          { id: 'what', header: 'What it does' },
          { id: 'change', header: 'Change' },
        ]}
        rows={[
          [paths[0]!, 'Picks the fill column', 'Gives the spare width to a prose column instead of the column of file paths'],
          [paths[1]!, 'Measures the columns', 'Adds a case shaped like the What changed table of a task page'],
          [paths[2]!, 'Covers the fill rule', 'Checks which column fills when only one holds spaces'],
        ]}
      />,
    );
    const [fileHead, whatHead, changeHead] = [...container.querySelectorAll('th')];
    expect(changeHead!.getAttribute('data-fill')).toBe('true');
    expect(whatHead!.getBoundingClientRect().width).toBeGreaterThanOrEqual(160);
    expect(changeHead!.getBoundingClientRect().width).toBeGreaterThanOrEqual(160);

    // File takes no spare width: its longest path is wider than the column, so it wraps.
    const fileCells = [...container.querySelectorAll('tbody td:first-child')];
    const longest = fileCells.find((td) => td.textContent === paths[1])!;
    expect(lines(longest)).toBeGreaterThan(1);
    expect(fileHead!.getBoundingClientRect().width).toBeLessThan(changeHead!.getBoundingClientRect().width);
    expect(container.querySelector('table')!.getBoundingClientRect().width).toBeLessThanOrEqual(CONTAINER_WIDTH + 0.5);
    for (const cell of container.querySelectorAll('th, td')) expect(cell.scrollWidth).toBe(cell.clientWidth);
  });

  it('splits no Outcome word and keeps the Started date on one line in a roomy Deliveries-shaped table', () => {
    const container = renderInContainer(
      <DataTable
        columns={[
          { id: 'started', header: 'Started' },
          { id: 'outcome', header: 'Outcome' },
          { id: 'rounds', header: 'Rounds', numeric: true },
          { id: 'cost', header: 'Cost', numeric: true },
        ]}
        rows={[
          ['2026-12-30 21:29', 'merged', '2', '5.65'],
          ['2026-12-31 08:02', 'rejected', '1', '1.20'],
        ]}
      />,
    );
    const heads = [...container.querySelectorAll('th')];
    expect(heads.map((th) => th.getAttribute('data-fill'))).toEqual([null, 'true', null, null]);

    const wordWidth = (word: string) => {
      const probe = document.createElement('span');
      probe.textContent = word;
      probe.style.whiteSpace = 'nowrap';
      container.querySelector('td')!.append(probe);
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      return width;
    };
    for (const td of container.querySelectorAll('td:nth-child(2)')) {
      const padding = horizontalPadding(td);
      expect(td.clientWidth - padding).toBeGreaterThanOrEqual(wordWidth(td.textContent!));
    }

    for (const td of container.querySelectorAll('td:first-child')) {
      expect(getComputedStyle(td).whiteSpace).toBe('nowrap');
      const range = document.createRange();
      range.selectNodeContents(td);
      expect(range.getClientRects()).toHaveLength(1);
    }
  });
});

describe('DataTable numeric columns', () => {
  it('aligns every th and td of a numeric column right in tabular figures', () => {
    const container = renderInContainer(
      <DataTable
        columns={[
          { id: 'name', header: 'Name' },
          { id: 'cost', header: 'Cost', numeric: true },
        ]}
        rows={[
          ['Build', '5.65'],
          ['Test', '1,204.00'],
        ]}
      />,
    );
    const numericCells = [...container.querySelectorAll('th:nth-child(2), td:nth-child(2)')];
    expect(numericCells).toHaveLength(3);
    for (const cell of numericCells) {
      const style = getComputedStyle(cell);
      expect(style.textAlign).toBe('right');
      expect(style.fontVariantNumeric).toBe('tabular-nums');
    }
    for (const cell of container.querySelectorAll('th:nth-child(1), td:nth-child(1)')) {
      const style = getComputedStyle(cell);
      expect(style.textAlign).not.toBe('right');
      expect(style.fontVariantNumeric).toBe('normal');
    }
  });
});
