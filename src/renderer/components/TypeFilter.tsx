import * as stylex from '@stylexjs/stylex';
import { PROJECT_TYPES, type ProjectType } from '../../shared/types';
import { PROJECT_TYPE_LABELS, typeColorStyle } from '../theme/projectTypeColors';

const styles = stylex.create({
  group: {
    alignItems: 'center',
    display: 'inline-flex',
    gap: 4,
  },
  toggle: {
    borderColor: 'transparent',
    borderRadius: 4,
    borderStyle: 'solid',
    borderWidth: 2,
    cursor: 'pointer',
    font: 'inherit',
    fontSize: 12,
    paddingBlock: 1,
    paddingInline: 6,
  },
  // `currentColor` is the type's text colour, so the ring matches the type.
  pressed: {
    borderColor: 'currentColor',
    fontWeight: 600,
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
    onChange(PROJECT_TYPES.filter((t) => next.includes(t)));
  };

  return (
    <div role="group" aria-label="Project type" {...stylex.props(styles.group)}>
      {PROJECT_TYPES.map((type) => {
        const pressed = selected.includes(type);
        return (
          <button
            key={type}
            type="button"
            aria-pressed={pressed}
            data-testid={`type-toggle-${type}`}
            onClick={() => toggle(type)}
            {...stylex.props(styles.toggle, typeColorStyle(type), pressed && styles.pressed)}
          >
            {PROJECT_TYPE_LABELS[type]}
          </button>
        );
      })}
    </div>
  );
}
