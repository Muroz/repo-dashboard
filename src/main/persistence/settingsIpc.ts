// Wires `settings:get` and `settings:update` to the settings store. The
// renderer can read and change only the list sort and filter here, never the
// roots or skip rules. It takes its Electron objects as arguments so a test
// can drive it without Electron.

import { IPC_CHANNELS, type ListFilter, type ListPrefs, type Settings, type SortOrder } from '../../shared/types';
import { defaultSettings } from './defaultSettings';
import { LIST_FILTERS, SORT_ORDERS, type SettingsStore } from './settingsStore';

/** The part of `ipcMain` this module uses. */
export interface SettingsIpcMain {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown;
}

export interface SettingsIpcDeps {
  ipcMain: SettingsIpcMain;
  getStore(): Pick<SettingsStore, 'get' | 'save'>;
}

const pickListPrefs = ({ sort, filter }: Settings): ListPrefs => ({ sort, filter });

// The list defaults do not depend on the home folder.
const DEFAULT_LIST_PREFS = pickListPrefs(defaultSettings('/'));

/**
 * Reads only `sort` and `filter` from an untrusted renderer payload. A field
 * the payload leaves out is not returned; a field with an unknown value falls
 * back to its default.
 */
export function parseListPrefsPatch(payload: unknown): Partial<ListPrefs> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return {};
  const raw = payload as Record<string, unknown>;
  const patch: Partial<ListPrefs> = {};
  if ('sort' in raw) {
    patch.sort = SORT_ORDERS.includes(raw.sort as SortOrder) ? (raw.sort as SortOrder) : DEFAULT_LIST_PREFS.sort;
  }
  if ('filter' in raw) {
    patch.filter = LIST_FILTERS.includes(raw.filter as ListFilter)
      ? (raw.filter as ListFilter)
      : DEFAULT_LIST_PREFS.filter;
  }
  return patch;
}

export function registerSettingsIpc(deps: SettingsIpcDeps): void {
  // The store updates its in-memory copy only after the write lands. Without
  // this chain, a second update that arrives during the first write would read
  // the old settings and undo the first change.
  let last: Promise<unknown> = Promise.resolve();

  deps.ipcMain.handle(IPC_CHANNELS.settingsGet, () => pickListPrefs(deps.getStore().get()));

  deps.ipcMain.handle(IPC_CHANNELS.settingsUpdate, (_event, payload) => {
    const patch = parseListPrefsPatch(payload);
    const run = last.then(async () => {
      const store = deps.getStore();
      const next = { ...store.get(), ...patch };
      await store.save(next);
      return pickListPrefs(next);
    });
    last = run.catch(() => undefined);
    return run;
  });
}
