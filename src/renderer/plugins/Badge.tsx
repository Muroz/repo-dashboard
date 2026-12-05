// A plugin badge: its label in the colours of its tone. The label is hostile
// plugin output (ADR-0049 clause 16), so it renders only as a text child. The
// tone goes in `data-tone` only after `toneColors` has checked it.

import * as stylex from '@stylexjs/stylex';
import type { BadgePrimitive } from '../../shared/pluginViews';
import { toneColors } from './tones';

const styles = stylex.create({
  badge: {
    alignItems: 'center',
    borderRadius: 'var(--radius-pill)',
    display: 'inline-flex',
    fontSize: 'var(--font-size-xs)',
    fontWeight: 'var(--font-weight-medium)',
    lineHeight: 'var(--line-height-tight)',
    maxWidth: '100%',
    overflowWrap: 'anywhere',
    paddingBlock: 'var(--space-1)',
    paddingInline: 'var(--space-4)',
  },
  tone: (bg: string, fg: string) => ({ backgroundColor: bg, color: fg }),
});

export function Badge({ primitive }: { primitive: BadgePrimitive }) {
  const { bg, fg } = toneColors(primitive.tone);
  return (
    <span data-tone={primitive.tone} {...stylex.props(styles.badge, styles.tone(bg, fg))}>
      {primitive.label}
    </span>
  );
}
