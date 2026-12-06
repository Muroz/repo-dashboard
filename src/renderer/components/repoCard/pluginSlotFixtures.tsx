// Plugin store states and a provider for tests of a card's `repo.card` slot.
// The states come from the real store functions, so a test sees what a scan
// would leave in the store.

import { useSyncExternalStore, type ReactNode } from 'react';
import type { PluginRunResult, PluginStatus } from '../../../shared/types';
import { PluginCardProvider, type PluginCardContextValue } from '../../plugins/PluginCardSlot';
import {
  createPluginStore,
  type EnabledPlugin,
  type IncomingCardResult,
  type PluginContribution,
  type PluginStore,
} from '../../store/pluginStore';

export type PageResult = PluginRunResult<PluginStatus>;

export const PLUGIN_A = '/plugins/alpha';
export const PLUGIN_B = '/plugins/bravo';
export const PLUGIN_C = '/plugins/charlie';

export const CARD: PluginContribution = { kind: 'repo.card', id: 'card', title: 'Card', view: 'card' };
export const CACHED_CARD: PluginContribution = {
  kind: 'repo.card',
  id: 'cached-card',
  title: 'Cached card',
  view: 'cached',
  statusOnRefresh: false,
};

export const okStatus = (label: string, actions: PluginStatus['actions'] = []): PageResult => ({
  ok: true,
  value: { protocolVersion: 0, primitives: [{ type: 'badge', label, tone: 'success' }], actions },
});

type FailedResult = Extract<PageResult, { ok: false }>;

export const failed = (kind: FailedResult['kind'], message: string): FailedResult => ({
  ok: false,
  kind,
  message,
  stderr: '',
});

export const enabled = (path: string, contributions: readonly PluginContribution[] = [CARD]): EnabledPlugin => ({
  path,
  contributions,
});

/** A card result for scan 1, as main sends it. */
export const cardResult = (
  pluginPath: string,
  repoRealpath: string,
  result: PageResult,
  extra: { viewId?: string; cachedAt?: number } = {},
): IncomingCardResult => ({
  scanId: 1,
  pluginPath,
  viewId: extra.viewId ?? 'card',
  repoRealpath,
  result,
  ...(extra.cachedAt === undefined ? {} : { cachedAt: extra.cachedAt }),
});

/** A store with `plugins` enabled, in that order, and `results` applied in order. */
export function pluginStoreWith(plugins: readonly EnabledPlugin[], results: readonly IncomingCardResult[] = []): PluginStore {
  const store = createPluginStore();
  store.setContributions(plugins);
  store.scanStarted(1);
  for (const result of results) store.applyResult(result);
  return store;
}

const neverOpens: PluginCardContextValue['openPage'] = () => new Promise(() => {});

/** Gives the cards below it the store's live state, as `App` does. */
export function PluginStoreProvider({
  store,
  openPage = neverOpens,
  children,
}: {
  store: PluginStore;
  openPage?: PluginCardContextValue['openPage'] | undefined;
  children: ReactNode;
}) {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  return <PluginCardProvider value={{ state, openPage }}>{children}</PluginCardProvider>;
}
