// Wires `settings:get` and `settings:update` to the settings store.
// `settings:get` returns every setting; `settings:update` changes only the list
// sort, filter, type filter and theme. `src/main/ipc/settingsHandlers.ts` edits
// the roots and skip rules. It takes its Electron objects as arguments so a
// test can drive it without Electron.

import {
  IPC_CHANNELS,
  type ListFilter,
  type Settings,
  type SortOrder,
  type Theme,
  type UpdatableSettings,
} from '../../shared/types';
import { defaultSettings } from './defaultSettings';
import { LIST_FILTERS, SORT_ORDERS, isProjectTypeList, isTheme, type SettingsStore } from './settingsStore';

/** The part of `ipcMain` this module uses. */
export interface SettingsIpcMain {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown;
}

export interface SettingsIpcDeps {
  ipcMain: SettingsIpcMain;
  getStore(): Pick<SettingsStore, 'get' | 'update'>;
  /** Applies a saved theme to the app; `applyTheme` from `../theme` in the app. */
  applyTheme(theme: Theme): void;
}

const pickUpdatable = ({ sort, filter, typeFilter, theme }: Settings): UpdatableSettings => ({
  sort,
  filter,
  typeFilter,
  theme,
});

// These defaults do not depend on the home folder.
const DEFAULTS = pickUpdatable(defaultSettings('/'));

/**
 * Reads only `sort`, `filter`, `typeFilter` and `theme` from an untrusted
 * renderer payload. A field the payload leaves out is not returned; a field
 * with an unknown value falls back to its default. A `typeFilter` with any
 * unknown type counts as unknown.
 */
export function parseSettingsPatch(payload: unknown): Partial<UpdatableSettings> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return {};
  const raw = payload as Record<string, unknown>;
  const patch: Partial<UpdatableSettings> = {};
  if ('sort' in raw) {
    patch.sort = SORT_ORDERS.includes(raw.sort as SortOrder) ? (raw.sort as SortOrder) : DEFAULTS.sort;
  }
  if ('filter' in raw) {
    patch.filter = LIST_FILTERS.includes(raw.filter as ListFilter) ? (raw.filter as ListFilter) : DEFAULTS.filter;
  }
  if ('typeFilter' in raw) {
    patch.typeFilter = isProjectTypeList(raw.typeFilter) ? [...new Set(raw.typeFilter)] : [...DEFAULTS.typeFilter];
  }
  if ('theme' in raw) {
    patch.theme = isTheme(raw.theme) ? raw.theme : DEFAULTS.theme;
  }
  return patch;
}

export function registerSettingsIpc(deps: SettingsIpcDeps): void {
  deps.ipcMain.handle(IPC_CHANNELS.settingsGet, () => deps.getStore().get());

  deps.ipcMain.handle(IPC_CHANNELS.settingsUpdate, async (_event, payload) => {
    const patch = parseSettingsPatch(payload);
    const saved = await deps.getStore().update((current) => ({ ...current, ...patch }));
    // Apply only what reached `settings.json`, so the window never shows a
    // theme the next launch would not.
    if (patch.theme !== undefined) deps.applyTheme(saved.theme);
    return pickUpdatable(saved);
  });
}
