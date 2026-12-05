// The frame that the code and diff primitives share: a header row for the
// title, and a scrolling monospace box.

import * as stylex from '@stylexjs/stylex';

export const codeFrameStyles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-3)',
    minWidth: 0,
  },
  header: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-4)',
    minWidth: 0,
  },
  title: {
    color: 'var(--color-text)',
    flexGrow: 1,
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  box: {
    backgroundColor: 'var(--color-surface)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-text)',
    fontFamily: 'var(--font-family-mono)',
    fontSize: 'var(--font-size-sm)',
    lineHeight: 'var(--line-height-normal)',
    margin: 0,
    maxWidth: '100%',
    overflowX: 'auto',
    padding: 'var(--space-4)',
  },
});
