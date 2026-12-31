import type { ReactNode } from 'react';
import './PageHeader.css';

export interface PageHeaderProps {
  title: string;
  /** One line under the title. A long line is cut with an ellipsis. */
  context?: string;
  actions?: ReactNode;
}

/**
 * The title block at the top of a view (ADR-0071 clause 2). The title and
 * context may come from a plugin, so they render only as text children
 * (ADR-0049 clause 3).
 */
export function PageHeader({ title, context, actions }: PageHeaderProps) {
  return (
    <header className="page-header">
      <div className="page-header-text">
        <h1 className="page-header-title">{title}</h1>
        {context === undefined ? null : <p className="page-header-context">{context}</p>}
      </div>
      {actions === undefined ? null : <div className="page-header-actions">{actions}</div>}
    </header>
  );
}
