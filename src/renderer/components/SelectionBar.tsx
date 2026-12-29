// The bar that select mode shows below the list. It is sticky, so it stays at
// the bottom of the visible area while the list scrolls. It sits after the
// last card, so showing it moves no card.

import * as stylex from '@stylexjs/stylex';
import { controlStyles } from './controlStyles';

const styles = stylex.create({
  bar: {
    alignItems: 'center',
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-lg)',
    borderStyle: 'solid',
    borderWidth: 1,
    bottom: 'var(--space-5)',
    boxShadow: 'var(--shadow-lg)',
    color: 'var(--color-text)',
    display: 'flex',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-5)',
    marginTop: 'var(--space-5)',
    paddingBlock: 'var(--space-3)',
    paddingInline: 'var(--space-5)',
    position: 'sticky',
  },
  count: {
    flexGrow: 1,
    margin: 0,
  },
});

const button = [controlStyles.button, controlStyles.focusRing] as const;

export interface SelectionBarProps {
  /** How many repos are checked, including any that the search or a filter hides. */
  count: number;
  onMove(): void;
  onCancel(): void;
}

export function SelectionBar({ count, onMove, onCancel }: SelectionBarProps) {
  return (
    <div role="region" aria-label="Selection" data-testid="selection-bar" {...stylex.props(styles.bar)}>
      <p aria-live="polite" {...stylex.props(styles.count)}>{`${count} selected`}</p>
      <button type="button" disabled={count === 0} onClick={onMove} {...stylex.props(...button, controlStyles.primary)}>
        Move to group
      </button>
      <button type="button" onClick={onCancel} {...stylex.props(...button)}>
        Cancel
      </button>
    </div>
  );
}
