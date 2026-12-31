// Renderer state for plugins: the contributions of each enabled plugin and the
// `repo.card` results that scans stream in. It holds plugin data and draws
// nothing. Every value in it came from a plugin, so components must render it
// as text (ADR-0049 clauses 3 and 16).

import type { PluginAction, PluginCardResult, PluginDescribe } from '../../shared/types';

/** One contribution from a plugin's latest valid `describe`. */
export type PluginContribution = PluginDescribe['contributions'][number];

/** An enabled plugin, identified by its stored path (ADR-0047 clause 8), with its contributions and actions. */
export interface EnabledPlugin {
  path: string;
  contributions: readonly PluginContribution[];
  /** The actions of a version 1 `describe`. */
  actions?: readonly PluginAction[];
}

/**
 * A contribution the store holds. `needsReview` is true for the `repo.card`
 * contribution kept for a plugin that a hash change disabled this session.
 */
export type HeldContribution = PluginContribution & { needsReview: boolean };

export interface PluginResultKey {
  pluginPath: string;
  viewId: string;
  repoRealpath: string;
}

/**
 * A card result as main sends it. `cachedAt` is the time main stored the last
 * result of a `statusOnRefresh: false` view (ADR-0047 clause 15), in epoch
 * milliseconds; a fresh result has none.
 */
export type IncomingCardResult = PluginCardResult & { cachedAt?: number };

export interface PluginState {
  /** Contributions keyed by plugin path, in the order `setContributions` gave the plugins. */
  contributions: ReadonlyMap<string, readonly HeldContribution[]>;
  /** Card results keyed by `resultKey`. */
  results: ReadonlyMap<string, IncomingCardResult>;
  /** The newest scan id seen; `null` before the first. */
  latestScanId: number | null;
  /** The id of the newest scan that finished; `null` before the first. */
  finishedScanId: number | null;
  /**
   * The views, as `scanViewKey` strings, that the newest finished scan sent a
   * card result for before it finished. Results that main sends later with
   * the same scan id, from an approval (ADR-0059 clause 7) or a finished job
   * (ADR-0060 clause 7), never join this set.
   */
  finishedScanViews: ReadonlySet<string>;
  /**
   * Plugins a `NEEDS_REVIEW` result disabled this session. The store lives in
   * memory only, so the set is empty again at the next launch (ADR-0049
   * clause 10).
   */
  needsReview: ReadonlySet<string>;
  /** The declared actions of each enabled plugin that has any, keyed by plugin path. */
  actions: ReadonlyMap<string, readonly PluginAction[]>;
  /**
   * Plugins the user is approving, keyed by path, with the card results that
   * arrived before `setContributions` listed the plugin (ADR-0059).
   */
  pendingApproval: ReadonlyMap<string, readonly IncomingCardResult[]>;
}

export const initialPluginState: PluginState = {
  actions: new Map(),
  pendingApproval: new Map(),
  contributions: new Map(),
  results: new Map(),
  latestScanId: null,
  finishedScanId: null,
  finishedScanViews: new Set(),
  needsReview: new Set(),
};

// NUL can't appear in a path or in a view id the schema allows, so no two
// different keys join to the same string.
export const resultKey = ({ pluginPath, viewId, repoRealpath }: PluginResultKey): string =>
  `${pluginPath}\0${viewId}\0${repoRealpath}`;

/** Names one view of one plugin, as `finishedScanViews` holds it. */
export const scanViewKey = ({ pluginPath, viewId }: Pick<PluginResultKey, 'pluginPath' | 'viewId'>): string =>
  `${pluginPath}\0${viewId}`;

function keepResults(
  results: ReadonlyMap<string, IncomingCardResult>,
  keep: (result: IncomingCardResult) => boolean,
): ReadonlyMap<string, IncomingCardResult> {
  const kept = new Map([...results].filter(([, result]) => keep(result)));
  return kept.size === results.size ? results : kept;
}

function cardsNeedingReview(contributions: readonly PluginContribution[]): HeldContribution[] {
  return contributions.filter((c) => c.kind === 'repo.card').map((c) => ({ ...c, needsReview: true }));
}

/**
 * Replaces the contributions with those of `enabled`. A plugin that a
 * `NEEDS_REVIEW` result disabled keeps its `repo.card` contributions, unless
 * `enabled` lists it again because the user approved it anew. Results of any
 * other plugin missing from `enabled` are dropped. Each plugin pending
 * approval stops pending: its held results are applied, oldest first, when
 * `enabled` lists it, and discarded when not.
 */
export function setContributions(state: PluginState, enabled: readonly EnabledPlugin[]): PluginState {
  let next = replaceContributions(state, enabled);
  if (state.pendingApproval.size === 0) return next;
  next = { ...next, pendingApproval: new Map() };
  for (const [path, held] of state.pendingApproval) {
    if (!next.contributions.has(path)) continue;
    for (const result of held) next = applyResult(next, result);
  }
  return next;
}

function replaceContributions(state: PluginState, enabled: readonly EnabledPlugin[]): PluginState {
  const contributions = new Map<string, readonly HeldContribution[]>();
  const actions = new Map<string, readonly PluginAction[]>();
  for (const plugin of enabled) {
    contributions.set(
      plugin.path,
      plugin.contributions.map((c) => ({ ...c, needsReview: false })),
    );
    if (plugin.actions !== undefined && plugin.actions.length > 0) actions.set(plugin.path, plugin.actions);
  }
  const needsReview = new Set([...state.needsReview].filter((path) => !contributions.has(path)));
  for (const path of needsReview) contributions.set(path, state.contributions.get(path) ?? []);
  const results = keepResults(state.results, (result) => contributions.has(result.pluginPath));
  return { ...state, contributions, results, needsReview, actions };
}

export function scanStarted(state: PluginState, scanId: number): PluginState {
  if (state.latestScanId !== null && scanId <= state.latestScanId) return state;
  return { ...state, latestScanId: scanId };
}

/**
 * Stores one card result. It ignores a result from a scan older than the
 * latest. For a plugin the store doesn't hold, it holds the result while the
 * plugin is pending approval, and otherwise ignores it, as for a plugin the
 * user disabled while its call ran.
 */
export function applyResult(state: PluginState, incoming: IncomingCardResult): PluginState {
  if (state.latestScanId !== null && incoming.scanId < state.latestScanId) return state;
  const held = state.contributions.get(incoming.pluginPath);
  if (held === undefined) {
    const pending = state.pendingApproval.get(incoming.pluginPath);
    if (pending === undefined) return state;
    return { ...state, pendingApproval: new Map(state.pendingApproval).set(incoming.pluginPath, [...pending, incoming]) };
  }
  const { cachedAt, ...fresh } = incoming;
  const stored: IncomingCardResult = cachedAt === undefined ? fresh : { ...fresh, cachedAt };
  const next: PluginState = {
    ...state,
    latestScanId: Math.max(state.latestScanId ?? incoming.scanId, incoming.scanId),
    results: new Map(state.results).set(resultKey(incoming), stored),
  };
  if (incoming.result.ok || incoming.result.kind !== 'NEEDS_REVIEW') return next;
  return {
    ...next,
    needsReview: new Set(state.needsReview).add(incoming.pluginPath),
    contributions: new Map(state.contributions).set(incoming.pluginPath, cardsNeedingReview(held)),
  };
}

/**
 * Drops results for repos that the finished scan didn't find, and notes the
 * views the scan sent results for. An older scan's finish changes nothing.
 */
export function scanFinished(state: PluginState, scanId: number, repoRealpaths: Iterable<string>): PluginState {
  if (state.latestScanId !== null && scanId < state.latestScanId) return state;
  const found = new Set(repoRealpaths);
  const results = keepResults(state.results, (result) => found.has(result.repoRealpath));
  // Main sends a scan's card results before its finish and tags approval and
  // finished-job results with the last finished scan's id. So until this
  // finish, a result with this id came from the scan itself. A repeated
  // finish of the same scan keeps the views it noted the first time.
  const finishedScanViews =
    scanId === state.finishedScanId
      ? state.finishedScanViews
      : new Set([...results.values()].filter((result) => result.scanId === scanId).map(scanViewKey));
  return {
    ...state,
    finishedScanId: Math.max(state.finishedScanId ?? scanId, scanId),
    finishedScanViews,
    results,
  };
}

/**
 * Forgets a plugin the user disabled or removed in Settings, including any
 * needs-review mark, its slot results and any results held for its approval.
 */
export function pluginDisabledInSettings(state: PluginState, path: string): PluginState {
  const contributions = new Map(state.contributions);
  contributions.delete(path);
  const needsReview = new Set(state.needsReview);
  needsReview.delete(path);
  const results = keepResults(state.results, (result) => result.pluginPath !== path);
  const actions = new Map(state.actions);
  actions.delete(path);
  const pendingApproval = new Map(state.pendingApproval);
  pendingApproval.delete(path);
  return { ...state, contributions, results, needsReview, actions, pendingApproval };
}

/**
 * Marks a plugin the user is approving, so its card results that arrive
 * before `setContributions` lists it are held, not dropped. Starts with no
 * held results.
 */
export function markPendingApproval(state: PluginState, path: string): PluginState {
  return { ...state, pendingApproval: new Map(state.pendingApproval).set(path, []) };
}

function allContributions(state: PluginState): HeldContribution[] {
  return [...state.contributions.values()].flat();
}

/**
 * Whether each card reserves the `repo.card` slot: true while an enabled
 * plugin declares a `repo.card` contribution, or a plugin disabled by a hash
 * change keeps one (ADR-0049 clauses 9 and 10).
 */
export function hasCardSlot(state: PluginState): boolean {
  return allContributions(state).some((c) => c.kind === 'repo.card');
}

// A plugin awaiting review keeps only `repo.card` contributions, so the two
// selectors below return enabled plugins' contributions only.

/** A `nav.page` contribution with the path of the plugin that declares it. */
export type NavPage = HeldContribution & { pluginPath: string };

/**
 * Whether a page declares `inputs` (ADR-0066 clause 5). Such a page opens
 * only from a list row or action target, so it gets no tab and no nav entry.
 */
export function pageDeclaresInputs(contribution: Pick<PluginContribution, 'inputs'>): boolean {
  return Array.isArray(contribution.inputs) && contribution.inputs.length > 0;
}

/**
 * The `nav.page` contributions of enabled plugins, in plugin order, including
 * pages that declare `inputs`, so a target can still find its page.
 */
export function navPages(state: PluginState): NavPage[] {
  return [...state.contributions].flatMap(([pluginPath, contributions]) =>
    contributions.filter((c) => c.kind === 'nav.page').map((c) => ({ ...c, pluginPath })),
  );
}

/** The header's nav entries: `navPages` without the pages that declare `inputs`. */
export function navEntries(state: PluginState): NavPage[] {
  return navPages(state).filter((page) => !pageDeclaresInputs(page));
}

/** The `settings.section` contributions of enabled plugins. */
export function settingsSections(state: PluginState): HeldContribution[] {
  return allContributions(state).filter((c) => c.kind === 'settings.section');
}

/** One repo's card results, in plugin order. */
export function cardResults(state: PluginState, repoRealpath: string): IncomingCardResult[] {
  const order = [...state.contributions.keys()];
  return [...state.results.values()]
    .filter((result) => result.repoRealpath === repoRealpath)
    .sort((a, b) => order.indexOf(a.pluginPath) - order.indexOf(b.pluginPath));
}

/** When main cached the result, for an age label; `undefined` for a fresh result or no result. */
export function resultAge(state: PluginState, key: PluginResultKey): number | undefined {
  return state.results.get(resultKey(key))?.cachedAt;
}

export interface PluginStore {
  getState(): PluginState;
  setContributions(enabled: readonly EnabledPlugin[]): void;
  scanStarted(scanId: number): void;
  applyResult(result: IncomingCardResult): void;
  scanFinished(scanId: number, repoRealpaths: Iterable<string>): void;
  pluginDisabledInSettings(path: string): void;
  markPendingApproval(path: string): void;
  /** Returns a function that removes the listener. */
  subscribe(listener: () => void): () => void;
}

export function createPluginStore(initial: PluginState = initialPluginState): PluginStore {
  let state = initial;
  const listeners = new Set<() => void>();
  const update = (next: PluginState): void => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    getState: () => state,
    setContributions: (enabled) => update(setContributions(state, enabled)),
    scanStarted: (scanId) => update(scanStarted(state, scanId)),
    applyResult: (result) => update(applyResult(state, result)),
    scanFinished: (scanId, repoRealpaths) => update(scanFinished(state, scanId, repoRealpaths)),
    pluginDisabledInSettings: (path) => update(pluginDisabledInSettings(state, path)),
    markPendingApproval: (path) => update(markPendingApproval(state, path)),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
