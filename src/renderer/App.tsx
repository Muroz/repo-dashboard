import * as stylex from '@stylexjs/stylex';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { RepoDashboardApi } from '../shared/types';
import { NotesProvider } from './components/EntryNote';
import { OpenersProvider } from './components/OpenActions';
import { RefreshButton } from './components/RefreshButton';
import { RepoList } from './components/RepoList';
import { useListPrefs } from './hooks/useListPrefs';
import { useNotes } from './hooks/useNotes';
import { createScanStore, type ScanStore } from './store/scanStore';
import { SettingsView } from './views/Settings';

const styles = stylex.create({
  main: {
    fontFamily: 'system-ui, sans-serif',
    marginInline: 'auto',
    maxWidth: 960,
    padding: 24,
  },
  header: {
    alignItems: 'center',
    display: 'flex',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  title: {
    fontSize: 20,
    margin: 0,
  },
  nav: {
    display: 'flex',
    gap: 4,
    marginInlineStart: 'auto',
    marginInlineEnd: 12,
  },
  navButton: {
    backgroundColor: 'transparent',
    borderColor: 'transparent',
    borderRadius: 4,
    borderStyle: 'solid',
    borderWidth: 1,
    cursor: 'pointer',
    font: 'inherit',
    paddingBlock: 4,
    paddingInline: 10,
  },
  navButtonCurrent: {
    borderColor: '#888',
    fontWeight: 600,
  },
});

type View = 'repos' | 'settings';

const VIEWS: readonly { id: View; label: string }[] = [
  { id: 'repos', label: 'Repos' },
  { id: 'settings', label: 'Settings' },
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

  useEffect(() => {
    const unsubscribe = api.onScanEvent((event) => {
      store.dispatch(event);
      if (event.type === 'scanFinished') setScansFinished((count) => count + 1);
    });
    // Subscribe first so no event from the launch scan is missed.
    api.startScan();
    return unsubscribe;
  }, [api, store]);

  const [listPrefs, updateListPrefs] = useListPrefs(api);
  const notes = useNotes(api, scansFinished);
  const entries = useMemo(() => [...state.entries.values()], [state.entries]);
  const rootErrors = useMemo(() => Object.values(state.rootErrors), [state.rootErrors]);

  const [view, setView] = useState<View>('repos');

  return (
    <main {...stylex.props(styles.main)}>
      <header {...stylex.props(styles.header)}>
        <h1 {...stylex.props(styles.title)}>Repo Dashboard</h1>
        <nav aria-label="Views" {...stylex.props(styles.nav)}>
          {VIEWS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-current={view === id ? 'page' : undefined}
              onClick={() => setView(id)}
              {...stylex.props(styles.navButton, view === id && styles.navButtonCurrent)}
            >
              {label}
            </button>
          ))}
        </nav>
        <RefreshButton scanning={state.scanning} onRefresh={() => api.startScan()} />
      </header>
      {/* Both views stay mounted, so the search text survives a visit to Settings. */}
      <div hidden={view !== 'repos'}>
        <OpenersProvider value={api}>
          <NotesProvider value={notes}>
            <RepoList entries={entries} rootErrors={rootErrors} prefs={listPrefs} onPrefsChange={updateListPrefs} />
          </NotesProvider>
        </OpenersProvider>
      </div>
      <div hidden={view !== 'settings'}>
        <SettingsView api={api} />
      </div>
    </main>
  );
}
