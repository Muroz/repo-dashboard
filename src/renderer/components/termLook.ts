// The styles a card gives its status labels. The card and the Legend's samples
// both read them, so a sample looks like the label on a card.

import * as stylex from '@stylexjs/stylex';
import type { TermLook } from '../glossary';

const styles = stylex.create({
  plain: {},
  label: {
    borderColor: '#b0b0b0',
    borderRadius: 4,
    borderStyle: 'solid',
    borderWidth: 1,
    fontSize: 11,
    paddingInline: 4,
  },
  mono: {
    color: '#666',
    fontFamily: 'ui-monospace, monospace',
    fontSize: 12,
  },
  muted: {
    color: '#777',
  },
  hint: {
    color: '#777',
    fontSize: 11,
  },
});

/** The StyleX style for a label with `look`. */
export function termLookStyle(look: TermLook) {
  return styles[look];
}
