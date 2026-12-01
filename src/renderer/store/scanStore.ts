// Renderer state for scans. `reduceScan` applies one `ScanEvent` from the
// main process; `createScanStore` wraps it so React can subscribe.

import type { RepoEntry, ScanEvent } from '../../shared/types';
import { lastCommitTime } from '../selectors/repoList';

export interface RootError {
  path: string;
  code: string;
  message: string;
}

/** A folder that a scan could not read, from a `dirError` event. */
export type FolderError = RootError;

/** The group for folder errors whose path sits under no configured root. */
export const UNMATCHED: unique symbol = Symbol('unmatched');

/** A configured root path, as in `scanStarted`, or `UNMATCHED`. */
export type FolderErrorGroup = string | typeof UNMATCHED;

// The app targets macOS only (docs/prd.md), where `\` is a legal file name
// character, so `/` is the only separator.
function trimSeparators(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed === '' && path !== '' ? '/' : trimmed;
}

/**
 * Picks the configured root that contains `path`, comparing whole path
 * segments, so `/a/foo` never claims `/a/foobar/x`. When roots nest, the
 * longest match wins. The walker reports a folder error by the root path as
 * configured plus the relative path, even when the root is a symlink
 * (ADR-0007 clauses 1 and 3), so the configured form is the one to match.
 */
export function rootForPath(path: string, roots: readonly string[]): FolderErrorGroup {
  const target = trimSeparators(path);
  let best: string | null = null;
  for (const root of roots) {
    const base = trimSeparators(root);
    const prefix = base === '/' ? '/' : `${base}/`;
    if (target !== base && !target.startsWith(prefix)) continue;
    if (best === null || base.length > trimSeparators(best).length) best = root;
  }
  return best ?? UNMATCHED;
}

/**
 * Puts `groups` in the order of `roots`, then any group for a root no longer
 * configured, then `UNMATCHED`.
 */
function orderGroups(
  groups: ReadonlyMap<FolderErrorGroup, readonly FolderError[]>,
  roots: readonly string[],
): Map<FolderErrorGroup, readonly FolderError[]> {
  const ordered = new Map<FolderErrorGroup, readonly FolderError[]>();
  const stale = [...groups.keys()].filter((group) => group !== UNMATCHED);
  const order: FolderErrorGroup[] = [...roots, ...stale, UNMATCHED];
  for (const group of order) {
    const list = groups.get(group);
    if (list !== undefined && !ordered.has(group)) ordered.set(group, list);
  }
  return ordered;
}

/**
 * Groups folder errors by root, in the order of `roots`, with `UNMATCHED`
 * last. Each group lists its errors by path.
 */
export function groupFolderErrors(
  errors: Iterable<FolderError>,
  roots: readonly string[],
): ReadonlyMap<FolderErrorGroup, readonly FolderError[]> {
  const byGroup = new Map<FolderErrorGroup, FolderError[]>();
  for (const error of errors) {
    const group = rootForPath(error.path, roots);
    const list = byGroup.get(group);
    if (list === undefined) byGroup.set(group, [error]);
    else list.push(error);
  }
  for (const list of byGroup.values()) list.sort((a, b) => a.path.localeCompare(b.path));
  return orderGroups(byGroup, roots);
}

/**
 * Adds one folder error during a scan without regrouping the others, so an
 * error kept from the last scan stays under its old root until `scanFinished`.
 * An earlier error for the same path sits either in the group the last
 * finished scan gave it or in the group this scan gives it, so only those two
 * groups need checking.
 */
function addFolderError(state: ScanState, error: FolderError): ReadonlyMap<FolderErrorGroup, readonly FolderError[]> {
  const group = rootForPath(error.path, state.scanRoots);
  const previous = rootForPath(error.path, state.finishedRoots ?? []);
  const groups = new Map(state.folderErrors);
  const old = groups.get(previous);
  if (previous !== group && old !== undefined && old.some((known) => known.path === error.path)) {
    const rest = old.filter((known) => known.path !== error.path);
    if (rest.length > 0) groups.set(previous, rest);
    else groups.delete(previous);
  }
  const list = (groups.get(group) ?? []).filter((known) => known.path !== error.path);
  const at = list.findIndex((known) => known.path.localeCompare(error.path) > 0);
  list.splice(at === -1 ? list.length : at, 0, error);
  groups.set(group, list);
  return orderGroups(groups, state.scanRoots);
}

function allFolderErrors(state: ScanState): FolderError[] {
  return [...state.folderErrors.values()].flat();
}

export interface ScanState {
  /** True from `scanStarted` until `scanFinished`. */
  scanning: boolean;
  /** Listed entries, keyed by realpath (ADR-0003 clause 2). */
  entries: ReadonlyMap<string, RepoEntry>;
  /** Errors for configured roots, keyed by root path. */
  rootErrors: Readonly<Record<string, RootError>>;
  /** Realpaths the current or last scan found. */
  seen: ReadonlySet<string>;
  /** Roots the current or last scan reported an error for. */
  seenRootErrors: ReadonlySet<string>;
  /** Folders that a scan could not read, grouped by `rootForPath`. */
  folderErrors: ReadonlyMap<FolderErrorGroup, readonly FolderError[]>;
  /** Folder paths the current or last scan reported an error for. */
  seenFolderErrors: ReadonlySet<string>;
  /** Roots the current or last scan walked, from `scanStarted`. */
  scanRoots: readonly string[];
  /**
   * Roots the last finished scan walked; `null` until a scan finishes. The
   * empty states read this, so a running scan never flips them early.
   */
  finishedRoots: readonly string[] | null;
  /** The message from the current or last scan's `scanError`; `null` when it had none. */
  scanError: string | null;
  /** True once the current or last scan sent `scanError`. */
  seenScanError: boolean;
  /** True from `scanStarted` until `discoveryFinished` or `scanFinished`. */
  discovering: boolean;
  /**
   * Ids the list shows. A scan never adds to it while entries are shown, so a
   * new find can't push a shown entry down: a first list appears whole at
   * `discoveryFinished`, and later finds join at `scanFinished` (R-22).
   */
  listed: ReadonlySet<string>;
  /**
   * Each listed entry's last commit time, in epoch milliseconds, as of the
   * last `scanFinished`. Last-commit order reads only this, so the list
   * re-sorts only when a scan ends (R-22).
   */
  commitTimes: ReadonlyMap<string, number>;
}

export const initialScanState: ScanState = {
  scanning: false,
  entries: new Map(),
  rootErrors: {},
  seen: new Set(),
  seenRootErrors: new Set(),
  folderErrors: new Map(),
  seenFolderErrors: new Set(),
  scanRoots: [],
  finishedRoots: null,
  scanError: null,
  seenScanError: false,
  discovering: false,
  listed: new Set(),
  commitTimes: new Map(),
};

/** The entries the list shows, in no set order. */
export function selectListedEntries(state: ScanState): RepoEntry[] {
  return [...state.entries.values()].filter((entry) => state.listed.has(entry.id));
}

function withEntry(map: ReadonlyMap<string, RepoEntry>, entry: RepoEntry): Map<string, RepoEntry> {
  return new Map(map).set(entry.id, entry);
}

function without(map: ReadonlyMap<string, RepoEntry>, id: string): Map<string, RepoEntry> {
  const next = new Map(map);
  next.delete(id);
  return next;
}

/** Replaces one listed entry with its git result. */
function settle(state: ScanState, id: string, patch: Pick<RepoEntry, 'status' | 'details' | 'error'>): ScanState {
  const current = state.entries.get(id);
  if (current === undefined) return state;
  const { details: _details, error: _error, ...base } = current;
  return { ...state, entries: withEntry(state.entries, { ...base, ...patch }) };
}

export function reduceScan(state: ScanState, event: ScanEvent): ScanState {
  switch (event.type) {
    case 'scanStarted':
      // Keep the last scan's entries, root errors and folder errors on screen
      // until this scan finishes, so a Refresh doesn't blank the list.
      return {
        ...state,
        scanning: true,
        seen: new Set(),
        seenRootErrors: new Set(),
        seenFolderErrors: new Set(),
        seenScanError: false,
        scanRoots: [...event.roots],
        discovering: true,
      };

    case 'repoFound': {
      const seen = new Set(state.seen).add(event.id);
      const listed = state.entries.get(event.id);
      if (listed !== undefined) {
        // Already listed from the last scan: keep its details until this
        // scan's result replaces them, but take the path as reached now.
        const entry = { ...listed, name: event.name, path: event.path, displayPath: event.displayPath };
        return { ...state, seen, entries: withEntry(state.entries, entry) };
      }
      const entry: RepoEntry = {
        id: event.id,
        name: event.name,
        path: event.path,
        displayPath: event.displayPath,
        status: 'loading',
      };
      // A possible worktree is listed too; `repoGrouped` removes it if it
      // turns out to be a linked worktree of another entry.
      return { ...state, seen, entries: withEntry(state.entries, entry) };
    }

    case 'repoDetails':
      return settle(state, event.id, { status: 'loaded', details: event.details });

    case 'repoError':
      return settle(state, event.id, { status: 'error', error: event.message });

    // The worktree rows don't show summaries yet, so the list keeps none.
    case 'worktreeSummary':
      return state;

    case 'repoGrouped': {
      const seen = new Set(state.seen);
      seen.delete(event.id);
      // A shown entry stays in place until `scanFinished` drops it, so the
      // entries below it don't move up mid-scan.
      if (state.listed.has(event.id)) return { ...state, seen };
      return { ...state, seen, entries: without(state.entries, event.id) };
    }

    case 'discoveryFinished':
      return {
        ...state,
        discovering: false,
        listed: state.listed.size === 0 ? new Set(state.entries.keys()) : state.listed,
      };

    case 'rootError':
      return {
        ...state,
        rootErrors: { ...state.rootErrors, [event.path]: { path: event.path, code: event.code, message: event.message } },
        seenRootErrors: new Set(state.seenRootErrors).add(event.path),
      };

    case 'dirError': {
      const error: FolderError = { path: event.path, code: event.code, message: event.message };
      return {
        ...state,
        folderErrors: addFolderError(state, error),
        seenFolderErrors: new Set(state.seenFolderErrors).add(event.path),
      };
    }

    case 'scanError':
      return { ...state, scanError: event.message, seenScanError: true };

    case 'scanFinished': {
      const entries = new Map([...state.entries].filter(([id]) => state.seen.has(id)));
      if (state.seenScanError) {
        // These entries never got a git job, and the scan-wide message already
        // says why, so they stop loading without an error of their own.
        for (const [id, entry] of entries) {
          if (entry.status === 'loading') entries.set(id, { ...entry, status: 'error' });
        }
      }
      const rootErrors = Object.fromEntries(
        Object.entries(state.rootErrors).filter(([root]) => state.seenRootErrors.has(root)),
      );
      const folderErrors = groupFolderErrors(
        allFolderErrors(state).filter((error) => state.seenFolderErrors.has(error.path)),
        state.scanRoots,
      );
      const commitTimes = new Map<string, number>();
      for (const [id, entry] of entries) {
        const time = lastCommitTime(entry);
        if (time !== null) commitTimes.set(id, time);
      }
      return {
        ...state,
        scanning: false,
        discovering: false,
        listed: new Set(entries.keys()),
        commitTimes,
        entries,
        rootErrors,
        folderErrors,
        finishedRoots: state.scanRoots,
        scanError: state.seenScanError ? state.scanError : null,
      };
    }
  }
}

export interface ScanStore {
  getState(): ScanState;
  dispatch(event: ScanEvent): void;
  /** Returns a function that removes the listener. */
  subscribe(listener: () => void): () => void;
}

export function createScanStore(initial: ScanState = initialScanState): ScanStore {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    dispatch(event) {
      const next = reduceScan(state, event);
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
