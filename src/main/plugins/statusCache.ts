// The last result of each `statusOnRefresh: false` card view, with the time it
// was stored, for this session only. Launch and Refresh never call such a view
// (ADR-0047 clause 14), so this is the result a card can show, with its age.
// The registry drops a plugin's results when the user disables or removes it.
// Nothing here reaches the disk (ADR-0047 clause 15): this module imports no
// persistence code.

import type { PluginRunResult, PluginStatus } from '../../shared/types';

export interface StatusCacheKey {
  pluginPath: string;
  viewId: string;
  repoRealpath: string;
}

export interface CachedStatus {
  result: PluginRunResult<PluginStatus>;
  /** `Date.now()` when the result was stored. */
  at: number;
}

const entries = new Map<string, CachedStatus>();

// NUL can't appear in a path or in a view id the schema allows, so no two
// different keys join to the same string.
const join = ({ pluginPath, viewId, repoRealpath }: StatusCacheKey): string =>
  `${pluginPath}\0${viewId}\0${repoRealpath}`;

/** Stores `result` with the current time, replacing any earlier result for the key. */
export function set(key: StatusCacheKey, result: PluginRunResult<PluginStatus>): void {
  entries.set(join(key), { result, at: Date.now() });
}

export function get(key: StatusCacheKey): CachedStatus | undefined {
  return entries.get(join(key));
}

/** Forgets every result of the plugin at `pluginPath`. */
export function dropPlugin(pluginPath: string): void {
  const prefix = `${pluginPath}\0`;
  for (const key of entries.keys()) {
    if (key.startsWith(prefix)) entries.delete(key);
  }
}

export function clear(): void {
  entries.clear();
}
