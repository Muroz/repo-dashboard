// DataTable measured in Chromium (ADR-0071 clause 7): a short column shrinks
// to its widest cell, the fill column takes the rest of the width, and numeric
// columns align right in tabular figures.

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
