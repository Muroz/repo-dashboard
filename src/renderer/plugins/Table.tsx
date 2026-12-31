// A plugin's table: column headings and rows of cells, drawn by `DataTable`.
// The title, headings and cells are hostile plugin output (ADR-0049 clause
// 16), so each renders only as a text child.

import * as stylex from '@stylexjs/stylex';
import type { TablePrimitive } from '../../shared/pluginViews';
import { DataTable } from '../components/patterns/DataTable';

const styles = stylex.create({
  title: {
    color: 'var(--color-text)',
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
    overflowWrap: 'anywhere',
    paddingBottom: 'var(--space-3)',
  },
});

// An optional minus, digits, an optional decimal part and an optional percent
// sign. Currency signs, thousands commas, spaces and exponents don't match.
const NUMBER = /^-?\d+(\.\d+)?%?$/;

/**
 * Whether a column holds numbers: at least one cell is not `''` and every
 * such cell reads as a number. The protocol has no column type, so the app
 * decides from the cell text.
 */
export function isNumericColumn(cells: string[]): boolean {
  const filled = cells.filter((cell) => cell !== '');
  return filled.length > 0 && filled.every((cell) => NUMBER.test(cell));
}

export function Table({ primitive }: { primitive: TablePrimitive }) {
  const columns = primitive.columns.map((header, index) => ({
    id: String(index),
    header,
    numeric: isNumericColumn(primitive.rows.map((row) => (row[index] === undefined ? '' : String(row[index])))),
  }));
  return (
    <div>
      {primitive.title !== undefined && <p {...stylex.props(styles.title)}>{primitive.title}</p>}
      <DataTable columns={columns} rows={primitive.rows} />
    </div>
  );
}
