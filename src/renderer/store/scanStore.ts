// Renderer state for scans. `reduceScan` applies one `ScanEvent` from the main
// process, `reduceHostCounts` one `HostCountsMessage` and `reduceUpdatedDetails`
// one repo's details after an update; `createScanStore` wraps them so React can
// subscribe.

import {
  worktreeState,
  type HostCountsMessage,
  type RepoDetails,
  type RepoEntry,
  type ScanEvent,
  type WorktreeSummaryResult,
} from '../../shared/types';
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

// The app targets macOS only (docs/flow/prd.md), where `\` is a legal file name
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
  /**
   * The entries as of the last `scanFinished`; empty until one finishes. The
   * type filter reads only this, so its toggles change only when a scan ends
   * (ADR-0041 clause 6).
   */
  lastFinishedScanRepos: readonly RepoEntry[];
  /** The current or last scan's id; `null` before the first scan, or when main could not run one. */
  scanId: number | null;
  /**
   * The issue and pull request counts the current or last scan sent, keyed by
   * realpath. Each one's `remoteUrl` matches its entry's remote (ADR-0043
   * clause 10).
   */
  hostCounts: ReadonlyMap<string, HostCountsMessage>;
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
  lastFinishedScanRepos: [],
  scanId: null,
  hostCounts: new Map(),
};

/** The entries the list shows, in no set order. */
export function selectListedEntries(state: ScanState): RepoEntry[] {
  return [...state.entries.values()].filter((entry) => state.listed.has(entry.id));
}

function withEntry(map: ReadonlyMap<string, RepoEntry>, entry: RepoEntry): Map<string, RepoEntry> {
  return new Map(map).set(entry.id, entry);
}

function without<T>(map: ReadonlyMap<string, T>, id: string): Map<string, T> {
  const next = new Map(map);
  next.delete(id);
  return next;
}

/** The tooltip on a worktree row's 'Could not read' label when the scan ended without sending its summary. */
export const WORKTREE_SUMMARY_MISSING = 'The scan sent no summary for this worktree.';

/**
 * The summaries from the last result that still name a readable worktree in
 * `details`. A row keeps showing one until this scan's summary replaces it,
 * so a Refresh never puts a skeleton back (ADR-0019 clause 5).
 */
function keptSummaries(
  previous: RepoEntry['worktreeSummaries'],
  details: RepoDetails | undefined,
): RepoEntry['worktreeSummaries'] {
  if (previous === undefined || details === undefined) return undefined;
  const readable = new Set(details.worktrees.filter((w) => worktreeState(w) === 'ok').map((w) => w.path));
  const kept = new Map([...previous].filter(([path]) => readable.has(path)));
  return kept.size > 0 ? kept : undefined;
}

/** Replaces one listed entry with its git result. */
function settle(state: ScanState, id: string, patch: Pick<RepoEntry, 'status' | 'details' | 'error'>): ScanState {
  const current = state.entries.get(id);
  if (current === undefined) return state;
  const { details: _details, error: _error, worktreeSummaries, detailsStale: _stale, ...base } = current;
  const next: RepoEntry = { ...base, ...patch };
  const kept = keptSummaries(worktreeSummaries, patch.details);
  if (kept !== undefined) next.worktreeSummaries = kept;
  // An update reads a repo again after its counts arrived, and may find
  // another remote or fail.
  const counts = state.hostCounts.get(id);
  const hostCounts =
    counts === undefined || matchesRemote(counts, next) ? state.hostCounts : without(state.hostCounts, id);
  return { ...state, entries: withEntry(state.entries, next), hostCounts };
}

/** Whether `message` was requested for the remote `entry` has now. False for an entry with no details. */
function matchesRemote(message: HostCountsMessage, entry: RepoEntry | undefined): boolean {
  return entry?.details?.normalizedRemoteUrl === message.remoteUrl;
}

/** Keeps one repo's counts, unless they belong to another scan, a repo this scan didn't find or another remote. */
export function reduceHostCounts(state: ScanState, message: HostCountsMessage): ScanState {
  const { scanId, realpath } = message;
  if (scanId !== state.scanId || !state.seen.has(realpath)) return state;
  if (!matchesRemote(message, state.entries.get(realpath))) return state;
  return { ...state, hostCounts: new Map(state.hostCounts).set(realpath, message) };
}

/** Gives each readable worktree of a loaded entry with no summary an error, so no row loads forever. */
function endSummaries(entry: RepoEntry): RepoEntry {
  const worktrees = entry.details?.worktrees ?? [];
  const waiting = worktrees.filter((w) => worktreeState(w) === 'ok' && !entry.worktreeSummaries?.has(w.path));
  if (waiting.length === 0) return entry;
  const summaries = new Map(entry.worktreeSummaries);
  for (const worktree of waiting) summaries.set(worktree.path, { error: WORKTREE_SUMMARY_MISSING });
  return { ...entry, worktreeSummaries: summaries };
}

/**
 * Clears `detailsStale` on an entry this scan never settled. Main keeps no
 * worktree list for it after `scanFinished`, so no newer list can disagree
 * with the one the renderer shows.
 */
function endStale(entry: RepoEntry): RepoEntry {
  if (entry.detailsStale === undefined) return entry;
  const { detailsStale: _stale, ...rest } = entry;
  return rest;
}

export function reduceScan(state: ScanState, event: ScanEvent): ScanState {
  switch (event.type) {
    case 'scanStarted':
      // Keep the last scan's entries, root errors and folder errors on screen
      // until this scan finishes, so a Refresh doesn't blank the list.
      return {
        ...state,
        scanning: true,
        entries: new Map(
          [...state.entries].map(([id, entry]) => [
            id,
            entry.details === undefined ? entry : { ...entry, detailsStale: true as const },
          ]),
        ),
        seen: new Set(),
        seenRootErrors: new Set(),
        seenFolderErrors: new Set(),
        seenScanError: false,
        scanRoots: [...event.roots],
        discovering: true,
        scanId: event.scanId ?? null,
        hostCounts: new Map(),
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

    // A result from another scan, or for a repo this scan has not found, would
    // put details on screen that this scan did not read (ADR-0053 clause 9).
    case 'repoDetails':
      if (event.scanId !== state.scanId || !state.seen.has(event.id)) return state;
      return settle(state, event.id, { status: 'loaded', details: event.details });

    // Main always sets `scanId`; an error without one is gated on the
    // realpath alone.
    case 'repoError':
      if ((event.scanId !== undefined && event.scanId !== state.scanId) || !state.seen.has(event.id)) return state;
      return settle(state, event.id, { status: 'error', error: event.message });

    case 'worktreeSummary': {
      const entry = state.entries.get(event.repoId);
      // `index` names a worktree in the details this scan sent just before.
      const worktree = entry?.details?.worktrees[event.index];
      if (entry === undefined || worktree === undefined) return state;
      const result: WorktreeSummaryResult = 'summary' in event ? { summary: event.summary } : { error: event.error };
      const worktreeSummaries = new Map(entry.worktreeSummaries).set(worktree.path, result);
      return { ...state, entries: withEntry(state.entries, { ...entry, worktreeSummaries }) };
    }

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
      const entries = new Map(
        [...state.entries].filter(([id]) => state.seen.has(id)).map(([id, entry]) => [id, endStale(endSummaries(entry))]),
      );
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
        lastFinishedScanRepos: [...entries.values()],
        entries,
        rootErrors,
        folderErrors,
        finishedRoots: state.scanRoots,
        scanError: state.seenScanError ? state.scanError : null,
      };
    }
  }
}

/**
 * Shows the details main read again after an update (ADR-0009 clause 7). They
 * come from the update's IPC reply, not from a scan, so no scan id or
 * `repoFound` gates them. They apply to any entry the store still holds.
 */
export function reduceUpdatedDetails(state: ScanState, id: string, details: RepoDetails): ScanState {
  return settle(state, id, { status: 'loaded', details });
}

export interface ScanStore {
  getState(): ScanState;
  dispatch(event: ScanEvent): void;
  /** Applies `reduceUpdatedDetails`. */
  applyUpdatedDetails(id: string, details: RepoDetails): void;
  addHostCounts(message: HostCountsMessage): void;
  /** Returns a function that removes the listener. */
  subscribe(listener: () => void): () => void;
}

export function createScanStore(initial: ScanState = initialScanState): ScanStore {
  let state = initial;
  const listeners = new Set<() => void>();
  const update = (next: ScanState): void => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    getState: () => state,
    dispatch: (event) => update(reduceScan(state, event)),
    applyUpdatedDetails: (id, details) => update(reduceUpdatedDetails(state, id, details)),
    addHostCounts: (message) => update(reduceHostCounts(state, message)),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
