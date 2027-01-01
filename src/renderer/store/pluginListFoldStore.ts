// Which labelled plugin list groups the user folded or unfolded, held in this
// module's memory for the session only (ADR-0072 clause 4). Nothing here
// reaches main, a file or browser storage, so a relaunch forgets every fold
// (clause 5). `scripts/check-renderer-boundaries.mts` refuses storage APIs,
// the preload bridge and IPC imports in this file.

/** One labelled group in one plugin view. `repoRealpath` is `null` for a view with no repo. */
export interface PluginListFoldKey {
  pluginPath: string;
  viewId: string;
  repoRealpath: string | null;
  groupLabel: string;
}

interface Entry {
  pluginPath: string;
  folded: boolean;
}

const folds = new Map<string, Entry>();
const listeners = new Set<() => void>();
let version = 0;

// An array keeps the fields in a fixed order, and JSON keeps `null` apart from
// the string "null" and any path.
const serialise = ({ pluginPath, viewId, repoRealpath, groupLabel }: PluginListFoldKey): string =>
  JSON.stringify([pluginPath, viewId, repoRealpath, groupLabel]);

const changed = (): void => {
  version += 1;
  for (const listener of listeners) listener();
};

/** The user's last fold (`true`) or unfold (`false`) of the group, or `undefined` when they never chose. */
export function getListGroupFold(key: PluginListFoldKey): boolean | undefined {
  return folds.get(serialise(key))?.folded;
}

export function setListGroupFold(key: PluginListFoldKey, folded: boolean): void {
  folds.set(serialise(key), { pluginPath: key.pluginPath, folded });
  changed();
}

/** Forgets every fold for the plugin, as a disable or remove needs (ADR-0072 clause 7). */
export function deletePluginListFolds(pluginPath: string): void {
  let removed = false;
  for (const [key, entry] of folds) {
    if (entry.pluginPath === pluginPath) removed = folds.delete(key) || removed;
  }
  if (removed) changed();
}

/** For `useSyncExternalStore`. Returns a function that removes the listener. */
export function subscribeListFolds(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A number that changes on every change to the folds, as `useSyncExternalStore`'s snapshot. */
export function listFoldsVersion(): number {
  return version;
}
