// A plugin badge: its label in the colours of its tone. The label is hostile
// plugin output (ADR-0049 clause 16), so it renders only as a text child and,
// for a one-line badge, as the `title` attribute. The tone goes in `data-tone`
// only after `toneColors` has checked it.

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
  // A flex container can't cut its text with an ellipsis, so a one-line badge is an inline block.
  oneLine: {
    display: 'inline-block',
    flexShrink: 1,
    minWidth: 0,
    overflow: 'hidden',
    overflowWrap: 'normal',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  tone: (bg: string, fg: string) => ({ backgroundColor: bg, color: fg }),
});

export interface BadgeProps {
  primitive: BadgePrimitive;
  /** Cuts a long label on one line with an ellipsis and puts the full label in `title`. */
  oneLine?: boolean;
}

export function Badge({ primitive, oneLine = false }: BadgeProps) {
  const { bg, fg } = toneColors(primitive.tone);
  return (
    <span
      data-tone={primitive.tone}
      title={oneLine ? primitive.label : undefined}
      {...stylex.props(styles.badge, oneLine && styles.oneLine, styles.tone(bg, fg))}
    >
      {primitive.label}
    </span>
  );
}
