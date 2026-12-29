import * as stylex from '@stylexjs/stylex';
import type { ListPrefs, SortOrder } from '../../shared/types';
import { controlStyles } from './controlStyles';
import { Select } from './Select';

const styles = stylex.create({
  toolbar: {
    alignItems: 'center',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--space-5)',
    marginBottom: 'var(--space-5)',
  },
  search: {
    flexGrow: 1,
    minWidth: 200,
  },
  label: {
    alignItems: 'center',
    color: 'var(--color-text)',
    cursor: 'pointer',
    display: 'inline-flex',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-3)',
  },
  // A wider gap than the checkbox label, so "Sort" doesn't crowd its dropdown.
  sort: {
    alignItems: 'center',
    color: 'var(--color-text)',
    display: 'inline-flex',
    fontSize: 'var(--font-size-md)',
    gap: 'var(--space-4)',
  },
  // Fits the longest label, so choosing an option never resizes the dropdown.
  sortControl: {
    width: 'calc(var(--space-8) * 7)',
  },
  count: {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--font-size-sm)',
    margin: 0,
  },
});

const SORT_LABELS: Record<SortOrder, string> = {
  name: 'Name (A–Z)',
  lastCommit: 'Last commit (newest first)',
};

const SORT_OPTIONS = Object.entries(SORT_LABELS).map(([value, label]) => ({ value, label }));

export interface ListToolbarProps {
  query: string;
  onQueryChange(query: string): void;
  prefs: ListPrefs;
  onPrefsChange(patch: Partial<ListPrefs>): void;
  shown: number;
  total: number;
  /** True while every card shows a checkbox. */
  selectMode?: boolean;
  onToggleSelect?(): void;
}

export function ListToolbar({
  query,
  onQueryChange,
  prefs,
  onPrefsChange,
  shown,
  total,
  selectMode = false,
  onToggleSelect = () => {},
}: ListToolbarProps) {
  return (
    <div role="toolbar" aria-label="List controls" {...stylex.props(styles.toolbar)}>
      <input
        type="search"
        aria-label="Search repos"
        placeholder="Search by name or path"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        {...stylex.props(controlStyles.field, controlStyles.focusRing, styles.search)}
      />
      <label {...stylex.props(styles.label)}>
        <input
          type="checkbox"
          {...stylex.props(controlStyles.checkbox, controlStyles.focusRing)}
          checked={prefs.filter === 'changes'}
          onChange={(event) => onPrefsChange({ filter: event.target.checked ? 'changes' : 'all' })}
        />
        Has changes
      </label>
      <div {...stylex.props(styles.sort)}>
        <span>Sort</span>
        <div {...stylex.props(styles.sortControl)}>
          <Select
            label="Sort"
            value={prefs.sort}
            options={SORT_OPTIONS}
            onChange={(sort) => onPrefsChange({ sort: sort as SortOrder })}
          />
        </div>
      </div>
      <button
        type="button"
        aria-pressed={selectMode}
        onClick={onToggleSelect}
        {...stylex.props(controlStyles.button, controlStyles.focusRing)}
      >
        Select
      </button>
      <p aria-live="polite" {...stylex.props(styles.count)}>
        {shown} of {total} repos
      </p>
    </div>
  );
}
