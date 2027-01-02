// The styles a card gives its status labels. The card and the Legend's samples
// both read them, so a sample looks like the label on a card.

import * as stylex from '@stylexjs/stylex';
import type { TermLook } from '../glossary';

const styles = stylex.create({
  plain: {},
  label: {
    borderColor: 'var(--color-border-strong)',
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-xs)',
    fontWeight: 'var(--font-weight-medium)',
    paddingInline: 'var(--space-item)',
  },
  mono: {
    color: 'var(--color-text-muted)',
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-sm)',
  },
  muted: {
    color: 'var(--color-text-muted)',
  },
  hint: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-xs)',
  },
});

/** The StyleX style for a label with `look`. */
export function termLookStyle(look: TermLook) {
  return styles[look];
}
