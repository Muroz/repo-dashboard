// The one dropdown for the renderer (ADR-0045), built on Radix Select. Radix
// does all the opening, closing, option movement, typeahead and focus return.
// `value` must match one of `options`; otherwise the trigger shows no text.

import * as RadixSelect from '@radix-ui/react-select';
import * as stylex from '@stylexjs/stylex';
import { controlStyles } from './controlStyles';
import { CheckIcon, ChevronDownIcon } from './icons';
import { rowStyles } from './rowLayout';

const styles = stylex.create({
  trigger: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-item)',
    textAlign: 'start',
    width: '100%',
  },
  // The glyph is taller than the trigger's line of text. At zero height it
  // overflows evenly instead of making the trigger taller than other buttons.
  chevron: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
    height: 0,
  },
  list: {
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    boxShadow: 'var(--shadow-lg)',
    color: 'var(--color-text)',
    fontFamily: 'var(--font-family-sans)',
    fontSize: 'var(--font-size-sm)',
    lineHeight: 'var(--line-height-normal)',
    maxHeight: 'var(--size-select-list-max-height)',
    maxWidth: 'var(--size-select-list-max-width)',
    overflow: 'hidden',
    // Level with the tooltips, which come earlier in the page, so the list covers them.
    zIndex: 10,
  },
  // The padding, and the options' scroll margin, leave room for the focus ring,
  // which the scrolling box would cut off.
  viewport: {
    padding: 'var(--space-item)',
  },
  option: {
    alignItems: 'center',
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':focus': 'var(--color-control-bg-hover)',
    },
    borderRadius: 'var(--radius-sm)',
    cursor: 'pointer',
    display: 'flex',
    gap: 'var(--space-item)',
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-item)',
    scrollMarginBlock: 'var(--space-2)',
    userSelect: 'none',
  },
  // Every option keeps this space, so the labels line up.
  check: {
    display: 'flex',
    flexShrink: 0,
    height: 'var(--size-icon-glyph)',
    width: 'var(--size-icon-glyph)',
  },
});

export interface SelectProps {
  /** Names the dropdown for screen readers. */
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
}

export function Select({ label, value, options, onChange, disabled = false }: SelectProps) {
  return (
    <RadixSelect.Root value={value} onValueChange={onChange} disabled={disabled}>
      <RadixSelect.Trigger
        aria-label={label}
        {...stylex.props(controlStyles.button, controlStyles.focusRing, styles.trigger)}
      >
        {/* Radix drops styles passed to Value and ItemText, so our own spans cut long labels. */}
        <span
          title={options.find((option) => option.value === value)?.label}
          {...stylex.props(rowStyles.fill, rowStyles.truncate)}
        >
          <RadixSelect.Value />
        </span>
        <RadixSelect.Icon {...stylex.props(styles.chevron)}>
          <ChevronDownIcon />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content position="popper" sideOffset={4} {...stylex.props(styles.list)}>
          <RadixSelect.Viewport {...stylex.props(styles.viewport)}>
            {options.map((option) => (
              <RadixSelect.Item
                key={option.value}
                value={option.value}
                {...stylex.props(styles.option, controlStyles.focusRing)}
              >
                <span {...stylex.props(styles.check)}>
                  <RadixSelect.ItemIndicator>
                    <CheckIcon />
                  </RadixSelect.ItemIndicator>
                </span>
                <span title={option.label} {...stylex.props(rowStyles.truncate)}>
                  <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
                </span>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}
