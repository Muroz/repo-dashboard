// The one component every icon-only control renders through (ADR-0034 clauses
// 5 to 7). `label` names the action for screen readers and in the shared
// tooltip. The props take no `title`, `aria-label` or `children`, so a caller
// can't give the button a second name or a native tooltip.

import * as stylex from '@stylexjs/stylex';
import type { ComponentType } from 'react';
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
});

export interface IconButtonProps {
  /** Names the action. It is the button's accessible name and its tooltip text. */
  label: string;
  icon: ComponentType;
  /** `md` is 32px, for a repo card. `sm` is 28px, for a worktree row. */
  size: 'md' | 'sm';
  onClick: () => void;
  disabled?: boolean;
}

export function IconButton({ label, icon: Icon, size, onClick, disabled = false }: IconButtonProps) {
  return (
    <Tooltip text={label} disabled={disabled}>
      {(trigger) => (
        <button
          type="button"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          {...trigger}
          // The tooltip repeats the accessible name, so linking it as the
          // description would make a screen reader say the label twice.
          aria-describedby={undefined}
          {...stylex.props(styles.button, styles[size], controlStyles.focusRing)}
        >
          <Icon />
        </button>
      )}
    </Tooltip>
  );
}
