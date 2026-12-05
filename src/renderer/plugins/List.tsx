// A plugin's grouped list. Each item shows its title, detail and meta text,
// and a tone, when it has one, colours the item's leading edge. Every string
// is hostile plugin output (ADR-0049 clause 16). The titles, detail and meta
// render only as text children. The tone also goes in `data-tone`, but only
// after `toneColors` has checked it is one of the five tone names.

import * as stylex from '@stylexjs/stylex';
import type { ListItem, ListPrimitive } from '../../shared/pluginViews';
import { toneColors } from './tones';

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-5)',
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
  group: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
  },
  groupTitle: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
    fontWeight: 'var(--font-weight-medium)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
    overflowWrap: 'anywhere',
  },
  items: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  item: {
    borderInlineStartColor: 'var(--color-transparent)',
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 'var(--space-1)',
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-1)',
    minWidth: 0,
    paddingInlineStart: 'var(--space-4)',
  },
  tone: (color: string) => ({ borderInlineStartColor: color }),
  itemTitle: {
    color: 'var(--color-text)',
    fontSize: 'var(--font-size-md)',
    lineHeight: 'var(--line-height-tight)',
    overflowWrap: 'anywhere',
  },
  secondary: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
    lineHeight: 'var(--line-height-normal)',
    overflowWrap: 'anywhere',
  },
});

function Item({ item }: { item: ListItem }) {
  const toneStyle = item.tone === undefined ? null : styles.tone(toneColors(item.tone).fg);
  return (
    <li data-tone={item.tone} {...stylex.props(styles.item, toneStyle)}>
      <span {...stylex.props(styles.itemTitle)}>{item.title}</span>
      {item.detail !== undefined && <span {...stylex.props(styles.secondary)}>{item.detail}</span>}
      {item.meta !== undefined && <span {...stylex.props(styles.secondary)}>{item.meta}</span>}
    </li>
  );
}

export function List({ primitive }: { primitive: ListPrimitive }) {
  return (
    <div {...stylex.props(styles.root)}>
      {primitive.title !== undefined && <p {...stylex.props(styles.title)}>{primitive.title}</p>}
      {primitive.groups.map((group, groupIndex) => (
        <div key={groupIndex} {...stylex.props(styles.group)}>
          {group.title !== undefined && <p {...stylex.props(styles.groupTitle)}>{group.title}</p>}
          <ul {...stylex.props(styles.items)}>
            {group.items.map((item, index) => (
              <Item key={index} item={item} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
