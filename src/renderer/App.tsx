import * as stylex from '@stylexjs/stylex';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { RepoDashboardApi, RepoDetails } from '../shared/types';
import { CommitsProvider } from './components/CommitListDisclosure';
import { controlStyles } from './components/controlStyles';
import { NotesProvider } from './components/EntryNote';
import { FetchHelpProvider } from './components/FetchHelpDialog';
import { GroupsProvider } from './components/GroupsProvider';
import { IconButton } from './components/IconButton';
import { GearIcon } from './components/icons';
import { LegendDialog } from './components/LegendDialog';
import { OpenersProvider } from './components/OpenActions';
import { RefreshButton } from './components/RefreshButton';
import { HostCountsProvider, RepoPageProvider } from './components/repoCard/RepoCard';
import { RepoList } from './components/RepoList';
import { FastForwardProvider } from './components/UpdateButton';
import { WorktreeRowsProvider } from './components/WorktreeSection';
import { useGroups } from './hooks/useGroups';
import { useListPrefs } from './hooks/useListPrefs';
import { useNotes } from './hooks/useNotes';
import { NoteLinksProvider } from './notes/NoteLinks';
import { createScanStore, selectListedEntries, type ScanStore } from './store/scanStore';
import { createWorktreeRowsStore, worktreeListsFromScan } from './store/worktreeRowsStore';
import { OrphanedNotesView } from './views/OrphanedNotes';
import { SettingsView } from './views/Settings';

const styles = stylex.create({
  main: {
    color: 'var(--color-text)',
    fontFamily: 'var(--font-family-sans)',
    fontSize: 'var(--font-size-md)',
    lineHeight: 'var(--line-height-normal)',
    marginInline: 'auto',
    maxWidth: 960,
    padding: 'var(--space-7)',
  },
  header: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-5)',
    justifyContent: 'space-between',
    marginBottom: 'var(--space-6)',
  },
  title: {
    fontSize: 'var(--font-size-xl)',
    fontWeight: 'var(--font-weight-semibold)',
    lineHeight: 'var(--line-height-tight)',
    margin: 0,
  },
  nav: {
    alignItems: 'center',
    display: 'flex',
    gap: 'var(--space-2)',
    marginInlineStart: 'auto',
  },
  navButton: {
    backgroundColor: {
      default: 'var(--color-transparent)',
      ':hover': 'var(--color-surface-hover)',
    },
    borderColor: 'var(--color-transparent)',
    borderRadius: 'var(--radius-md)',
    borderStyle: 'solid',
    borderWidth: 1,
    color: 'var(--color-text-muted)',
    cursor: 'pointer',
    fontFamily: 'inherit',
    fontSize: 'var(--font-size-md)',
    fontWeight: 'var(--font-weight-medium)',
    paddingBlock: 'var(--space-2)',
    paddingInline: 'var(--space-5)',
  },
  navButtonCurrent: {
    backgroundColor: {
      default: 'var(--color-accent-subtle)',
      ':hover': 'var(--color-accent-subtle)',
    },
    color: 'var(--color-text)',
    fontWeight: 'var(--font-weight-semibold)',
  },
});

type View = 'repos' | 'orphans' | 'settings';

/** The views with a text tab. Settings has a gear icon button instead (ADR-0034 clause 8). */
const TEXT_VIEWS: readonly { id: View; label: string }[] = [
  { id: 'repos', label: 'Repos' },
  { id: 'orphans', label: 'Orphaned notes' },
];

export interface AppProps {
  api: RepoDashboardApi;
  store?: ScanStore;
}

export function App({ api, store: givenStore }: AppProps) {
  const store = useMemo(() => givenStore ?? createScanStore(), [givenStore]);
  const state = useSyncExternalStore(store.subscribe, store.getState);

  // Main reconciles notes before it sends `scanFinished`, so notes reload then.
  const [scansFinished, setScansFinished] = useState(0);

  // Repos updated since the last scan started. That scan may have read them
  // before the merge, so App drops its result for them.
  const updatedSinceScanStart = useRef(new Set<string>());

  const worktreeRows = useMemo(() => createWorktreeRowsStore(api), [api]);

  useEffect(() => {
    const unsubscribe = api.onScanEvent((event) => {
      if (event.type === 'scanStarted') updatedSinceScanStart.current.clear();
      if ((event.type === 'repoDetails' || event.type === 'repoError') && updatedSinceScanStart.current.has(event.id)) {
        return;
      }
      store.dispatch(event);
      if (event.type === 'scanFinished') {
        // Only a finished scan's lists are whole; one repo's mid-scan result
        // must not close sections (ADR-0019 clause 5, ADR-0028).
        worktreeRows.reconcile(worktreeListsFromScan(store.getState().entries.values()));
        setScansFinished((count) => count + 1);
      }
    });
    const unsubscribeCounts = api.onHostCounts((message) => store.addHostCounts(message));
    // Subscribe first so no event from the launch scan is missed.
    api.startScan();
    return () => {
      unsubscribe();
      unsubscribeCounts();
    };
  }, [api, store, worktreeRows]);

  // A reattach changes which entry a note shows on, so notes reload then too.
  const [notesChanged, setNotesChanged] = useState(0);
  const onNotesChanged = useCallback(() => setNotesChanged((count) => count + 1), []);

  const [listPrefs, updateListPrefs] = useListPrefs(api);
  const notes = useNotes(api, `${scansFinished}:${notesChanged}`);
  const groups = useGroups(api, scansFinished);
  const entries = useMemo(() => [...state.entries.values()], [state.entries]);
  const listedEntries = useMemo(() => selectListedEntries(state), [state]);
  const rootErrors = useMemo(() => Object.values(state.rootErrors), [state.rootErrors]);

  const [view, setView] = useState<View>('repos');

  // Settings reads the roots only on mount. Bump `rootsAdded` after a picker
  // add so it reads them again.
  const [rootsAdded, setRootsAdded] = useState(0);
  const addRoot = useCallback(async () => {
    const roots = await api.addRootViaPicker();
    if (roots !== null) setRootsAdded((count) => count + 1);
    return roots;
  }, [api]);
  const openSettings = useCallback(() => setView('settings'), []);

  const [allowFastForward, setAllowFastForward] = useState(false);
  useEffect(() => {
    let mounted = true;
    api.getAllowFastForward().then(
      (on) => mounted && setAllowFastForward(on),
      (error: unknown) => console.error('Could not read Allow fast-forward', error),
    );
    return () => {
      mounted = false;
    };
  }, [api]);

  // `null` until main answers. The list waits for it, so every card has its
  // count slot on first paint (ADR-0043 clause 8).
  const [showHostCounts, setShowHostCounts] = useState<boolean | null>(null);
  useEffect(() => {
    let mounted = true;
    api.getShowHostCounts().then(
      (on) => mounted && setShowHostCounts(on),
      (error: unknown) => {
        console.error('Could not read Show issue and pull request counts', error);
        if (mounted) setShowHostCounts(false);
      },
    );
    return () => {
      mounted = false;
    };
  }, [api]);

  // Main reads the repo again after an update (ADR-0009 clause 7); the card
  // takes those details as if a scan had sent them.
  const fastForward = useMemo(
    () => ({
      api,
      enabled: allowFastForward,
      onUpdated: (id: string, details: RepoDetails) => {
        updatedSinceScanStart.current.add(id);
        store.dispatch({ type: 'repoDetails', id, details });
      },
    }),
    [api, allowFastForward, store],
  );

  const content = (
    <main {...stylex.props(styles.main)}>
      <header {...stylex.props(styles.header)}>
        <h1 {...stylex.props(styles.title)}>Repo Dashboard</h1>
        <nav aria-label="Views" {...stylex.props(styles.nav)}>
          {TEXT_VIEWS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-current={view === id ? 'page' : undefined}
              onClick={() => setView(id)}
              {...stylex.props(styles.navButton, controlStyles.focusRing, view === id && styles.navButtonCurrent)}
            >
              {label}
            </button>
          ))}
          <IconButton
            icon={GearIcon}
            size="md"
            label="Settings"
            current={view === 'settings'}
            onClick={openSettings}
          />
        </nav>
        <LegendDialog />
        <RefreshButton scanning={state.scanning} onRefresh={() => api.startScan()} />
      </header>
      {/* Both views stay mounted, so the search text survives a visit to Settings. */}
      <NoteLinksProvider value={api}>
        <div hidden={view !== 'repos'}>
          <OpenersProvider value={api}>
            <CommitsProvider value={api}>
              <NotesProvider value={notes}>
                <FastForwardProvider value={fastForward}>
                  <WorktreeRowsProvider value={worktreeRows}>
                    <RepoPageProvider value={api}>
                      <HostCountsProvider value={showHostCounts === true ? state.hostCounts : null}>
                        <GroupsProvider value={groups}>
                          <RepoList
                            entries={listedEntries}
                            foundEntries={entries}
                            commitTimes={state.commitTimes}
                            lastFinishedScanRepos={state.lastFinishedScanRepos}
                            finding={(state.discovering && state.listed.size === 0) || showHostCounts === null}
                            groups={groups.groups}
                            members={groups.members}
                            groupsLoaded={groups.loaded}
                            scanning={state.scanning}
                            rootErrors={rootErrors}
                            folderErrors={state.folderErrors}
                            finishedRoots={state.finishedRoots}
                            scanError={state.scanError}
                            prefs={listPrefs}
                            onPrefsChange={updateListPrefs}
                            onAddRoot={addRoot}
                            onOpenSettings={openSettings}
                          />
                        </GroupsProvider>
                      </HostCountsProvider>
                    </RepoPageProvider>
                  </WorktreeRowsProvider>
                </FastForwardProvider>
              </NotesProvider>
            </CommitsProvider>
          </OpenersProvider>
        </div>
        <div hidden={view !== 'orphans'}>
          <OrphanedNotesView
            api={api}
            entries={entries}
            noteTexts={notes.texts}
            reloadKey={scansFinished}
            onNotesChanged={onNotesChanged}
          />
        </div>
      </NoteLinksProvider>
      <div hidden={view !== 'settings'}>
        <SettingsView
          api={api}
          groups={groups}
          reloadKey={rootsAdded}
          onAllowFastForwardChange={setAllowFastForward}
          onShowHostCountsChange={setShowHostCounts}
        />
      </div>
    </main>
  );

  // One help dialog for the whole app, opened by every FetchHelpLink (ADR-0038 clause 3).
  return <FetchHelpProvider>{content}</FetchHelpProvider>;
}
