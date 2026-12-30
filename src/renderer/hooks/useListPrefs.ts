// The list preferences, loaded from `settings.json` on mount and saved on
// every change (ADR-0004 clause 1): the sort, the filter, the type filter and
// the folded sections. The screen updates at once; the save runs in the
// background. The folded sections go through their own settings calls and
// never through localStorage (ADR-0065 clause 3).

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ListPrefs, RepoDashboardApi } from '../../shared/types';
import { isProjectType } from '../selectors/repoList';

export const DEFAULT_LIST_PREFS: ListPrefs = { sort: 'name', filter: 'all', typeFilter: [] };

/**
 * Drops saved type values that are not a `ProjectType`, such as a type an
 * older or newer build wrote. A valid type stays even when no scanned repo has
 * it (ADR-0041 clause 7).
 */
function knownTypes(saved: unknown): ListPrefs['typeFilter'] {
  return Array.isArray(saved) ? saved.filter(isProjectType) : [];
}

export interface ListPrefsState {
  prefs: ListPrefs;
  updatePrefs(patch: Partial<ListPrefs>): void;
  /**
   * The folded section keys, each a group id or `UNGROUPED_FOLD_KEY`. `null`
   * until the stored keys arrive or the user sets new ones; `[]` if the stored
   * keys can't be read.
   */
  foldedSections: readonly string[] | null;
  /**
   * Shows `keys` at once and saves the change in one `setFoldedSections` call.
   * The hook compares `keys` with the set on screen and applies only the
   * changed keys to the stored set. This way a set built before the stored one
   * arrived never overwrites it. Until a read of the stored set succeeds, the
   * hook holds the changes. If the last read failed, it reads again at once,
   * and also on a timer while changes wait. Once a read succeeds, it saves the
   * stored set with the changes applied. A refused or failed save is only
   * logged; the screen keeps `keys`.
   */
  setFoldedSections(keys: readonly string[]): void;
}

type FoldApi = Pick<RepoDashboardApi, 'getFoldedSections' | 'setFoldedSections'>;

interface FoldState {
  api: FoldApi;
  status: 'idle' | 'loading' | 'loaded' | 'failed';
  /** The set last read or written; `null` until a read succeeds. */
  stored: readonly string[] | null;
  /** Folds made before a read succeeded: key to folded. The last change per key wins. */
  pending: Map<string, boolean>;
  /** The set on screen, which the next `keys` is compared with. */
  shown: readonly string[] | null;
  /** Failed reads so far, which set the next retry's delay. */
  failures: number;
  /** The timer of the next retry, set only while folds wait on a failed read. */
  retry: ReturnType<typeof setTimeout> | null;
  /** False after the hook unmounts or gets a new `api`, so no new retry starts. */
  live: boolean;
}

function newFoldState(api: FoldApi): FoldState {
  return { api, status: 'idle', stored: null, pending: new Map(), shown: null, failures: 0, retry: null, live: true };
}

/** The first retry waits this long; each later one waits twice as long as the last, up to the cap. */
export const FOLD_READ_RETRY_MS = 1000;
export const FOLD_READ_RETRY_MAX_MS = 30_000;

function stopRetry(state: FoldState): void {
  if (state.retry !== null) clearTimeout(state.retry);
  state.retry = null;
}

/** `stored` with each pending change applied, stored keys first in their order. */
function applyChanges(stored: readonly string[], changes: ReadonlyMap<string, boolean>): string[] {
  const kept = stored.filter((key) => changes.get(key) !== false);
  const added = [...changes].filter(([key, folded]) => folded && !kept.includes(key)).map(([key]) => key);
  return [...kept, ...added];
}

export function useListPrefs(
  api: Pick<RepoDashboardApi, 'getListPrefs' | 'updateListPrefs' | 'getFoldedSections' | 'setFoldedSections'>,
): ListPrefsState {
  const [prefs, setPrefs] = useState<ListPrefs>(DEFAULT_LIST_PREFS);
  // Fields the user changes before the saved values arrive win over the saved
  // ones. The fields they haven't touched still come from settings.
  const userPatch = useRef<Partial<ListPrefs>>({});
  const [foldedSections, setFolded] = useState<readonly string[] | null>(null);
  const fold = useRef<FoldState>(newFoldState(api));

  const show = useCallback((keys: readonly string[]) => {
    fold.current.shown = keys;
    setFolded(keys);
  }, []);

  // Each write sets `stored` before it sends, so the next fold builds on it
  // even while this write runs. The calls need no queue of their own: the main
  // process passes them to the settings store's write queue in the order they
  // arrive.
  const write = useCallback((state: FoldState, keys: readonly string[]) => {
    state.stored = keys;
    state.api.setFoldedSections([...keys]).then(
      (result) => {
        if (!result.ok) console.error('Could not save the folded sections', result.error);
      },
      (error: unknown) => console.error('Could not save the folded sections', error),
    );
  }, []);

  // Starts a read of the stored set unless one is running or has succeeded.
  // On success it shows and, if the user folded meanwhile, saves the stored set
  // with those folds applied. A failure leaves the folds pending for the next
  // try, and while folds are pending a timer reads again with a doubling delay.
  // A read that ends after an unmount still saves pending folds, since they
  // are the user's; React drops the screen update.
  const ensureLoaded = useCallback(function load() {
    const state = fold.current;
    if (state.status === 'loading' || state.status === 'loaded') return;
    stopRetry(state);
    state.status = 'loading';
    state.api.getFoldedSections().then(
      (saved) => {
        // The hook got a new `api` while this read ran.
        if (fold.current !== state) return;
        state.status = 'loaded';
        if (state.pending.size === 0) {
          state.stored = saved;
          show(saved);
          return;
        }
        const merged = applyChanges(saved, state.pending);
        state.pending.clear();
        show(merged);
        write(state, merged);
      },
      (error: unknown) => {
        console.error('Could not read the folded sections', error);
        if (fold.current !== state) return;
        state.status = 'failed';
        state.failures += 1;
        if (state.shown === null) show([]);
        if (state.live && state.pending.size > 0) {
          const delay = Math.min(FOLD_READ_RETRY_MS * 2 ** (state.failures - 1), FOLD_READ_RETRY_MAX_MS);
          state.retry = setTimeout(load, delay);
        }
      },
    );
  }, [show, write]);

  useEffect(() => {
    if (fold.current.api !== api) {
      fold.current = newFoldState(api);
      setFolded(null);
    }
    const state = fold.current;
    state.live = true;
    ensureLoaded();
    let live = true;
    api.getListPrefs().then(
      (saved) => {
        if (live) setPrefs({ ...saved, typeFilter: knownTypes(saved.typeFilter), ...userPatch.current });
      },
      (error: unknown) => console.error('Could not read the list sort and filter', error),
    );
    return () => {
      live = false;
      state.live = false;
      stopRetry(state);
    };
  }, [api, ensureLoaded]);

  const updatePrefs = useCallback(
    (patch: Partial<ListPrefs>) => {
      userPatch.current = { ...userPatch.current, ...patch };
      setPrefs((current) => ({ ...current, ...patch }));
      api.updateListPrefs(patch).catch((error: unknown) => {
        console.error('Could not save the list sort and filter', error);
      });
    },
    [api],
  );

  const setFoldedSections = useCallback(
    (keys: readonly string[]) => {
      const state = fold.current;
      const before = new Set(state.shown ?? []);
      const after = new Set(keys);
      const changes = new Map<string, boolean>();
      for (const key of after) if (!before.has(key)) changes.set(key, true);
      for (const key of before) if (!after.has(key)) changes.set(key, false);
      show(keys);
      if (state.status === 'loaded') {
        write(state, applyChanges(state.stored ?? [], changes));
        return;
      }
      for (const [key, folded] of changes) state.pending.set(key, folded);
      ensureLoaded();
    },
    [show, write, ensureLoaded],
  );

  return { prefs, updatePrefs, foldedSections, setFoldedSections };
}
