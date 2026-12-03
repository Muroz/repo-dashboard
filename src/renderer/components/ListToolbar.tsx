import * as stylex from '@stylexjs/stylex';
import type { ListPrefs, RepoEntry, SortOrder } from '../../shared/types';
import { controlStyles } from './controlStyles';
import { TypeFilter } from './TypeFilter';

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
  // A wider gap than the checkbox label, so "Sort" doesn't crowd its select.
  sortLabel: {
    gap: 'var(--space-4)',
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

export interface ListToolbarProps {
  query: string;
  onQueryChange(query: string): void;
  prefs: ListPrefs;
  onPrefsChange(patch: Partial<ListPrefs>): void;
  shown: number;
  total: number;
  /** The type filter's source; see `ScanState.lastFinishedScanRepos`. */
  lastFinishedScanRepos: readonly RepoEntry[];
}

export function ListToolbar({
  query,
  onQueryChange,
  prefs,
  onPrefsChange,
  shown,
  total,
  lastFinishedScanRepos,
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
      <TypeFilter
        lastFinishedScanRepos={lastFinishedScanRepos}
        selected={prefs.typeFilter}
        onChange={(typeFilter) => onPrefsChange({ typeFilter })}
      />
      <label {...stylex.props(styles.label, styles.sortLabel)}>
        <span>Sort</span>
        <select
          value={prefs.sort}
          onChange={(event) => onPrefsChange({ sort: event.target.value as SortOrder })}
          {...stylex.props(controlStyles.field, controlStyles.focusRing)}
        >
          {(Object.keys(SORT_LABELS) as SortOrder[]).map((sort) => (
            <option key={sort} value={sort}>
              {SORT_LABELS[sort]}
            </option>
          ))}
        </select>
      </label>
      <p aria-live="polite" {...stylex.props(styles.count)}>
        {shown} of {total} repos
      </p>
    </div>
  );
}
