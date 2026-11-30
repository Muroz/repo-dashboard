import * as stylex from '@stylexjs/stylex';
import { useMemo, useState } from 'react';
import type { ListPrefs, RepoEntry } from '../../shared/types';
import { selectListView } from '../selectors/listView';
import { selectVisibleEntries } from '../selectors/repoList';
import type { FolderError, FolderErrorGroup, RootError } from '../store/scanStore';
import { FolderErrorList } from './FolderErrors';
import { ListToolbar } from './ListToolbar';
import { RepoListEmptyState, type RepoListEmptyStateProps } from './RepoListEmptyState';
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
  scanError: {
    marginBlock: '0 12px',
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
  folderErrors: ReadonlyMap<FolderErrorGroup, readonly FolderError[]>;
  /** Roots of the last finished scan; `null` until one finishes. */
  finishedRoots: readonly string[] | null;
  /** The message of a failure that stopped every git job, such as a missing git. */
  scanError?: string | null;
  prefs: ListPrefs;
  onPrefsChange(patch: Partial<ListPrefs>): void;
  onAddRoot: RepoListEmptyStateProps['onAddRoot'];
  onOpenSettings(): void;
}

export function RepoList({
  entries,
  rootErrors,
  folderErrors,
  finishedRoots,
  scanError = null,
  prefs,
  onPrefsChange,
  onAddRoot,
  onOpenSettings,
}: RepoListProps) {
  const scanErrorAlert = scanError !== null && (
    <p role="alert" {...stylex.props(styles.error, styles.scanError)}>
      {scanError}
    </p>
  );
  // Search text is never saved, unlike the sort and filter, so it starts empty on every load.
  const [query, setQuery] = useState('');
  const { visible, total } = useMemo(
    () =>
      selectVisibleEntries(entries, {
        query,
        dirtyOnly: prefs.filter === 'changes',
        typeFilter: prefs.typeFilter,
        sort: prefs.sort,
      }),
    [entries, query, prefs.filter, prefs.typeFilter, prefs.sort],
  );

  const view = selectListView({ entries, rootErrors, finishedRoots });
  if (view !== 'list') {
    // The add-root prompt replaces the missing-root errors, so no root error
    // shows. Folder errors still show: they explain why a root looks empty.
    return (
      <>
        {scanErrorAlert}
        <FolderErrorList folderErrors={folderErrors} />
        <RepoListEmptyState
          kind={view}
          roots={finishedRoots ?? []}
          onAddRoot={onAddRoot}
          onOpenSettings={onOpenSettings}
        />
      </>
    );
  }

  return (
    <section>
      {scanErrorAlert}
      {rootErrors.length > 0 && (
        <div {...stylex.props(styles.rootErrors)}>
          {rootErrors.map((rootError) => (
            <p key={rootError.path} role="alert" {...stylex.props(styles.error)}>
              Cannot scan {rootError.path}: {rootError.message} ({rootError.code})
            </p>
          ))}
        </div>
      )}
      <FolderErrorList folderErrors={folderErrors} />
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
