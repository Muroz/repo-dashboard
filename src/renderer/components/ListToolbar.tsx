import * as stylex from '@stylexjs/stylex';
import type { ListPrefs, SortOrder } from '../../shared/types';
import { TypeFilter } from './TypeFilter';

const styles = stylex.create({
  toolbar: {
    alignItems: 'center',
    display: 'flex',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 12,
  },
  search: {
    flexGrow: 1,
    font: 'inherit',
    minWidth: 200,
    paddingBlock: 4,
    paddingInline: 8,
  },
  label: {
    alignItems: 'center',
    display: 'inline-flex',
    fontSize: 14,
    gap: 6,
  },
  select: {
    font: 'inherit',
  },
  count: {
    color: '#555',
    fontSize: 13,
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
}

export function ListToolbar({ query, onQueryChange, prefs, onPrefsChange, shown, total }: ListToolbarProps) {
  return (
    <div role="toolbar" aria-label="List controls" {...stylex.props(styles.toolbar)}>
      <input
        type="search"
        aria-label="Search repos"
        placeholder="Search by name or path"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        {...stylex.props(styles.search)}
      />
      <label {...stylex.props(styles.label)}>
        <input
          type="checkbox"
          checked={prefs.filter === 'changes'}
          onChange={(event) => onPrefsChange({ filter: event.target.checked ? 'changes' : 'all' })}
        />
        Has changes
      </label>
      <TypeFilter selected={prefs.typeFilter} onChange={(typeFilter) => onPrefsChange({ typeFilter })} />
      <label {...stylex.props(styles.label)}>
        Sort
        <select
          value={prefs.sort}
          onChange={(event) => onPrefsChange({ sort: event.target.value as SortOrder })}
          {...stylex.props(styles.select)}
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
