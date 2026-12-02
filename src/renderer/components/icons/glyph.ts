// Sizes every icon svg. The size goes in CSS, not in the svg's width and
// height attributes, because those attributes don't accept `var()`.

import * as stylex from '@stylexjs/stylex';

export const glyphStyles = stylex.create({
  glyph: {
    height: 'var(--size-icon-glyph)',
    width: 'var(--size-icon-glyph)',
  },
});
