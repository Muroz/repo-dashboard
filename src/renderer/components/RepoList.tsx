import * as stylex from '@stylexjs/stylex';
import { useMemo, useState } from 'react';
import type { ListPrefs, RepoEntry } from '../../shared/types';
import { selectVisibleEntries } from '../selectors/repoList';
import type { RootError } from '../store/scanStore';
import { ListToolbar } from './ListToolbar';
import { RepoCard } from './repoCard/RepoCard';

const styles = stylex.create({
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  entry: {
    borderColor: '#d0d0d0',
    borderRadius: 6,
    borderStyle: 'solid',
    borderWidth: 1,
    padding: 12,
  },
  error: {
    color: '#b00020',
    fontSize: 13,
  },
  rootErrors: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    marginBottom: 12,
  },
});

export interface RepoListProps {
  entries: readonly RepoEntry[];
  rootErrors: readonly RootError[];
  prefs: ListPrefs;
  onPrefsChange(patch: Partial<ListPrefs>): void;
}

export function RepoList({ entries, rootErrors, prefs, onPrefsChange }: RepoListProps) {
  // Search text is never saved, unlike the sort and filter, so it starts empty on every load.
  const [query, setQuery] = useState('');
  const { visible, total } = useMemo(
    () => selectVisibleEntries(entries, { query, dirtyOnly: prefs.filter === 'changes', sort: prefs.sort }),
    [entries, query, prefs.filter, prefs.sort],
  );

  return (
    <section>
      {rootErrors.length > 0 && (
        <div {...stylex.props(styles.rootErrors)}>
          {rootErrors.map((rootError) => (
            <p key={rootError.path} role="alert" {...stylex.props(styles.error)}>
              Cannot scan {rootError.path}: {rootError.message} ({rootError.code})
            </p>
          ))}
        </div>
      )}
      <ListToolbar
        query={query}
        onQueryChange={setQuery}
        prefs={prefs}
        onPrefsChange={onPrefsChange}
        shown={visible.length}
        total={total}
      />
      <ul aria-label="Repositories" {...stylex.props(styles.list)}>
        {visible.map((entry) => (
          <li key={entry.id} {...stylex.props(styles.entry)}>
            <RepoCard entry={entry} />
          </li>
        ))}
      </ul>
    </section>
  );
}
