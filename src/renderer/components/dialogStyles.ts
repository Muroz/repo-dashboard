// The one stylesheet for every modal dialog: the backdrop, the raised panel,
// its title, text and action row. Give a new dialog's Overlay
// `dialogStyles.overlay` and its Content `dialogStyles.panel`;
// `test/unit/dialog.styles.test.ts` checks every dialog in the renderer does.
// Action buttons inside a dialog render through the shared `Button` (ADR-0076
// clause 6). `dialogStyles.button` sizes the dialog buttons that still take
// `controlStyles.button` instead.

import * as stylex from '@stylexjs/stylex';

export const dialogStyles = stylex.create({
  overlay: {
    backgroundColor: 'var(--color-overlay)',
    inset: 0,
    position: 'fixed',
  },
  panel: {
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-lg)',
    borderStyle: 'solid',
    borderWidth: 1,
    boxShadow: 'var(--shadow-lg)',
    color: 'var(--color-text)',
    display: 'flex',
    flexDirection: 'column',
    fontFamily: 'var(--font-family-sans)',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-group)',
    left: '50%',
    lineHeight: 'var(--line-height-normal)',
    maxHeight: '80vh',
    maxWidth: 520,
    padding: 'var(--space-section)',
    position: 'fixed',
    top: '50%',
    transform: 'translate(-50%, -50%)',
    width: '90vw',
  },
  /** A confirmation with one sentence of text. */
  narrow: {
    maxWidth: 480,
  },
  /** A dialog that shows a note or the Legend's table. */
  wide: {
    maxWidth: 640,
  },
  title: {
    fontSize: 'var(--font-size-lg)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
  },
  text: {
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
  description: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
  },
  actions: {
    display: 'flex',
    gap: 'var(--space-item)',
    justifyContent: 'flex-end',
  },
  button: {
    fontSize: 'var(--font-size-md)',
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-group)',
  },
});
