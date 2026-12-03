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
import { SkeletonRows } from './skeletons/SkeletonRows';

const NO_COMMIT_TIMES: ReadonlyMap<string, number> = new Map();
const FINDING_ROWS = 3;

const styles = stylex.create({
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-4)',
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  entry: {
    backgroundColor: 'var(--color-surface-raised)',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-lg)',
    borderStyle: 'solid',
    borderWidth: 1,
    boxShadow: 'var(--shadow-sm)',
    padding: 'var(--space-5)',
  },
  // A notice above the list: the scan error and each root that cannot be read.
  error: {
    backgroundColor: 'var(--color-status-error-bg)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-md)',
    margin: 0,
    paddingBlock: 'var(--space-3)',
    paddingInline: 'var(--space-5)',
  },
  scanError: {
    marginBottom: 'var(--space-5)',
  },
  rootErrors: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
    marginBottom: 'var(--space-5)',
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
  /** Last commit times as of the last finished scan; see `ScanState.commitTimes`. */
  commitTimes?: ReadonlyMap<string, number>;
  /** The type filter's source; see `ScanState.lastFinishedScanRepos`. */
  lastFinishedScanRepos: readonly RepoEntry[];
  /**
   * Every entry the store holds, listed or not; defaults to `entries`. The
   * empty states read this, so repos found before a first list shows keep
   * the add-root and no-repos prompts away.
   */
  foundEntries?: readonly RepoEntry[];
  /** True while a scan is still finding repos and no entry is shown yet. */
  finding?: boolean;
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
  commitTimes = NO_COMMIT_TIMES,
  lastFinishedScanRepos,
  foundEntries = entries,
  finding = false,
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
      selectVisibleEntries(
        entries,
        { query, dirtyOnly: prefs.filter === 'changes', typeFilter: prefs.typeFilter, sort: prefs.sort },
        commitTimes,
      ),
    [entries, query, prefs.filter, prefs.typeFilter, prefs.sort, commitTimes],
  );

  const view = selectListView({ entries: foundEntries, rootErrors, finishedRoots });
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
        lastFinishedScanRepos={lastFinishedScanRepos}
      />
      {finding ? (
        <SkeletonRows rows={FINDING_ROWS} label="Finding repositories" />
      ) : (
        <ul aria-label="Repositories" {...stylex.props(styles.list)}>
          {visible.map((entry) => (
            <li key={entry.id} {...stylex.props(styles.entry)}>
              <RepoCard entry={entry} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
