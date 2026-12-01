// A status label that shows its glossary explanation on hover and keyboard
// focus. Plain React and CSS, so it adds no dependency.

import * as stylex from '@stylexjs/stylex';
import { useId, useState, type ReactNode } from 'react';
import { glossary, type Term } from '../glossary';
import { controlStyles } from './controlStyles';
import { rowStyles } from './rowLayout';
import { termLookStyle } from './termLook';

const styles = stylex.create({
  wrapper: {
    position: 'relative',
  },
  // A flex item that can shrink, so the label inside it can cut its text.
  // It must not clip, or it would hide the tooltip below it.
  wrapperShrink: {
    display: 'inline-flex',
    minWidth: 0,
  },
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
  tooltip: {
    backgroundColor: 'var(--color-text)',
    borderRadius: 'var(--radius-md)',
    boxShadow: 'var(--shadow-md)',
    color: 'var(--color-surface)',
    fontFamily: 'var(--font-family-sans)',
    fontSize: 'var(--font-size-sm)',
    fontWeight: 'var(--font-weight-regular)',
    insetInlineStart: 0,
    lineHeight: 'var(--line-height-normal)',
    maxWidth: 280,
    paddingBlock: 'var(--space-2)',
    paddingInline: 'var(--space-4)',
    pointerEvents: 'none',
    position: 'absolute',
    top: 'calc(100% + var(--space-2))',
    whiteSpace: 'normal',
    width: 'max-content',
    zIndex: 10,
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
  // Hover and focus open the tooltip independently, so ending one does not
  // close a tooltip the other still holds open.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  // Escape hides the tooltip until the next hover or focus.
  const [dismissed, setDismissed] = useState(false);
  const open = (hovered || focused) && !dismissed;
  const tooltipId = useId();
  const { explanation, look } = glossary[term];

  // The tooltip sits beside the label, not inside it, so the label's text
  // stays its own while the tooltip is open.
  const truncate = truncateTitle !== undefined;
  return (
    <span {...stylex.props(styles.wrapper, truncate && styles.wrapperShrink)}>
      <span
        data-testid={testId}
        data-term={term}
        title={truncateTitle}
        tabIndex={0}
        // Points at the tooltip only while it exists, so the label never refers
        // to a missing element.
        aria-describedby={open ? tooltipId : undefined}
        onMouseEnter={() => {
          setHovered(true);
          setDismissed(false);
        }}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => {
          setFocused(true);
          setDismissed(false);
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setDismissed(true);
        }}
        {...stylex.props(styles.label, controlStyles.focusRing, termLookStyle(look), truncate && rowStyles.truncate)}
      >
        {children}
      </span>
      {open && (
        <span id={tooltipId} role="tooltip" {...stylex.props(styles.tooltip)}>
          {explanation}
        </span>
      )}
    </span>
  );
}
