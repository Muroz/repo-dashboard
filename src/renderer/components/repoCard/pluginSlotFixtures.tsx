// Plugin store states and a provider for tests of a card's `repo.card` slot.
// The states come from the real store functions, so a test sees what a scan
// would leave in the store.

import { useSyncExternalStore, type ReactNode } from 'react';
import type { PluginDecision, PluginJobRecord, PluginRunResult, PluginStatus } from '../../../shared/types';
import { PluginCardProvider, type PluginCardContextValue } from '../../plugins/PluginCardSlot';
import { applyPush, initialJobsState, jobsLoaded, type JobsState } from '../../store/jobsStore';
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

export const okStatus = (
  label: string,
  actions: PluginStatus['actions'] = [],
  protocolVersion: PluginStatus['protocolVersion'] = 0,
): PageResult => ({
  ok: true,
  value: { protocolVersion, primitives: [{ type: 'badge', label, tone: 'success' }], actions },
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

/** A job record on `repo`, from the `ship` action of `pluginPath` unless `extra` says otherwise. */
export const jobRecord = (
  pluginPath: string,
  jobId: string,
  repo: string,
  extra: Partial<PluginJobRecord> = {},
): PluginJobRecord => ({
  pluginPath,
  jobId,
  actionId: 'ship',
  input: {},
  repo,
  startedAt: '2026-12-01T09:00:00.000Z',
  state: 'running',
  history: { entries: [], dropped: 0 },
  lastOpenedAt: null,
  ...extra,
});

export const decision = (title: string, jobName?: string): PluginDecision => ({
  type: 'decision',
  id: 'review',
  title,
  summary: 'Look at the diff.',
  options: [{ id: 'approve', label: 'Approve' }],
  ...(jobName === undefined ? {} : { jobName }),
});

/**
 * The jobs state after main listed `records` and pushed each decision in
 * `decisions`, keyed by job id, as the open decision of its waiting job.
 */
export function jobsWith(records: readonly PluginJobRecord[], decisions: Record<string, PluginDecision> = {}): JobsState {
  let state = jobsLoaded(initialJobsState, records);
  for (const record of records) {
    const open = decisions[record.jobId];
    if (open !== undefined) state = applyPush(state, { type: 'decision', key: record, decision: open });
  }
  return state;
}

const opensNothing: PluginCardContextValue['openPage'] = () => {};

/** Gives the cards below it the store's live state, as `App` does. */
export function PluginStoreProvider({
  store,
  openPage = opensNothing,
  openJob,
  runAction,
  children,
}: {
  store: PluginStore;
  openPage?: PluginCardContextValue['openPage'] | undefined;
  openJob?: PluginCardContextValue['openJob'] | undefined;
  runAction?: PluginCardContextValue['runAction'] | undefined;
  children: ReactNode;
}) {
  const state = useSyncExternalStore(store.subscribe, store.getState);
  return (
    <PluginCardProvider
      value={{
        state,
        openPage,
        ...(openJob === undefined ? {} : { openJob }),
        ...(runAction === undefined ? {} : { runAction }),
      }}
    >
      {children}
    </PluginCardProvider>
  );
}
