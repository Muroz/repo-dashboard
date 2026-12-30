// A section that opens inline, directly below its trigger, with a height
// transition timed by the motion tokens (ADR-0019 clause 6). Under reduced
// motion tokens.css sets the duration to 0ms, so this file has no
// reduced-motion code (ADR-0019 clause 7).

import * as stylex from '@stylexjs/stylex';
import { useId, useState, type ReactNode } from 'react';

// The only duration and easing here are the two tokens below.
// test/unit/Disclosure.styles.test.ts fails on any other.
const styles = stylex.create({
  trigger: {
    cursor: 'pointer',
    flexShrink: 0,
    backgroundColor: {
      default: null,
      ':hover': 'var(--color-control-bg-hover)',
    },
    outlineColor: {
      default: null,
      ':focus-visible': 'var(--focus-ring-color)',
    },
    outlineOffset: {
      default: null,
      ':focus-visible': 'var(--focus-ring-offset)',
    },
    outlineStyle: {
      default: null,
      ':focus-visible': 'solid',
    },
    outlineWidth: {
      default: null,
      ':focus-visible': 'var(--focus-ring-width)',
    },
  },
  // A one-row grid whose row animates between 0fr and 1fr, so the height
  // follows the content without measuring it in JavaScript.
  region: {
    display: 'grid',
    gridTemplateRows: '0fr',
    minWidth: 0,
    transitionDuration: 'var(--motion-duration-medium)',
    transitionProperty: 'grid-template-rows',
    transitionTimingFunction: 'var(--motion-easing-standard)',
  },
  open: {
    gridTemplateRows: '1fr',
  },
  // `min-height: 0` lets the 0fr row shrink below the content, and the clip
  // hides what doesn't fit while the row is shorter than the content.
  content: {
    minHeight: 0,
    minWidth: 0,
    overflow: 'hidden',
  },
  // Once open, the content may draw outside the region, as a tooltip under
  // the last card of a group does. The clip lifts only after the height
  // transition ends, and comes back at once on close, so the animation
  // never shows content outside the region.
  contentOpen: {
    overflow: 'visible',
    transitionBehavior: 'allow-discrete',
    transitionDelay: 'var(--motion-duration-medium)',
    transitionProperty: 'overflow',
  },
});

export interface DisclosureProps {
  /** The trigger's content. */
  label: ReactNode;
  /** The region's content. It stays mounted while the region is closed. */
  children: ReactNode;
  /** Makes the component controlled. Pair it with `onToggle`. */
  open?: boolean | undefined;
  /** The starting state when uncontrolled. */
  defaultOpen?: boolean | undefined;
  /** Called with the new state on each click of the trigger. */
  onToggle?: ((open: boolean) => void) | undefined;
  /** The trigger's accessible name, when `label` alone says too little. */
  ariaLabel?: string | undefined;
  title?: string | undefined;
  disabled?: boolean | undefined;
  triggerTestId?: string | undefined;
  regionTestId?: string | undefined;
  /** Extra trigger styles from the parent, such as its look in a row. */
  triggerStyle?: stylex.StyleXStyles | undefined;
  /** Extra region styles from the parent, such as `rowStyles.below`. */
  regionStyle?: stylex.StyleXStyles | undefined;
  /**
   * Places the trigger, for example in a row beside other controls. It gets
   * the trigger button and returns what goes where the trigger would be. It
   * may leave the button out, as a header does while it shows a text field.
   */
  renderTrigger?: ((trigger: ReactNode) => ReactNode) | undefined;
}

/**
 * A trigger `<button>` and, directly after it, the region it opens. The region
 * is always mounted, so `aria-controls` always points at an element. While
 * closed it is `inert`, which keeps its content out of the tab order and the
 * accessibility tree during the collapse.
 */
export function Disclosure({
  label,
  children,
  open: controlledOpen,
  defaultOpen = false,
  onToggle,
  ariaLabel,
  title,
  disabled,
  triggerTestId,
  regionTestId,
  triggerStyle,
  regionStyle,
  renderTrigger = (trigger) => trigger,
}: DisclosureProps) {
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = controlledOpen ?? ownOpen;
  const regionId = useId();

  const toggle = () => {
    const next = !open;
    if (controlledOpen === undefined) setOwnOpen(next);
    onToggle?.(next);
  };

  return (
    <>
      {renderTrigger(
        <button
          type="button"
          aria-expanded={open}
          aria-controls={regionId}
          aria-label={ariaLabel}
          title={title}
          disabled={disabled}
          data-testid={triggerTestId}
          onClick={toggle}
          {...stylex.props(styles.trigger, triggerStyle)}
        >
          {label}
        </button>,
      )}
      <div
        id={regionId}
        data-testid={regionTestId}
        data-open={open ? '' : undefined}
        inert={!open}
        {...stylex.props(styles.region, open && styles.open, regionStyle)}
      >
        <div {...stylex.props(styles.content, open && styles.contentOpen)}>{children}</div>
      </div>
    </>
  );
}
