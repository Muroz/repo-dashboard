import type { ReactNode } from 'react';
import './EmptyState.css';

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
    <div className="empty-state">
      <p className="empty-state-message">{message}</p>
      {action}
    </div>
  );
}
