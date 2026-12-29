// The message after a repo move, bulk move, new group or deletion, with Undo
// (ADR-0065 clauses 5 to 8). `App` mounts it once, inside `GroupsProvider`.
// It is fixed to the bottom of the window, over the list, so it moves no card
// when it shows or goes (ADR-0019 clause 5).

import * as stylex from '@stylexjs/stylex';
import { controlStyles } from './controlStyles';
import { useUndoMessage } from './GroupsProvider';

const styles = stylex.create({
  message: {
    alignItems: 'center',
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-lg)',
    borderStyle: 'solid',
    borderWidth: 1,
    bottom: 'var(--space-7)',
    boxShadow: 'var(--shadow-lg)',
    color: 'var(--color-text)',
    display: 'flex',
    fontFamily: 'var(--font-family-sans)',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-5)',
    left: '50%',
    lineHeight: 'var(--line-height-normal)',
    maxWidth: 'var(--size-undo-message-max-width)',
    paddingBlock: 'var(--space-4)',
    paddingInline: 'var(--space-6)',
    position: 'fixed',
    transform: 'translateX(-50%)',
    zIndex: 'var(--z-index-undo-message)',
  },
  text: {
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  button: {
    flexShrink: 0,
  },
});

/** Shows the newest group change and its Undo button. Group and repo names are React text only (ADR-0065 clause 10). */
export function UndoMessage() {
  const { undo, undoLast } = useUndoMessage();
  if (undo === null) return null;
  return (
    <div role="status" aria-live="polite" data-testid="undo-message" {...stylex.props(styles.message)}>
      <span {...stylex.props(styles.text)}>{undo.text}</span>
      {undo.status !== 'stale' && (
        <button
          type="button"
          disabled={undo.status === 'pending'}
          onClick={undoLast}
          {...stylex.props(controlStyles.button, controlStyles.focusRing, styles.button)}
        >
          Undo
        </button>
      )}
    </div>
  );
}
