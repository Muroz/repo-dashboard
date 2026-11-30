// Renderer state for scans. `reduceScan` applies one `ScanEvent` from the
// main process; `createScanStore` wraps it so React can subscribe.

import type { RepoEntry, ScanEvent } from '../../shared/types';

export interface RootError {
  path: string;
  code: string;
  message: string;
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
  /** Roots the current or last scan walked, from `scanStarted`. */
  scanRoots: readonly string[];
  /**
   * Roots the last finished scan walked; `null` until a scan finishes. The
   * empty states read this, so a running scan never flips them early.
   */
  finishedRoots: readonly string[] | null;
}

export const initialScanState: ScanState = {
  scanning: false,
  entries: new Map(),
  rootErrors: {},
  seen: new Set(),
  seenRootErrors: new Set(),
  scanRoots: [],
  finishedRoots: null,
};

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
      // Keep the last scan's entries and root errors on screen until this
      // scan finishes, so a Refresh doesn't blank the list.
      return { ...state, scanning: true, seen: new Set(), seenRootErrors: new Set(), scanRoots: [...event.roots] };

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

    case 'repoGrouped': {
      const seen = new Set(state.seen);
      seen.delete(event.id);
      return { ...state, seen, entries: without(state.entries, event.id) };
    }

    case 'rootError':
      return {
        ...state,
        rootErrors: { ...state.rootErrors, [event.path]: { path: event.path, code: event.code, message: event.message } },
        seenRootErrors: new Set(state.seenRootErrors).add(event.path),
      };

    case 'dirError':
      return state;

    case 'scanFinished': {
      const entries = new Map([...state.entries].filter(([id]) => state.seen.has(id)));
      const rootErrors = Object.fromEntries(
        Object.entries(state.rootErrors).filter(([root]) => state.seenRootErrors.has(root)),
      );
      return { ...state, scanning: false, entries, rootErrors, finishedRoots: state.scanRoots };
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
