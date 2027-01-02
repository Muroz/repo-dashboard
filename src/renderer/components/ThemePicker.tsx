// The Theme setting as three radio cards, Light, Dark and System (ADR-0035
// clause 4). Each card shows a swatch of its theme drawn from the fixed
// `--theme-preview-*` tokens, which hold the same value whatever theme the
// page is in, so the Light card stays light in dark mode.
//
// The checked card is the stored `theme` setting. The picker never asks the
// system which theme is showing (ADR-0025, ADR-0035 clause 5).

import * as stylex from '@stylexjs/stylex';
import type { Theme } from '../../shared/types';
import { controlStyles } from './controlStyles';

const styles = stylex.create({
  group: {
    borderWidth: 0,
    display: 'flex',
    gap: 'var(--space-group)',
    margin: 0,
    padding: 0,
  },
  card: {
    backgroundColor: {
      default: 'var(--color-surface-raised)',
      ':hover': 'var(--color-surface-raised-hover)',
    },
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    // Two pixels so the checked ring below needs no shadow and moves nothing.
    borderWidth: 2,
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
    padding: 'var(--space-item)',
    width: 'var(--size-theme-card)',
  },
  checked: {
    borderColor: 'var(--color-accent)',
  },
  caption: {
    alignItems: 'center',
    color: 'var(--color-text)',
    display: 'flex',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-item)',
  },
  swatch: {
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    flexGrow: 1,
    gap: 'var(--space-item)',
    padding: 'var(--space-item)',
  },
  // The System card's two halves meet in the middle with square inner corners.
  split: {
    borderRadius: 'var(--radius-sm)',
    display: 'flex',
    overflow: 'hidden',
  },
  half: {
    borderRadius: 0,
  },
  line: {
    borderRadius: 'var(--radius-sm)',
    height: 'var(--space-3)',
    width: '100%',
  },
  shortLine: {
    width: '50%',
  },
  lightSwatch: {
    backgroundColor: 'var(--theme-preview-light-surface)',
    borderColor: 'var(--theme-preview-light-border)',
  },
  lightText: {
    backgroundColor: 'var(--theme-preview-light-text)',
  },
  lightAccent: {
    backgroundColor: 'var(--theme-preview-light-accent)',
  },
  darkSwatch: {
    backgroundColor: 'var(--theme-preview-dark-surface)',
    borderColor: 'var(--theme-preview-dark-border)',
  },
  darkText: {
    backgroundColor: 'var(--theme-preview-dark-text)',
  },
  darkAccent: {
    backgroundColor: 'var(--theme-preview-dark-accent)',
  },
});

const SWATCH = {
  light: { swatch: styles.lightSwatch, text: styles.lightText, accent: styles.lightAccent },
  dark: { swatch: styles.darkSwatch, text: styles.darkText, accent: styles.darkAccent },
} as const;

type Appearance = keyof typeof SWATCH;

/** A page surface with a line of text and an accent bar, in one theme's colours. */
function Swatch({ appearance, half = false }: { appearance: Appearance; half?: boolean }) {
  const colors = SWATCH[appearance];
  return (
    <span data-swatch={appearance} {...stylex.props(styles.swatch, colors.swatch, half && styles.half)}>
      <span {...stylex.props(styles.line, colors.text)} />
      <span {...stylex.props(styles.line, styles.shortLine, colors.accent)} />
    </span>
  );
}

const OPTIONS: readonly { value: Theme; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

export interface ThemePickerProps {
  /** The stored setting, shown as the checked card. */
  value: Theme;
  onChange(theme: Theme): void;
}

export function ThemePicker({ value, onChange }: ThemePickerProps) {
  return (
    <div role="radiogroup" aria-label="Theme" {...stylex.props(styles.group)}>
      {OPTIONS.map((option) => {
        const checked = option.value === value;
        return (
          <label key={option.value} {...stylex.props(styles.card, checked && styles.checked)}>
            <span aria-hidden="true" {...stylex.props(option.value === 'system' && styles.split)}>
              {option.value === 'system' ? (
                <>
                  <Swatch appearance="light" half />
                  <Swatch appearance="dark" half />
                </>
              ) : (
                <Swatch appearance={option.value} />
              )}
            </span>
            <span {...stylex.props(styles.caption)}>
              <input
                type="radio"
                name="theme"
                value={option.value}
                checked={checked}
                onChange={() => onChange(option.value)}
                {...stylex.props(controlStyles.checkbox, controlStyles.focusRing)}
              />
              {option.label}
            </span>
          </label>
        );
      })}
    </div>
  );
}
