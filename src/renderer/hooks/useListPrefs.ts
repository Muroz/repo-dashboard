// The list sort, filter and type filter, loaded from `settings.json` on mount and saved on
// every change (ADR-0004 clause 1). The screen updates at once; the save runs
// in the background.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ListPrefs, RepoDashboardApi } from '../../shared/types';

export const DEFAULT_LIST_PREFS: ListPrefs = { sort: 'name', filter: 'all', typeFilter: [] };

export function useListPrefs(
  api: Pick<RepoDashboardApi, 'getListPrefs' | 'updateListPrefs'>,
): [ListPrefs, (patch: Partial<ListPrefs>) => void] {
  const [prefs, setPrefs] = useState<ListPrefs>(DEFAULT_LIST_PREFS);
  // Fields the user changes before the saved values arrive win over the saved
  // ones. The fields they haven't touched still come from settings.
  const userPatch = useRef<Partial<ListPrefs>>({});

  useEffect(() => {
    let mounted = true;
    api.getListPrefs().then(
      (saved) => {
        if (mounted) setPrefs({ ...saved, ...userPatch.current });
      },
      (error: unknown) => console.error('Could not read the list sort and filter', error),
    );
    return () => {
      mounted = false;
    };
  }, [api]);

  const update = useCallback(
    (patch: Partial<ListPrefs>) => {
      userPatch.current = { ...userPatch.current, ...patch };
      setPrefs((current) => ({ ...current, ...patch }));
      api.updateListPrefs(patch).catch((error: unknown) => {
        console.error('Could not save the list sort and filter', error);
      });
    },
    [api],
  );

  return [prefs, update];
}
