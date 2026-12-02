// A status label that shows its glossary explanation in the shared tooltip.

import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { glossary, type Term } from '../glossary';
import { controlStyles } from './controlStyles';
import { rowStyles } from './rowLayout';
import { termLookStyle } from './termLook';
import { Tooltip } from './Tooltip';

const styles = stylex.create({
  label: {
    borderRadius: 'var(--radius-sm)',
    cursor: 'help',
    // A dotted underline on hover shows that the label has a tooltip explaining it.
    textDecorationColor: {
      default: null,
      ':hover': 'var(--color-link-hover)',
    },
    textDecorationLine: {
      default: 'none',
      ':hover': 'underline',
    },
    textDecorationStyle: 'dotted',
  },
});

export interface TermLabelProps {
  term: Term;
  children: ReactNode;
  testId?: string;
  /**
   * Cuts the label to one line with an ellipsis and puts this full text in
   * its `title` (ADR-0019 clause 2). Use it for text from the repo, such as a
   * branch name or remote URL.
   */
  truncateTitle?: string;
}

export function TermLabel({ term, children, testId, truncateTitle }: TermLabelProps) {
  const { explanation, look } = glossary[term];
  const truncate = truncateTitle !== undefined;
  return (
    <Tooltip text={explanation} shrink={truncate}>
      {(trigger) => (
        <span
          data-testid={testId}
          data-term={term}
          title={truncateTitle}
          tabIndex={0}
          {...trigger}
          {...stylex.props(styles.label, controlStyles.focusRing, termLookStyle(look), truncate && rowStyles.truncate)}
        >
          {children}
        </span>
      )}
    </Tooltip>
  );
}
