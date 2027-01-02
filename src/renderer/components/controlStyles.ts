// The looks every interactive control in the list shares: buttons, fields,
// checkboxes and links. Each one has a hover colour from a `--color-*-hover`
// token and a `:focus-visible` ring from the `--focus-ring-*` tokens
// (ADR-0017 clause 7). Give every new control one of these, plus `focusRing`.

import * as stylex from '@stylexjs/stylex';

export const controlStyles = stylex.create({
  /** The keyboard focus ring. Mouse clicks do not show it. */
  focusRing: {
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
  /** A bordered button on the control surface. */
  button: {
    backgroundColor: {
      default: 'var(--color-control-bg)',
      ':hover': 'var(--color-control-bg-hover)',
    },
    borderColor: {
      default: 'var(--color-control-border)',
      ':hover': 'var(--color-control-border-hover)',
    },
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-control-text)',
    cursor: {
      default: 'pointer',
      ':disabled': 'default',
    },
    fontFamily: 'inherit',
    fontSize: 'var(--font-size-sm)',
    fontWeight: 'var(--font-weight-medium)',
    lineHeight: 'var(--line-height-tight)',
    opacity: {
      default: null,
      ':disabled': 0.6,
    },
    // The shared Button's default padding token holds exactly this button's
    // padding, so the controls that still use this style keep their size.
    padding: 'var(--size-button-padding-default)',
    transitionDuration: 'var(--motion-duration-fast)',
    transitionProperty: 'background-color, border-color',
    transitionTimingFunction: 'var(--motion-easing-standard)',
  },
  /**
   * The one main action in a group, filled with the accent. Disabled, it
   * turns grey through its own colour tokens rather than `button`'s opacity,
   * which would fade its text below 4.5:1.
   */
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
  /** A button that reads as text in a row until hovered. */
  quiet: {
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderColor: 'var(--color-transparent)',
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'inherit',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 'inherit',
    padding: 0,
  },
  /** A text input or select. */
  field: {
    backgroundColor: 'var(--color-control-bg)',
    borderColor: {
      default: 'var(--color-control-border)',
      ':hover': 'var(--color-control-border-hover)',
    },
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-control-text)',
    fontFamily: 'inherit',
    fontSize: 'var(--font-size-md)',
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-item)',
  },
  checkbox: {
    accentColor: {
      default: 'var(--color-accent)',
      ':hover': 'var(--color-accent-hover)',
    },
    cursor: 'pointer',
    margin: 0,
  },
  link: {
    borderRadius: 'var(--radius-sm)',
    color: {
      default: 'var(--color-link)',
      ':hover': 'var(--color-link-hover)',
    },
    cursor: 'pointer',
    textDecorationLine: 'underline',
  },
});
