// Holds `settings.json` (ADR-0004). Defaults apply only when the file is
// absent or unreadable as settings. A saved file is used as written, so a
// user who removes every root gets no roots after relaunch, not ~/Coding.

import { mkdir } from 'node:fs/promises';
import type { ListFilter, Settings, SortOrder } from '../../shared/types';
import { defaultJsonFs, quarantine, readJson, writeJsonAtomic, type JsonFs } from './atomicJson';
import { defaultSettings } from './defaultSettings';
import { assertInsideUserData, resolveStorePaths, type StoreDirs } from './paths';
import { createWriteQueue } from './writeQueue';

export const SORT_ORDERS: readonly SortOrder[] = ['name', 'lastCommit'];
export const LIST_FILTERS: readonly ListFilter[] = ['all', 'changes'];

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

export function isSettings(value: unknown): value is Settings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    isStringArray(v.roots) &&
    isStringArray(v.ignorePatterns) &&
    isStringArray(v.skipList) &&
    SORT_ORDERS.includes(v.sort as SortOrder) &&
    LIST_FILTERS.includes(v.filter as ListFilter)
  );
}

/** How `load()` found the file. */
export type LoadSource = 'file' | 'defaults' | 'recovered';

export interface SettingsStore {
  readonly file: string;
  /** Reads the file. Call once before `get()`. */
  load(): Promise<{ settings: Settings; source: LoadSource; backupPath?: string }>;
  get(): Settings;
  /** Writes the whole object and resolves once it is on disk. */
  save(settings: Settings): Promise<void>;
}

export function createSettingsStore(dirs: StoreDirs, fs: JsonFs = defaultJsonFs): SettingsStore {
  const { userDataDir, settingsFile } = resolveStorePaths(dirs);
  const enqueue = createWriteQueue();
  let current: Settings | null = null;

  const copy = (settings: Settings): Settings => structuredClone(settings);

  return {
    file: settingsFile,

    async load() {
      const result = await readJson(settingsFile, fs);
      if (result.kind === 'ok' && isSettings(result.value)) {
        current = result.value;
        return { settings: copy(current), source: 'file' };
      }
      current = defaultSettings(dirs.homeDir);
      if (result.kind === 'missing') return { settings: copy(current), source: 'defaults' };
      // Valid JSON in the wrong shape is as unusable as broken JSON.
      const backupPath =
        result.kind === 'corrupt' ? result.backupPath : await quarantine(settingsFile, fs);
      return { settings: copy(current), source: 'recovered', backupPath };
    },

    get() {
      if (current === null) throw new Error('Settings not loaded; call load() first');
      return copy(current);
    },

    save(settings) {
      if (!isSettings(settings)) return Promise.reject(new Error('Invalid settings'));
      const next = copy(settings);
      return enqueue(async () => {
        assertInsideUserData(settingsFile, userDataDir);
        await mkdir(userDataDir, { recursive: true });
        await writeJsonAtomic(settingsFile, next, fs);
        current = next;
      });
    },
  };
}
