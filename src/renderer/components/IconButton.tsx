// The one component every icon-only control renders through (ADR-0034 clauses
// 5 to 7). `label` names the action for screen readers and in the shared
// tooltip. The props take no `title`, `aria-label` or `children`, so a caller
// can't give the button a second name or a native tooltip.

import * as stylex from '@stylexjs/stylex';
import { useId, type ButtonHTMLAttributes, type ComponentType, type Ref } from 'react';
import { controlStyles } from './controlStyles';
import { Tooltip } from './Tooltip';

const styles = stylex.create({
  button: {
    alignItems: 'center',
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderColor: 'var(--color-transparent)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    // The icon draws in currentColor, so this sets the icon's colour.
    color: 'var(--color-text-muted)',
    cursor: {
      default: 'pointer',
      ':disabled': 'default',
    },
    display: 'inline-flex',
    justifyContent: 'center',
    opacity: {
      default: null,
      ':disabled': 0.6,
    },
    padding: 0,
    transitionDuration: 'var(--motion-duration-fast)',
    transitionProperty: 'background-color',
    transitionTimingFunction: 'var(--motion-easing-standard)',
  },
  md: {
    height: 'var(--size-icon-button-md)',
    width: 'var(--size-icon-button-md)',
  },
  sm: {
    height: 'var(--size-icon-button-sm)',
    width: 'var(--size-icon-button-sm)',
  },
  // Matches the header's current view tab.
  current: {
    backgroundColor: {
      default: 'var(--color-accent-subtle)',
      ':hover': 'var(--color-accent-subtle)',
    },
    color: 'var(--color-text)',
  },
  // Read by screen readers but not drawn.
  visuallyHidden: {
    borderWidth: 0,
    clipPath: 'inset(50%)',
    height: 1,
    overflow: 'hidden',
    padding: 0,
    position: 'absolute',
    whiteSpace: 'nowrap',
    width: 1,
  },
});

/**
 * Button attributes a wrapper such as a Radix `asChild` trigger may add, for
 * example `aria-expanded` and `onPointerDown`. The ones that would give the
 * button a second name, a native tooltip or other content are left out.
 */
type ExtraButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'title' | 'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'children' | 'className' | 'style' | 'type' | 'onClick' | 'disabled'
>;

// The rest of the left-out props are set after the spread, so they always win.
const DROPPED_PROPS = ['title', 'children', 'aria-labelledby', 'className', 'style'] as const;

export interface IconButtonProps extends ExtraButtonProps {
  /** Names the action. It is the button's accessible name and its tooltip text. */
  label: string;
  icon: ComponentType;
  /** `md` is 32px, for a repo card. `sm` is 28px, for a worktree row. */
  size: 'md' | 'sm';
  /** Optional only for a Radix trigger, which opens its menu from `onPointerDown` and `onKeyDown`. */
  onClick?: () => void;
  disabled?: boolean;
  /**
   * Hidden text a screen reader reads after the name, such as the folder the
   * action applies to. Use it when several buttons on screen share a label.
   */
  description?: string;
  /** Marks the button as the link to the view on screen, as a nav tab does. */
  current?: boolean;
  /** Lets a dialog move focus back to the button when it closes. */
  ref?: Ref<HTMLButtonElement>;
}

export function IconButton({
  label,
  icon: Icon,
  size,
  onClick,
  disabled = false,
  description,
  current = false,
  ref,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  onKeyDown,
  ...extra
}: IconButtonProps) {
  const descriptionId = useId();
  // The types leave these out, but a spread from untyped code could still carry them.
  const passed: Record<string, unknown> = { ...extra };
  for (const key of DROPPED_PROPS) delete passed[key];
  return (
    <Tooltip text={label} disabled={disabled}>
      {(trigger) => (
        <>
          <button
            {...passed}
            ref={ref}
            type="button"
            aria-label={label}
            aria-current={current ? 'page' : undefined}
            disabled={disabled}
            onClick={onClick}
            // The tooltip and a wrapper may both listen for these, so each handler runs both.
            onMouseEnter={(event) => {
              trigger.onMouseEnter(event);
              onMouseEnter?.(event);
            }}
            onMouseLeave={(event) => {
              trigger.onMouseLeave(event);
              onMouseLeave?.(event);
            }}
            onFocus={(event) => {
              trigger.onFocus(event);
              onFocus?.(event);
            }}
            onBlur={(event) => {
              trigger.onBlur(event);
              onBlur?.(event);
            }}
            onKeyDown={(event) => {
              trigger.onKeyDown(event);
              onKeyDown?.(event);
            }}
            // Never the tooltip: it repeats the accessible name, so linking it
            // would make a screen reader say the label twice.
            aria-describedby={description === undefined ? undefined : descriptionId}
            {...stylex.props(styles.button, styles[size], controlStyles.focusRing, current && styles.current)}
          >
            <Icon />
          </button>
          {description !== undefined && (
            <span id={descriptionId} {...stylex.props(styles.visuallyHidden)}>
              {description}
            </span>
          )}
        </>
      )}
    </Tooltip>
  );
}
