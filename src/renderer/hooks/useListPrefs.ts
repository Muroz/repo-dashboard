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
   * Shows `keys` at once and saves them in one `setFoldedSections` call. A
   * refused or failed save is only logged; the screen keeps `keys`. Until a
   * read of the stored keys succeeds, it only logs and saves nothing, since
   * `keys` were built without the stored ones and would overwrite them.
   */
  setFoldedSections(keys: readonly string[]): void;
}

export function useListPrefs(
  api: Pick<RepoDashboardApi, 'getListPrefs' | 'updateListPrefs' | 'getFoldedSections' | 'setFoldedSections'>,
): ListPrefsState {
  const [prefs, setPrefs] = useState<ListPrefs>(DEFAULT_LIST_PREFS);
  // Fields the user changes before the saved values arrive win over the saved
  // ones. The fields they haven't touched still come from settings.
  const userPatch = useRef<Partial<ListPrefs>>({});
  const [foldedSections, setFolded] = useState<readonly string[] | null>(null);
  // Likewise, a fold the user makes before the stored keys arrive wins.
  const foldTouched = useRef(false);
  const foldRead = useRef(false);

  useEffect(() => {
    let mounted = true;
    api.getListPrefs().then(
      (saved) => {
        if (mounted) setPrefs({ ...saved, typeFilter: knownTypes(saved.typeFilter), ...userPatch.current });
      },
      (error: unknown) => console.error('Could not read the list sort and filter', error),
    );
    api.getFoldedSections().then(
      (saved) => {
        if (!mounted) return;
        foldRead.current = true;
        if (!foldTouched.current) setFolded(saved);
      },
      (error: unknown) => {
        console.error('Could not read the folded sections', error);
        if (mounted) setFolded((current) => current ?? []);
      },
    );
    return () => {
      mounted = false;
    };
  }, [api]);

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
      foldTouched.current = true;
      setFolded(keys);
      if (!foldRead.current) {
        console.error('Not saving the folded sections: the stored ones have not been read');
        return;
      }
      api.setFoldedSections([...keys]).then(
        (result) => {
          if (!result.ok) console.error('Could not save the folded sections', result.error);
        },
        (error: unknown) => console.error('Could not save the folded sections', error),
      );
    },
    [api],
  );

  return { prefs, updatePrefs, foldedSections, setFoldedSections };
}
