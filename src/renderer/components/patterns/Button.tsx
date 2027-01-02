// The shared action text button (ADR-0076). Toggles, icon-only controls and
// the two ADR-0076 clause 9 controls keep their own buttons.
//
// `Button` forwards its ref and spreads every other prop onto the native
// `<button>`, so a Radix trigger can render it through `asChild` and merge its
// own attributes and handlers. It adds no `tabIndex` and no key handler, so
// focus and keys behave as on any native button.

import * as stylex from '@stylexjs/stylex';
import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { controlStyles } from '../controlStyles';

const styles = stylex.create({
  base: {
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    cursor: {
      default: 'pointer',
      ':disabled': 'default',
    },
    fontFamily: 'inherit',
    opacity: {
      default: null,
      ':disabled': 0.6,
    },
    transitionDuration: 'var(--motion-duration-fast)',
    transitionProperty: 'background-color, border-color',
    transitionTimingFunction: 'var(--motion-easing-standard)',
  },
  // Disabled, it turns grey through its own colour tokens rather than `base`'s
  // opacity, which would fade its text below 4.5:1.
  primary: {
    // StyleX ranks `:hover` above `:disabled`, so each disabled colour also
    // sets `:disabled:hover`, or hovering a disabled button would fill it with the accent again.
    backgroundColor: {
      default: 'var(--color-accent)',
      ':hover': 'var(--color-accent-hover)',
      ':disabled': {
        default: 'var(--color-button-primary-disabled-bg)',
        ':hover': 'var(--color-button-primary-disabled-bg)',
      },
    },
    borderColor: {
      default: 'var(--color-accent)',
      ':hover': 'var(--color-accent-hover)',
      ':disabled': {
        default: 'var(--color-button-primary-disabled-bg)',
        ':hover': 'var(--color-button-primary-disabled-bg)',
      },
    },
    color: {
      default: 'var(--color-on-accent)',
      ':disabled': 'var(--color-button-primary-disabled-fg)',
    },
    cursor: {
      default: 'pointer',
      ':disabled': 'not-allowed',
    },
    opacity: null,
  },
  // Secondary and quiet fade through `base`'s opacity when disabled, and keep
  // their resting colours on hover, as the primary does.
  secondary: {
    backgroundColor: {
      default: 'var(--color-control-bg)',
      ':hover': 'var(--color-control-bg-hover)',
      ':disabled': {
        default: 'var(--color-control-bg)',
        ':hover': 'var(--color-control-bg)',
      },
    },
    borderColor: {
      default: 'var(--color-control-border)',
      ':hover': 'var(--color-control-border-hover)',
      ':disabled': {
        default: 'var(--color-control-border)',
        ':hover': 'var(--color-control-border)',
      },
    },
    color: 'var(--color-control-text)',
  },
  // Reads as text in its row until hovered.
  quiet: {
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
      ':disabled': {
        default: 'var(--color-transparent)',
        ':hover': 'var(--color-transparent)',
      },
    },
    borderColor: 'var(--color-transparent)',
    borderRadius: 'var(--radius-sm)',
    color: 'inherit',
  },
  // The padding tokens are component-size tokens, which ADR-0070 clause 3
  // allows in a pattern file.
  sizeDefault: {
    fontSize: 'var(--font-size-sm)',
    fontWeight: 'var(--font-weight-medium)',
    lineHeight: 'var(--line-height-tight)',
    padding: 'var(--size-button-padding-default)',
  },
  sizeSmall: {
    fontSize: 'var(--font-size-sm)',
    fontWeight: 'var(--font-weight-medium)',
    lineHeight: 'var(--line-height-tight)',
    padding: 'var(--size-button-padding-small)',
  },
});

export type ButtonProps = ComponentPropsWithoutRef<'button'> & {
  variant: 'primary' | 'secondary' | 'quiet';
  size?: 'default' | 'small';
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, size = 'default', type = 'button', className, style, ...rest },
  ref,
) {
  const styled = stylex.props(
    styles.base,
    controlStyles.focusRing,
    styles[variant],
    size === 'small' ? styles.sizeSmall : styles.sizeDefault,
  );
  // A Radix `asChild` trigger may pass its own class or style, so both are
  // merged with the StyleX ones rather than dropped.
  const classes = [styled.className, className].filter(Boolean).join(' ');
  return (
    <button
      ref={ref}
      type={type}
      {...rest}
      className={classes === '' ? undefined : classes}
      style={styled.style === undefined && style === undefined ? undefined : { ...styled.style, ...style }}
    />
  );
});
