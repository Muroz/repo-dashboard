// A plugin's table: column headings and rows of cells. The title, headings and
// cells are hostile plugin output (ADR-0049 clause 16), so each renders only as
// a text child.

import * as stylex from '@stylexjs/stylex';
import type { TablePrimitive } from '../../shared/pluginViews';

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
  caption: {
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    overflowWrap: 'anywhere',
    paddingBottom: 'var(--space-3)',
    textAlign: 'start',
  },
  cell: {
    borderBottomColor: 'var(--color-border)',
    borderBottomStyle: 'solid',
    borderBottomWidth: 1,
    overflowWrap: 'anywhere',
    paddingBlock: 'var(--space-2)',
    paddingInline: 'var(--space-4)',
    textAlign: 'start',
    verticalAlign: 'top',
  },
  head: {
    color: 'var(--color-text-muted)',
    fontWeight: 'var(--font-weight-medium)',
  },
});

export function Table({ primitive }: { primitive: TablePrimitive }) {
  return (
    <div {...stylex.props(styles.wrap)}>
      <table {...stylex.props(styles.table)}>
        {primitive.title !== undefined && <caption {...stylex.props(styles.caption)}>{primitive.title}</caption>}
        <thead>
          <tr>
            {primitive.columns.map((column, index) => (
              <th key={index} scope="col" {...stylex.props(styles.cell, styles.head)}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {primitive.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, index) => (
                <td key={index} {...stylex.props(styles.cell)}>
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
