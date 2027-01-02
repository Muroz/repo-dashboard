// The pill shape of a card's type badges and upstream label. The Legend's
// swatches use it too, so a swatch looks like the badge on a card. The colours
// come from `typeColorStyle` or `upstreamPillStyle`.

import * as stylex from '@stylexjs/stylex';

export const badgeStyles = stylex.create({
  badge: {
    borderRadius: 'var(--radius-pill)',
    flexShrink: 0,
    fontSize: 'var(--font-size-xs)',
    fontWeight: 'var(--font-weight-medium)',
    lineHeight: 'var(--line-height-tight)',
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-item)',
  },
});
