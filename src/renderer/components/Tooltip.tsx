// The app's one tooltip, shared by status labels and icon buttons (ADR-0034
// clause 6). It opens on hover and on keyboard focus, and Escape hides it.
// Plain React and CSS, so it adds no dependency.

import * as stylex from '@stylexjs/stylex';
import { useId, useState, type FocusEventHandler, type KeyboardEventHandler, type MouseEventHandler, type ReactNode } from 'react';

const styles = stylex.create({
  wrapper: {
    position: 'relative',
  },
  // A flex item that can shrink, so the trigger inside it can cut its text.
  // It must not clip, or it would hide the tooltip below it.
  wrapperShrink: {
    display: 'inline-flex',
    minWidth: 0,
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
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-item)',
    pointerEvents: 'none',
    position: 'absolute',
    top: 'calc(100% + var(--space-2))',
    whiteSpace: 'normal',
    width: 'max-content',
    zIndex: 10,
  },
});

/** The props the trigger element spreads so the tooltip can follow it. */
export interface TooltipTriggerProps {
  /** Points at the tooltip only while it exists, so it never names a missing element. */
  'aria-describedby': string | undefined;
  onMouseEnter: MouseEventHandler;
  onMouseLeave: MouseEventHandler;
  onFocus: FocusEventHandler;
  onBlur: FocusEventHandler;
  onKeyDown: KeyboardEventHandler;
}

export interface TooltipProps {
  text: ReactNode;
  /** Lets the trigger shrink in a flex row so it can cut its text. */
  shrink?: boolean;
  /** Keeps the tooltip closed while the trigger is disabled. */
  disabled?: boolean;
  children: (trigger: TooltipTriggerProps) => ReactNode;
}

export function Tooltip({ text, shrink = false, disabled = false, children }: TooltipProps) {
  // Hover and focus open the tooltip independently, so ending one does not
  // close a tooltip the other still holds open.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  // A trigger that becomes disabled may never fire mouseleave or blur, so drop
  // both during render. That closes the tooltip at once, and it doesn't reopen
  // when the trigger is enabled again.
  if (disabled && (hovered || focused)) {
    setHovered(false);
    setFocused(false);
  }
  // Escape hides the tooltip until the next hover or focus.
  const [dismissed, setDismissed] = useState(false);
  const open = (hovered || focused) && !dismissed;
  const tooltipId = useId();

  // The tooltip sits beside the trigger, not inside it, so the trigger's text
  // stays its own while the tooltip is open.
  return (
    <span {...stylex.props(styles.wrapper, shrink && styles.wrapperShrink)}>
      {children({
        'aria-describedby': open ? tooltipId : undefined,
        onMouseEnter: () => {
          setHovered(true);
          setDismissed(false);
        },
        onMouseLeave: () => setHovered(false),
        onFocus: () => {
          setFocused(true);
          setDismissed(false);
        },
        onBlur: () => setFocused(false),
        onKeyDown: (event) => {
          if (event.key === 'Escape') setDismissed(true);
        },
      })}
      {open && (
        <span id={tooltipId} role="tooltip" {...stylex.props(styles.tooltip)}>
          {text}
        </span>
      )}
    </span>
  );
}
