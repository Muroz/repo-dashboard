import * as stylex from '@stylexjs/stylex';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { RepoDashboardApi } from '../shared/types';
import { OpenersProvider } from './components/OpenActions';
import { RefreshButton } from './components/RefreshButton';
import { RepoList } from './components/RepoList';
import { useListPrefs } from './hooks/useListPrefs';
import { createScanStore, type ScanStore } from './store/scanStore';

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
});

export interface AppProps {
  api: RepoDashboardApi;
  store?: ScanStore;
}

export function App({ api, store: givenStore }: AppProps) {
  const store = useMemo(() => givenStore ?? createScanStore(), [givenStore]);
  const state = useSyncExternalStore(store.subscribe, store.getState);

  useEffect(() => {
    const unsubscribe = api.onScanEvent(store.dispatch);
    // Subscribe first so no event from the launch scan is missed.
    api.startScan();
    return unsubscribe;
  }, [api, store]);

  const [listPrefs, updateListPrefs] = useListPrefs(api);
  const entries = useMemo(() => [...state.entries.values()], [state.entries]);
  const rootErrors = useMemo(() => Object.values(state.rootErrors), [state.rootErrors]);

  return (
    <main {...stylex.props(styles.main)}>
      <header {...stylex.props(styles.header)}>
        <h1 {...stylex.props(styles.title)}>Repo Dashboard</h1>
        <RefreshButton scanning={state.scanning} onRefresh={() => api.startScan()} />
      </header>
      <OpenersProvider value={api}>
        <RepoList entries={entries} rootErrors={rootErrors} prefs={listPrefs} onPrefsChange={updateListPrefs} />
      </OpenersProvider>
    </main>
  );
}
