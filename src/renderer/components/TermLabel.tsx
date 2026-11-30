// A status label that shows its glossary explanation on hover and keyboard
// focus. Plain React and CSS, so it adds no dependency.

import * as stylex from '@stylexjs/stylex';
import { useId, useState, type ReactNode } from 'react';
import { glossary, type Term } from '../glossary';
import { termLookStyle } from './termLook';

const styles = stylex.create({
  wrapper: {
    position: 'relative',
  },
  label: {
    cursor: 'help',
  },
  tooltip: {
    backgroundColor: '#222',
    borderRadius: 4,
    color: 'white',
    fontFamily: 'system-ui, sans-serif',
    fontSize: 12,
    fontWeight: 400,
    insetInlineStart: 0,
    maxWidth: 280,
    paddingBlock: 4,
    paddingInline: 8,
    pointerEvents: 'none',
    position: 'absolute',
    top: 'calc(100% + 4px)',
    whiteSpace: 'normal',
    width: 'max-content',
    zIndex: 10,
  },
});

export interface TermLabelProps {
  term: Term;
  children: ReactNode;
  testId?: string;
}

export function TermLabel({ term, children, testId }: TermLabelProps) {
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
  return (
    <span {...stylex.props(styles.wrapper)}>
      <span
        data-testid={testId}
        data-term={term}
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
        {...stylex.props(styles.label, termLookStyle(look))}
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
