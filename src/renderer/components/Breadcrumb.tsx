// The trail of views above an app-owned page, such as `Repos › app`. Every
// part but the last is a button that returns to that view. The last part is
// the page shown, as plain text (ADR-0064 clause 6). Labels render as React
// text children, and the last one also as `title` text, never as markup, so a
// repo name from disk is safe here.

import * as stylex from '@stylexjs/stylex';
import { controlStyles } from './controlStyles';
import { rowStyles } from './rowLayout';

const styles = stylex.create({
  list: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-item)',
    listStyle: 'none',
    margin: 0,
    minWidth: 0,
    padding: 0,
  },
  item: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-item)',
    minWidth: 0,
  },
  // Only the last part shrinks, so a longer or shorter title never moves the parts before it.
  earlier: {
    flexShrink: 0,
  },
  separator: {
    color: 'var(--color-text-muted)',
    flexShrink: 0,
  },
  part: {
    flexShrink: 0,
    fontSize: 'var(--font-size-sm)',
  },
  current: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
  },
});

export interface BreadcrumbPart {
  label: string;
  /** Called when the user clicks the part. The last part shows as text, so it never calls this. */
  onSelect?: () => void;
}

export function Breadcrumb({ parts }: { parts: readonly BreadcrumbPart[] }) {
  const last = parts.length - 1;
  return (
    <nav aria-label="Breadcrumb">
      <ol {...stylex.props(styles.list)}>
        {parts.map((part, index) => (
          // Parts never reorder while shown, so the index is a stable key.
          <li key={index} {...stylex.props(styles.item, index < last && styles.earlier)}>
            {index > 0 && (
              <span aria-hidden="true" {...stylex.props(styles.separator)}>
                ›
              </span>
            )}
            {index < last ? (
              <button
                type="button"
                onClick={part.onSelect}
                {...stylex.props(controlStyles.quiet, controlStyles.link, controlStyles.focusRing, styles.part)}
              >
                {part.label}
              </button>
            ) : (
              <span aria-current="page" title={part.label} {...stylex.props(rowStyles.truncate, styles.current)}>
                {part.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
