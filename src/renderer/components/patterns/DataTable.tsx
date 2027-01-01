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
// table's auto layout, `width: 1%` shrinks a column to its min-content width,
// and the one `auto` column takes the width that is left.
//
// Cells wrap instead of clipping. `break-word` with `wordBreak: normal` keeps a
// wrapping column's min-content at its longest word, so a shrunk column never
// splits a word. The fill column uses `anywhere`: it takes the spare width
// anyway, and its min-content must not count a word wider than the table, so
// such a word breaks inside the fill instead of widening the table.
//
// A non-fill column with a word longer than LONG_WORD_MAX_LENGTH, such as a
// file path, also uses `anywhere`, with a token width instead of `1%`. Under
// `1%`, `anywhere` would shrink it to one character and split every word.
// Chromium takes the token width as the column's preferred width, not its
// minimum: when several such columns, or a narrow container, leave too little
// room, it shrinks them so the table still fits (see DataTable.layout.test.tsx).
//
// A non-fill column of prose, whose cells wrap at spaces, asks for a token
// width the same way, so it keeps a readable width beside the fill instead of
// shrinking to its longest word.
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
    tableLayout: 'auto',
    width: '100%',
  },
  cell: {
    borderBottomColor: 'var(--color-border)',
    borderBottomStyle: 'solid',
    borderBottomWidth: 1,
    overflowWrap: 'break-word',
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-group)',
    textAlign: 'start',
    verticalAlign: 'top',
    wordBreak: 'normal',
  },
  head: {
    color: 'var(--color-text-muted)',
    fontWeight: 'var(--font-weight-group-label)',
  },
  fit: {
    width: '1%',
  },
  longWord: {
    overflowWrap: 'anywhere',
    width: 'var(--size-table-long-word-column)',
  },
  prose: {
    width: 'var(--size-table-prose-column)',
  },
  oneLine: {
    whiteSpace: 'nowrap',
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

/** The text in `node`: strings and numbers, and the children of elements, at any depth. */
function textOf(node: ReactNode): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map((child) => textOf(child as ReactNode)).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

/** The length of the text in `node`: strings and numbers, and the children of elements, at any depth. */
export function textLength(node: ReactNode): number {
  return textOf(node).length;
}

/** Digits with only spaces and `. , : / + -` between them, such as `2026-12-30 21:29` or `5.65`. */
const DIGIT_TEXT = /^[\d\s.,:/+-]*\d[\d\s.,:/+-]*$/;

/** Whether every non-empty cell of column `index` is digit text. An empty column counts as digit text. */
function holdsDigitText(rows: readonly ReactNode[][], index: number): boolean {
  return rows.every((row) => {
    const text = textOf(row[index]).trim();
    return text === '' || DIGIT_TEXT.test(text);
  });
}

/** Whether some cell of column `index` holds whitespace. */
function holdsSpaces(rows: readonly ReactNode[][], index: number): boolean {
  return rows.some((row) => /\s/.test(textOf(row[index])));
}

/**
 * The index of the non-numeric column with the longest average cell text, the
 * leftmost on a tie, or -1 when every column is numeric. The search runs over
 * the first of these groups that has a column:
 *
 * 1. Text with spaces, so a prose column fills beside a column of file paths.
 * 2. Other text, whose cells hold no spaces.
 * 3. Digit text, such as a date, so a date column fits its content beside a
 *    column of short words even though the date holds a space.
 */
export function pickFillColumn(columns: readonly DataTableColumn[], rows: readonly ReactNode[][]): number {
  const candidates = columns.flatMap((column, index) => (column.numeric ? [] : [index]));
  const words = candidates.filter((index) => !holdsDigitText(rows, index));
  const prose = words.filter((index) => holdsSpaces(rows, index));
  const group = prose.length > 0 ? prose : words.length > 0 ? words : candidates;
  let best = -1;
  let bestAverage = -1;
  for (const index of group) {
    const total = rows.reduce((sum, row) => sum + textLength(row[index]), 0);
    const average = rows.length === 0 ? 0 : total / rows.length;
    if (average > bestAverage) {
      best = index;
      bestAverage = average;
    }
  }
  return best;
}

/** Text up to this length, such as `2026-12-30 21:29`, stays on one line even with a space in it. */
const ONE_LINE_MAX_LENGTH = 20;

/** A non-fill column with a word longer than this breaks it inside the word. */
const LONG_WORD_MAX_LENGTH = 32;

/** Whether every text is short, such as a date, or holds no whitespace. */
export function keepsOnOneLine(texts: readonly string[]): boolean {
  return texts.every((text) => !/\s/.test(text) || text.length <= ONE_LINE_MAX_LENGTH);
}

/** Whether some text holds a run of non-whitespace longer than LONG_WORD_MAX_LENGTH. */
export function holdsLongWord(texts: readonly string[]): boolean {
  return texts.some((text) => text.split(/\s+/).some((word) => word.length > LONG_WORD_MAX_LENGTH));
}

export interface ColumnLayout {
  /** The one column that takes the spare width. */
  fill: boolean;
  /** A non-fill column that breaks its long words at the long-word token width. */
  longWord: boolean;
  /** A non-fill, non-numeric column whose body cells wrap at spaces, at the prose token width. */
  prose: boolean;
  /** The header cell stays on one line. */
  headOneLine: boolean;
  /** Every body cell stays on one line. */
  bodyOneLine: boolean;
}

/**
 * How each column sizes and wraps. The header and the body cells decide one
 * line apart, so a long header wraps over a date column whose dates stay whole.
 */
export function layoutColumns(columns: readonly DataTableColumn[], rows: readonly ReactNode[][]): ColumnLayout[] {
  const fill = pickFillColumn(columns, rows);
  return columns.map((column, index) => {
    const body = rows.map((row) => textOf(row[index]));
    const isFill = index === fill;
    const longWord = !isFill && holdsLongWord([column.header, ...body]);
    const canKeepOneLine = !isFill && !longWord;
    const bodyOneLine = canKeepOneLine && keepsOnOneLine(body);
    return {
      fill: isFill,
      longWord,
      prose: canKeepOneLine && !bodyOneLine && column.numeric !== true,
      headOneLine: canKeepOneLine && keepsOnOneLine([column.header]),
      bodyOneLine,
    };
  });
}

/**
 * The one table component (ADR-0071 clauses 6 and 7). Cell nodes render as
 * given, so a caller passes plugin text as strings and React draws it as text
 * (ADR-0049 clause 3).
 */
export function DataTable({ columns, rows }: DataTableProps) {
  const cut = rows.map((row) => columns.map((_, index) => row[index]));
  const layout = layoutColumns(columns, cut);
  const cellProps = (index: number, head: boolean) => {
    const column = layout[index]!;
    const oneLine = head ? column.headOneLine : column.bodyOneLine;
    return {
      ...stylex.props(
        styles.cell,
        head && styles.head,
        column.fill ? styles.fill : column.longWord ? styles.longWord : column.prose ? styles.prose : styles.fit,
        oneLine && styles.oneLine,
        columns[index]!.numeric === true && styles.numeric,
      ),
      'data-numeric': columns[index]!.numeric === true ? 'true' : undefined,
      'data-one-line': oneLine ? 'true' : undefined,
    };
  };
  return (
    <div {...stylex.props(styles.wrap)}>
      <table {...stylex.props(styles.table)}>
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th
                key={index}
                scope="col"
                data-fill={layout[index]!.fill ? 'true' : undefined}
                data-long-word={layout[index]!.longWord ? 'true' : undefined}
                data-prose={layout[index]!.prose ? 'true' : undefined}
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
