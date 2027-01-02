import * as stylex from '@stylexjs/stylex';
import { PROJECT_TYPE_LABELS, type ProjectType, type RepoEntry } from '../../shared/types';
import { inTypeOrder, selectAvailableTypes, selectSizingTypes } from '../selectors/repoList';
import { typeColorStyle } from '../theme/projectTypeColors';
import { controlStyles } from './controlStyles';

const styles = stylex.create({
  // One cell that holds both layers, so the row is as tall as the taller one.
  row: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    marginBottom: 'var(--space-group)',
  },
  layer: {
    alignContent: 'flex-start',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--space-item)',
    gridColumnStart: '1',
    gridRowStart: '1',
  },
  sizing: {
    visibility: 'hidden',
  },
  // Everything that sets a toggle's size, shared with the sizing labels.
  box: {
    borderStyle: 'solid',
    borderWidth: 2,
    boxSizing: 'border-box',
    fontFamily: 'inherit',
    fontSize: 'var(--font-size-sm)',
    fontWeight: 'var(--font-weight-medium)',
    lineHeight: 'var(--line-height-tight)',
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-item)',
  },
  toggle: {
    borderColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-control-border-hover)',
    },
    borderRadius: 'var(--radius-sm)',
    cursor: 'pointer',
  },
  // A pressed toggle's text is wider. The sizing labels use this weight too, so
  // pressed toggles never need more lines than the row reserves.
  pressedBox: {
    fontWeight: 'var(--font-weight-semibold)',
  },
  // `currentColor` is the type's text colour, so the ring matches the type.
  pressed: {
    borderColor: 'currentColor',
  },
});

export interface TypeFilterProps {
  /** The entries as of the last finished scan; see `ScanState.lastFinishedScanRepos`. */
  lastFinishedScanRepos: readonly RepoEntry[];
  /** `[]` means the filter is off. */
  selected: readonly ProjectType[];
  onChange(selected: ProjectType[]): void;
}

/**
 * One toggle per type a repo of the last finished scan has, plus one per
 * selected type. A repo shows when it has any pressed type.
 *
 * A scan end can add toggles, which must not push the list down (ADR-0022). So
 * a hidden layer with a label for every type keeps the row as tall as all the
 * toggles would need at the current width.
 */
export function TypeFilter({ lastFinishedScanRepos, selected, onChange }: TypeFilterProps) {
  const toggle = (type: ProjectType) => {
    const next = selected.includes(type) ? selected.filter((t) => t !== type) : [...selected, type];
    onChange(inTypeOrder(next));
  };

  return (
    <div data-testid="type-filter-row" {...stylex.props(styles.row)}>
      <div aria-hidden="true" data-testid="type-filter-sizing" {...stylex.props(styles.layer, styles.sizing)}>
        {selectSizingTypes().map((type) => (
          <span key={type} {...stylex.props(styles.box, styles.pressedBox)}>
            {PROJECT_TYPE_LABELS[type]}
          </span>
        ))}
      </div>
      <div role="group" aria-label="Project type" {...stylex.props(styles.layer)}>
        {selectAvailableTypes(lastFinishedScanRepos, selected).map(({ type }) => {
          const pressed = selected.includes(type);
          return (
            <button
              key={type}
              type="button"
              aria-pressed={pressed}
              data-testid={`type-toggle-${type}`}
              onClick={() => toggle(type)}
              {...stylex.props(
                styles.box,
                styles.toggle,
                controlStyles.focusRing,
                typeColorStyle(type),
                pressed && styles.pressedBox,
                pressed && styles.pressed,
              )}
            >
              {PROJECT_TYPE_LABELS[type]}
            </button>
          );
        })}
      </div>
    </div>
  );
}
