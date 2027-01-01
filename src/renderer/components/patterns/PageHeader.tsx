import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';

// Gaps and the heading size come from the layout tokens and the heading ramp
// (ADR-0070 clause 3).
const styles = stylex.create({
  header: {
    alignItems: 'flex-start',
    display: 'flex',
    gap: 'var(--space-group)',
    margin: 0,
    minWidth: 0,
  },
  text: {
    display: 'flex',
    flexBasis: 0,
    flexDirection: 'column',
    flexGrow: 1,
    flexShrink: 1,
    gap: 'var(--space-item)',
    minWidth: 0,
  },
  // One line, cut with an ellipsis, since a plugin may give a long title
  // (ADR-0069 clause 4).
  title: {
    color: 'var(--color-text)',
    fontSize: 'var(--font-size-page-title)',
    fontWeight: 'var(--font-weight-page-title)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // One line only, so a long context never grows the header (ADR-0019 clause 2).
  context: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-md)',
    lineHeight: 'var(--line-height-normal)',
    margin: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  actions: {
    alignItems: 'center',
    display: 'flex',
    flexBasis: 'auto',
    flexGrow: 0,
    flexShrink: 0,
    gap: 'var(--space-item)',
  },
});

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
    <header data-testid="page-header" {...stylex.props(styles.header)}>
      <div {...stylex.props(styles.text)}>
        <h1 data-testid="page-header-title" {...stylex.props(styles.title)}>
          {title}
        </h1>
        {context === undefined ? null : (
          <p data-testid="page-header-context" {...stylex.props(styles.context)}>
            {context}
          </p>
        )}
      </div>
      {actions === undefined ? null : (
        <div data-testid="page-header-actions" {...stylex.props(styles.actions)}>
          {actions}
        </div>
      )}
    </header>
  );
}
