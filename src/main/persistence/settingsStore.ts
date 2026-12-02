// Holds `settings.json` (ADR-0004). Defaults fill any field the file leaves
// out. A missing file, or one with a bad value, gets the defaults for every
// field. On first launch, when `settings.json` is missing, `load()` writes the
// defaults to it. A saved field is used as written, apart from dropping
// repeated list items, so a user who removes every root gets no roots after
// relaunch, not ~/Coding.

import { mkdir } from 'node:fs/promises';
import {
  ALL_PROJECT_TYPES,
  THEMES,
  type ListFilter,
  type ProjectType,
  type Settings,
  type SortOrder,
  type Theme,
} from '../../shared/types';
import { defaultJsonFs, quarantine, readJson, writeJsonAtomic, type JsonFs } from './atomicJson';
import { DEFAULT_SKIP_LIST, defaultSettings } from './defaultSettings';
import { assertInsideUserData, resolveStorePaths, type StoreDirs } from './paths';
import { createWriteQueue } from './writeQueue';

export { DEFAULT_SKIP_LIST };

export const SORT_ORDERS: readonly SortOrder[] = ['name', 'lastCommit'];
export const LIST_FILTERS: readonly ListFilter[] = ['all', 'changes'];

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

export const isProjectTypeList = (value: unknown): value is ProjectType[] =>
  Array.isArray(value) && value.every((item) => ALL_PROJECT_TYPES.includes(item as ProjectType));

export const isTheme = (value: unknown): value is Theme => THEMES.includes(value as Theme);

const FIELD_CHECKS: { [K in keyof Settings]: (value: unknown) => boolean } = {
  roots: isStringArray,
  ignorePatterns: isStringArray,
  skipList: isStringArray,
  sort: (value) => SORT_ORDERS.includes(value as SortOrder),
  filter: (value) => LIST_FILTERS.includes(value as ListFilter),
  typeFilter: isProjectTypeList,
  fetchOnRefresh: (value) => typeof value === 'boolean',
  allowFastForward: (value) => typeof value === 'boolean',
  showHostCounts: (value) => typeof value === 'boolean',
  theme: isTheme,
};

// Fields where a bad value takes the default instead of making the whole file
// unusable. A wrong theme only changes colours, so it should not cost the user
// their roots (ADR-0017 clause 8). A bad `showHostCounts` takes its default,
// off, so it can never turn network requests on (ADR-0043 clause 1).
const LENIENT_FIELDS: ReadonlySet<keyof Settings> = new Set(['theme', 'showHostCounts']);

const FIELDS = Object.keys(FIELD_CHECKS) as (keyof Settings)[];

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function isSettings(value: unknown): value is Settings {
  return isPlainObject(value) && FIELDS.every((field) => FIELD_CHECKS[field](value[field]));
}

/**
 * Reads settings from parsed file contents. A missing field takes its default,
 * so a file from an older version still loads. A bad `theme` or
 * `showHostCounts` also takes its default. A bad value in any other field makes the whole file unusable and
 * returns `null`. Unknown fields are dropped.
 */
export function settingsFromFile(value: unknown, defaults: Settings): Settings | null {
  if (!isPlainObject(value)) return null;
  const merged: Record<string, unknown> = {};
  for (const field of FIELDS) {
    if (!(field in value)) merged[field] = defaults[field];
    else if (FIELD_CHECKS[field](value[field])) merged[field] = value[field];
    else if (LENIENT_FIELDS.has(field)) merged[field] = defaults[field];
    else return null;
  }
  // A hand-edited file can repeat an item; the UI keys list rows by value.
  for (const field of ['roots', 'ignorePatterns', 'skipList', 'typeFilter'] as const) {
    merged[field] = [...new Set(merged[field] as string[])];
  }
  return merged as unknown as Settings;
}

/** How `load()` found the file. */
export type LoadSource = 'file' | 'defaults' | 'recovered';

/**
 * The most items an add may leave in a settings list. The renderer is
 * untrusted, so main caps what it may save (ADR-0030).
 */
export const SETTINGS_LIST_CAP = 200;

/** Rejects an add that would take a settings list past `SETTINGS_LIST_CAP`. */
export class SettingsListCapError extends Error {
  constructor() {
    super(`A settings list holds at most ${SETTINGS_LIST_CAP} items`);
    this.name = 'SettingsListCapError';
  }
}

// Runs inside the queued update, so it sees the list as it stands when the
// write runs. A check before queuing would let two adds that arrive together
// both pass (ADR-0030 clause 1).
const withItem = (list: readonly string[], item: string): string[] => {
  if (list.includes(item)) return [...list];
  if (list.length >= SETTINGS_LIST_CAP) throw new SettingsListCapError();
  return [...list, item];
};
const withoutItem = (list: readonly string[], item: string): string[] => list.filter((entry) => entry !== item);

export interface SettingsStore {
  readonly file: string;
  /** Reads the file. Call once before `get()`. */
  load(): Promise<{ settings: Settings; source: LoadSource; backupPath?: string }>;
  get(): Settings;
  /** Writes the whole object and resolves once it is on disk. */
  save(settings: Settings): Promise<void>;
  /**
   * Applies `change` to the settings as they are once every earlier write has
   * landed, so two edits that arrive together both survive. Writes nothing when
   * the result equals the current settings. Resolves to the new settings.
   */
  update(change: (current: Settings) => Settings): Promise<Settings>;
  /**
   * Adds `root` exactly as given. A root already in the list, by exact string,
   * changes nothing. This and the other `add` methods reject with
   * `SettingsListCapError`, and write nothing, when the list is already full.
   */
  addRoot(root: string): Promise<Settings>;
  removeRoot(root: string): Promise<Settings>;
  setIgnorePatterns(patterns: readonly string[]): Promise<Settings>;
  addIgnorePattern(pattern: string): Promise<Settings>;
  removeIgnorePattern(pattern: string): Promise<Settings>;
  setSkipList(entries: readonly string[]): Promise<Settings>;
  addSkipEntry(entry: string): Promise<Settings>;
  removeSkipEntry(entry: string): Promise<Settings>;
  /** Restores `DEFAULT_SKIP_LIST`. */
  resetSkipList(): Promise<Settings>;
  setFetchOnRefresh(on: boolean): Promise<Settings>;
  setAllowFastForward(on: boolean): Promise<Settings>;
  setShowHostCounts(on: boolean): Promise<Settings>;
}

export function createSettingsStore(dirs: StoreDirs, fs: JsonFs = defaultJsonFs): SettingsStore {
  const { userDataDir, settingsFile } = resolveStorePaths(dirs);
  const enqueue = createWriteQueue();
  let current: Settings | null = null;

  const copy = (settings: Settings): Settings => structuredClone(settings);

  const loaded = (): Settings => {
    if (current === null) throw new Error('Settings not loaded; call load() first');
    return current;
  };

  const write = async (next: Settings): Promise<void> => {
    assertInsideUserData(settingsFile, userDataDir);
    await mkdir(userDataDir, { recursive: true });
    await writeJsonAtomic(settingsFile, next, fs);
    current = next;
  };

  const update: SettingsStore['update'] = (change) =>
    enqueue(async () => {
      const before = loaded();
      const next = change(copy(before));
      if (!isSettings(next)) throw new Error('Invalid settings');
      if (JSON.stringify(next) !== JSON.stringify(before)) await write(copy(next));
      return copy(loaded());
    });

  return {
    file: settingsFile,

    async load() {
      const defaults = defaultSettings(dirs.homeDir);
      const result = await readJson(settingsFile, fs);
      const fromFile = result.kind === 'ok' ? settingsFromFile(result.value, defaults) : null;
      if (fromFile !== null) {
        current = fromFile;
        return { settings: copy(current), source: 'file' };
      }
      current = defaults;
      if (result.kind === 'missing') {
        // First launch: save the defaults, so the default root stays put even
        // if the home folder changes later (requirement R-8 in `docs/prd.md`).
        // The app never creates the root folder itself. A failed save still
        // lets the app run on the defaults; the next edit tries again.
        try {
          await enqueue(() => write(copy(defaults)));
        } catch (error) {
          console.warn('Could not save the default settings', error);
        }
        return { settings: copy(current), source: 'defaults' };
      }
      // Valid JSON in the wrong shape is as unusable as broken JSON.
      const backupPath =
        result.kind === 'corrupt' ? result.backupPath : await quarantine(settingsFile, fs);
      return { settings: copy(current), source: 'recovered', backupPath };
    },

    get() {
      return copy(loaded());
    },

    save(settings) {
      if (!isSettings(settings)) return Promise.reject(new Error('Invalid settings'));
      const next = copy(settings);
      return enqueue(() => write(next));
    },

    update,
    addRoot: (root) => update((s) => ({ ...s, roots: withItem(s.roots, root) })),
    removeRoot: (root) => update((s) => ({ ...s, roots: withoutItem(s.roots, root) })),
    setIgnorePatterns: (patterns) => update((s) => ({ ...s, ignorePatterns: [...new Set(patterns)] })),
    addIgnorePattern: (pattern) => update((s) => ({ ...s, ignorePatterns: withItem(s.ignorePatterns, pattern) })),
    removeIgnorePattern: (pattern) =>
      update((s) => ({ ...s, ignorePatterns: withoutItem(s.ignorePatterns, pattern) })),
    setSkipList: (entries) => update((s) => ({ ...s, skipList: [...new Set(entries)] })),
    addSkipEntry: (entry) => update((s) => ({ ...s, skipList: withItem(s.skipList, entry) })),
    removeSkipEntry: (entry) => update((s) => ({ ...s, skipList: withoutItem(s.skipList, entry) })),
    resetSkipList: () => update((s) => ({ ...s, skipList: [...DEFAULT_SKIP_LIST] })),
    setFetchOnRefresh: (on) => update((s) => ({ ...s, fetchOnRefresh: on })),
    setAllowFastForward: (on) => update((s) => ({ ...s, allowFastForward: on })),
    setShowHostCounts: (on) => update((s) => ({ ...s, showHostCounts: on })),
  };
}
