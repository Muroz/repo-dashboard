// The results of pages opened with input, held in main-process memory for the
// session (ADR-0069 clause 5). Each result is validated plugin output, so it
// stays hostile data (ADR-0069 clause 10). This module imports no file-system
// or persistence code and starts no timer, so nothing here reaches a file or
// survives a relaunch (ADR-0069 clause 7, ADR-0057 clause 8).

import type { PageInput } from '../../shared/pluginViews';
import type { PageInputCacheEntry, PluginApprovedHashes } from '../../shared/types';

export type { PageInputCacheEntry };

/** The most inputs kept per plugin, view and repo (ADR-0069 clause 6). */
export const PAGE_INPUT_CACHE_LIMIT = 20;

/** Which results a request names. `repoRealpath` is `null` for a `nav.page`. */
export interface PageInputCacheArgs {
  pluginPath: string;
  viewId: string;
  repoRealpath: string | null;
  input: PageInput;
}

/** What main knows of the plugin and page now, which a cached entry must still fit. */
export interface PageInputCacheContext {
  /** The plugin's stored approved hashes, or `null` when it has none. */
  hashes: PluginApprovedHashes | null;
  enabled: boolean;
  /** The input keys the page declares in the latest validated `describe`. */
  declaredInputs: readonly string[];
}

interface Group {
  pluginPath: string;
  /** Map order is insertion order, so the first entry is the oldest. */
  entries: Map<string, PageInputCacheEntry>;
}

const groups = new Map<string, Group>();

const groupKey = (pluginPath: string, viewId: string, repoRealpath: string | null): string =>
  JSON.stringify([pluginPath, viewId, repoRealpath]);

/**
 * The cache key of a request: plugin path, view id, repo realpath and the
 * input's entries sorted by key, as JSON. Two inputs with the same keys and
 * values give the same key in any key order.
 */
export function pageInputCacheKey(pluginPath: string, viewId: string, repoRealpath: string | null, input: PageInput): string {
  const sorted = Object.entries(input).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([pluginPath, viewId, repoRealpath, sorted]);
}

const sameHashes = (a: PluginApprovedHashes, b: PluginApprovedHashes): boolean =>
  a.command === b.command && a.manifest === b.manifest;

/**
 * Stores `entry` as the newest result for the request, replacing any earlier
 * one for the same input. Past `PAGE_INPUT_CACHE_LIMIT` inputs for the same
 * plugin, view and repo, it drops the oldest. Other groups keep theirs.
 */
export function putCachedPageResult(
  pluginPath: string,
  viewId: string,
  repoRealpath: string | null,
  input: PageInput,
  entry: PageInputCacheEntry,
): void {
  const id = groupKey(pluginPath, viewId, repoRealpath);
  let group = groups.get(id);
  if (group === undefined) {
    group = { pluginPath, entries: new Map() };
    groups.set(id, group);
  }
  const key = pageInputCacheKey(pluginPath, viewId, repoRealpath, input);
  group.entries.delete(key);
  group.entries.set(key, { ...entry, hashes: { ...entry.hashes }, inputKeys: [...entry.inputKeys] });
  for (const oldest of group.entries.keys()) {
    if (group.entries.size <= PAGE_INPUT_CACHE_LIMIT) break;
    group.entries.delete(oldest);
  }
}

/**
 * The cached result for the request, or `undefined`. When the plugin is not
 * enabled, has no hashes or hashes other than the ones stored with the entry, or the page
 * no longer declares a key of the cached input, it drops the entry and returns
 * `undefined` (ADR-0069 clause 9).
 */
export function getCachedPageResult(args: PageInputCacheArgs, ctx: PageInputCacheContext): PageInputCacheEntry | undefined {
  const id = groupKey(args.pluginPath, args.viewId, args.repoRealpath);
  const group = groups.get(id);
  if (group === undefined) return undefined;
  const key = pageInputCacheKey(args.pluginPath, args.viewId, args.repoRealpath, args.input);
  const entry = group.entries.get(key);
  if (entry === undefined) return undefined;
  const fits =
    ctx.enabled &&
    ctx.hashes !== null &&
    sameHashes(entry.hashes, ctx.hashes) &&
    entry.inputKeys.every((inputKey) => ctx.declaredInputs.includes(inputKey));
  if (fits) return entry;
  group.entries.delete(key);
  if (group.entries.size === 0) groups.delete(id);
  return undefined;
}

/** Drops every cached result of the plugin at `pluginPath`. */
export function clearPluginPageInputs(pluginPath: string): void {
  for (const [id, group] of groups) {
    if (group.pluginPath === pluginPath) groups.delete(id);
  }
}

/** Empties the cache. For tests only. */
export function __resetPageInputCache(): void {
  groups.clear();
}
