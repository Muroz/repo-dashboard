import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';

// The gap is a layout token (ADR-0070 clause 3).
const styles = stylex.create({
  root: {
    alignItems: 'flex-start',
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    minWidth: 0,
  },
  message: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-md)',
    lineHeight: 'var(--line-height-normal)',
    margin: 0,
  },
});

export interface EmptyStateProps {
  message: string;
  action?: ReactNode;
}

/**
 * One muted line for an empty app-owned list, with an optional action
 * (ADR-0071 clause 8). Plugin views may not import it (ADR-0071 clause 9).
 */
export function EmptyState({ message, action }: EmptyStateProps) {
  return (
    <div data-testid="empty-state" {...stylex.props(styles.root)}>
      <p {...stylex.props(styles.message)}>{message}</p>
      {action}
    </div>
  );
}
