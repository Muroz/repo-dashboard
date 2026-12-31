// A plugin's label and value pairs, as a description list. Every string is
// hostile plugin output (ADR-0049 clause 16), so each renders only as a text
// child. A value also goes in its `dd`'s `title` attribute, which the browser
// shows as plain text.
//
// Each stat sits in a grid column `--plugin-stat-column-width` wide, so stats
// line up whatever their values' length. A container narrower than one column
// shrinks the column to fit. A value wider than its column stays on one line
// and ends in an ellipsis, and the `title` tooltip shows it in full (ADR-0019
// clause 2).

import * as stylex from '@stylexjs/stylex';
import type { StatsPrimitive } from '../../shared/pluginViews';

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-3)',
    minWidth: 0,
  },
  title: {
    color: 'var(--color-text)',
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
    overflowWrap: 'anywhere',
  },
  list: {
    columnGap: 'var(--space-section)',
    display: 'grid',
    gridTemplateColumns:
      'repeat(auto-fill, minmax(min(100%, var(--plugin-stat-column-width)), var(--plugin-stat-column-width)))',
    margin: 0,
    rowGap: 'var(--space-group)',
  },
  item: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-1)',
    minWidth: 0,
  },
  label: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-xs)',
    lineHeight: 'var(--line-height-tight)',
    overflowWrap: 'anywhere',
  },
  value: {
    color: 'var(--color-text)',
    fontSize: 'var(--font-size-lg)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

export function Stats({ primitive }: { primitive: StatsPrimitive }) {
  return (
    <div {...stylex.props(styles.root)}>
      {primitive.title !== undefined && <p {...stylex.props(styles.title)}>{primitive.title}</p>}
      <dl {...stylex.props(styles.list)}>
        {primitive.items.map((item, index) => (
          <div key={index} {...stylex.props(styles.item)}>
            <dt {...stylex.props(styles.label)}>{item.label}</dt>
            <dd title={String(item.value)}{...stylex.props(styles.value)}>
              {item.value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
