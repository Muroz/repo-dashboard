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

// An optional minus, an optional currency sign, digits grouped in threes by
// commas, an optional decimal part and an optional percent sign, as in
// `-$1,204.00`. A group of other than three digits, as in `1,20`, doesn't match.
const GROUPED_NUMBER = /^-?[$€£¥]?\d{1,3}(,\d{3})*(\.\d+)?%?$/;
// The same without commas, as in `$15.65` or `1204`.
const PLAIN_NUMBER = /^-?[$€£¥]?\d+(\.\d+)?%?$/;

/**
 * Whether a column holds numbers: at least one trimmed cell is not `''` and
 * every such cell reads as a number or an amount of money. The protocol has
 * no column type, so the app decides from the cell text. Dates, ids and
 * exponents don't count.
 */
export function isNumericColumn(cells: string[]): boolean {
  const filled = cells.map((cell) => cell.trim()).filter((cell) => cell !== '');
  return filled.length > 0 && filled.every((cell) => GROUPED_NUMBER.test(cell) || PLAIN_NUMBER.test(cell));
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
