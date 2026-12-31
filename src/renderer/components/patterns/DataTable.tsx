import * as stylex from '@stylexjs/stylex';
import { isValidElement, type ReactNode } from 'react';

export interface DataTableColumn {
  id: string;
  header: string;
  /** Right-aligns the column in tabular figures. */
  numeric?: boolean;
}

export interface DataTableProps {
  columns: DataTableColumn[];
  /** One node per column. A short row gets empty cells, and cells past the last column are dropped. */
  rows: ReactNode[][];
}

// The only column widths in the renderer (ADR-0071 clause 7). Under the
// table's auto layout, `width: 0` with `nowrap` shrinks a column to its widest
// cell, and the one `auto` column takes the width that is left.
const styles = stylex.create({
  wrap: {
    maxWidth: '100%',
    overflowX: 'auto',
  },
  table: {
    borderCollapse: 'collapse',
    color: 'var(--color-text)',
    fontSize: 'var(--font-size-sm)',
    lineHeight: 'var(--line-height-normal)',
    width: '100%',
  },
  cell: {
    borderBottomColor: 'var(--color-border)',
    borderBottomStyle: 'solid',
    borderBottomWidth: 1,
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-group)',
    textAlign: 'start',
    verticalAlign: 'top',
  },
  head: {
    color: 'var(--color-text-muted)',
    fontWeight: 'var(--font-weight-group-label)',
  },
  fit: {
    whiteSpace: 'nowrap',
    width: 0,
  },
  fill: {
    overflowWrap: 'anywhere',
    width: 'auto',
  },
  numeric: {
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'right',
  },
});

/** The length of the text in `node`: strings and numbers, and the children of elements, at any depth. */
export function textLength(node: ReactNode): number {
  if (typeof node === 'string') return node.length;
  if (typeof node === 'number') return String(node).length;
  if (Array.isArray(node)) return node.reduce<number>((sum, child) => sum + textLength(child as ReactNode), 0);
  if (isValidElement<{ children?: ReactNode }>(node)) return textLength(node.props.children);
  return 0;
}

/**
 * The index of the non-numeric column with the longest cell text, the first
 * on a tie, or -1 when every column is numeric.
 */
function fillColumn(columns: readonly DataTableColumn[], rows: readonly ReactNode[][]): number {
  let best = -1;
  let bestLength = -1;
  columns.forEach((column, index) => {
    if (column.numeric) return;
    const longest = rows.reduce((max, row) => Math.max(max, textLength(row[index])), 0);
    if (longest > bestLength) {
      best = index;
      bestLength = longest;
    }
  });
  return best;
}

/**
 * The one table component (ADR-0071 clauses 6 and 7). Cell nodes render as
 * given, so a caller passes plugin text as strings and React draws it as text
 * (ADR-0049 clause 3).
 */
export function DataTable({ columns, rows }: DataTableProps) {
  const cut = rows.map((row) => columns.map((_, index) => row[index]));
  const fill = fillColumn(columns, cut);
  const cellProps = (index: number, head: boolean) => ({
    ...stylex.props(
      styles.cell,
      head && styles.head,
      index === fill ? styles.fill : styles.fit,
      columns[index]!.numeric === true && styles.numeric,
    ),
    'data-numeric': columns[index]!.numeric === true ? 'true' : undefined,
  });
  return (
    <div {...stylex.props(styles.wrap)}>
      <table {...stylex.props(styles.table)}>
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th
                key={index}
                scope="col"
                data-fill={index === fill ? 'true' : undefined}
                {...cellProps(index, true)}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cut.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, index) => (
                <td key={index} {...cellProps(index, false)}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
