// A plugin's label and value pairs, as a description list. Every string is
// hostile plugin output (ADR-0049 clause 16), so each renders only as a text
// child.
//
// Each stat is as wide as its label or value, with `--space-group` between
// stats, so a row of short stats stays on one line. The stats wrap onto more
// rows only when the container runs out of width. A stat never grows past the
// container: a value longer than the container breaks anywhere, so a narrow
// page never scrolls sideways.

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
    columnGap: 'var(--space-group)',
    display: 'flex',
    flexWrap: 'wrap',
    margin: 0,
    minWidth: 0,
    rowGap: 'var(--space-group)',
  },
  item: {
    display: 'flex',
    flexBasis: 'auto',
    flexDirection: 'column',
    flexGrow: 0,
    flexShrink: 0,
    gap: 'var(--space-1)',
    maxWidth: '100%',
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
    overflowWrap: 'anywhere',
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
            <dd {...stylex.props(styles.value)}>{item.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
