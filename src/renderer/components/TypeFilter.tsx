import * as stylex from '@stylexjs/stylex';
import { ALL_PROJECT_TYPES, PROJECT_TYPE_LABELS, type ProjectType } from '../../shared/types';
import { typeColorStyle } from '../theme/projectTypeColors';
import { controlStyles } from './controlStyles';

const styles = stylex.create({
  group: {
    alignItems: 'center',
    display: 'inline-flex',
    gap: 'var(--space-2)',
  },
  toggle: {
    borderColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-control-border-hover)',
    },
    borderRadius: 'var(--radius-sm)',
    borderStyle: 'solid',
    borderWidth: 2,
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 'var(--font-size-sm)',
    fontWeight: 'var(--font-weight-medium)',
    lineHeight: 'var(--line-height-tight)',
    paddingBlock: 'var(--space-1)',
    paddingInline: 'var(--space-3)',
  },
  // `currentColor` is the type's text colour, so the ring matches the type.
  pressed: {
    borderColor: 'currentColor',
    fontWeight: 'var(--font-weight-semibold)',
  },
});

export interface TypeFilterProps {
  /** `[]` means the filter is off. */
  selected: readonly ProjectType[];
  onChange(selected: ProjectType[]): void;
}

/** One toggle per project type. A repo shows when it has any pressed type. */
export function TypeFilter({ selected, onChange }: TypeFilterProps) {
  const toggle = (type: ProjectType) => {
    const next = selected.includes(type) ? selected.filter((t) => t !== type) : [...selected, type];
    // Keep a fixed order, so the saved list does not depend on click order.
    onChange(ALL_PROJECT_TYPES.filter((t) => next.includes(t)));
  };

  return (
    <div role="group" aria-label="Project type" {...stylex.props(styles.group)}>
      {ALL_PROJECT_TYPES.map((type) => {
        const pressed = selected.includes(type);
        return (
          <button
            key={type}
            type="button"
            aria-pressed={pressed}
            data-testid={`type-toggle-${type}`}
            onClick={() => toggle(type)}
            {...stylex.props(styles.toggle, controlStyles.focusRing, typeColorStyle(type), pressed && styles.pressed)}
          >
            {PROJECT_TYPE_LABELS[type]}
          </button>
        );
      })}
    </div>
  );
}
