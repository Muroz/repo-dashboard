// Holds `settings.json` (ADR-0004). Defaults fill any field the file leaves
// out. A missing file, or one with a bad value, gets the defaults for every
// field. On first launch, when `settings.json` is missing, `load()` writes the
// defaults to it. A saved field is used as written, apart from dropping
// repeated list items and bad plugin entries, so a user who removes every root
// gets no roots after relaunch, not ~/Coding.
//
// The same file holds repo groups and their members (ADR-0040 clause 1). They
// stay out of `Settings`, so `settings:get` never sends stored realpaths and
// URLs to the renderer. Each group, and Ungrouped, shows as one section of the
// repo list, and you can fold any section. The order of the `groups` array is
// the section order (ADR-0065 clause 1). The file also holds `foldedSections`
// next to the list preferences (ADR-0065 clause 3). It lists one key per
// folded section: the group's id, or `UNGROUPED_FOLD_KEY` for Ungrouped. Every
// group or fold change runs in the same write queue as the settings edits and
// writes the whole file once.
//
// A repo move, a bulk move, a new group and a deletion each return a change
// token. The store keeps, in memory only, the groups, members and folded keys
// from just before the newest such change, so `undoGroupChange` can put them
// back for `GROUP_UNDO_MS` (ADR-0065 clauses 5 to 8).

import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  ALL_PROJECT_TYPES,
  MAX_GROUPS,
  MAX_GROUP_NAME_LENGTH,
  PLUGIN_KINDS,
  THEMES,
  UNGROUPED_FOLD_KEY,
  type GroupChangeResult,
  type GroupDirection,
  type GroupMember,
  type GroupResult,
  type ListFilter,
  type MoveGroupResult,
  type PluginApprovedHashes,
  type PluginKind,
  type PluginRecord,
  type PluginResult,
  type PluginSettingValue,
  type PluginSettingValues,
  type ProjectType,
  type ProtocolVersion,
  type RepoGroup,
  type Settings,
  type SortOrder,
  type Theme,
  type UndoGroupChangeResult,
} from '../../shared/types';
import { normalizeRemoteUrl, stripCredentials } from '../git/remoteUrl';
import { placeRecords, type ReconcileScan } from '../notes/reconcile';
import { defaultJsonFs, quarantine, readJson, writeJsonAtomic, type JsonFs } from './atomicJson';
import { DEFAULT_SKIP_LIST, defaultSettings } from './defaultSettings';
import { assertInsideUserData, resolveStorePaths, type StoreDirs } from './paths';
import { createWriteQueue } from './writeQueue';

export { DEFAULT_SKIP_LIST, UNGROUPED_FOLD_KEY };

export const SORT_ORDERS: readonly SortOrder[] = ['name', 'lastCommit'];
export const LIST_FILTERS: readonly ListFilter[] = ['all', 'changes'];

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

export const isProjectTypeList = (value: unknown): value is ProjectType[] =>
  Array.isArray(value) && value.every((item) => ALL_PROJECT_TYPES.includes(item as ProjectType));

export const isTheme = (value: unknown): value is Theme => THEMES.includes(value as Theme);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPluginPath = (value: unknown): value is string => typeof value === 'string' && isAbsolute(value);

const isPluginKind = (value: unknown): value is PluginKind => PLUGIN_KINDS.includes(value as PluginKind);

const isApprovedHashes = (value: unknown): value is PluginApprovedHashes =>
  isPlainObject(value) &&
  typeof value.command === 'string' &&
  (value.manifest === undefined || typeof value.manifest === 'string');

const isSettingValue = (value: unknown): value is PluginSettingValue =>
  typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));

const isSettingValues = (value: unknown): value is PluginSettingValues =>
  isPlainObject(value) && Object.values(value).every(isSettingValue);

const isPluginRecord = (value: unknown): value is PluginRecord =>
  isPlainObject(value) &&
  isPluginPath(value.path) &&
  isPluginKind(value.kind) &&
  typeof value.enabled === 'boolean' &&
  (value.approvedHashes === null ? value.enabled === false : isApprovedHashes(value.approvedHashes)) &&
  (value.protocolVersion === undefined || value.protocolVersion === 0 || value.protocolVersion === 1) &&
  (value.settings === undefined || isSettingValues(value.settings));

/**
 * The protocol version a stored plugin was approved with. A record without
 * the field reads as 0, because every record stored before the field existed
 * is a version 0 plugin.
 */
export const pluginProtocolVersion = (record: PluginRecord): ProtocolVersion => record.protocolVersion ?? 0;

/**
 * The plugin settings values in parsed file contents. Every key stays, even
 * one the plugin no longer declares (ADR-0049 clause 12); only a value that is
 * not a string, boolean or finite number is dropped.
 */
const settingValuesFromFile = (value: unknown): PluginSettingValues | undefined => {
  if (!isPlainObject(value)) return undefined;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]): [string, PluginSettingValue][] =>
      isSettingValue(entry) ? [[key, entry]] : [],
    ),
  );
};

const isPluginList = (value: unknown): value is PluginRecord[] =>
  Array.isArray(value) &&
  value.every(isPluginRecord) &&
  new Set(value.map((plugin: PluginRecord) => plugin.path)).size === value.length;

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
  plugins: isPluginList,
};

// Fields where a bad value takes the default instead of making the whole file
// unusable. A wrong theme only changes colours, so it should not cost the user
// their roots (ADR-0017 clause 8). A bad `showHostCounts` takes its default,
// off, so it can never turn network requests on (ADR-0043 clause 1).
const LENIENT_FIELDS: ReadonlySet<keyof Settings> = new Set(['theme', 'showHostCounts']);

const FIELDS = Object.keys(FIELD_CHECKS) as (keyof Settings)[];

export function isSettings(value: unknown): value is Settings {
  return isPlainObject(value) && FIELDS.every((field) => FIELD_CHECKS[field](value[field]));
}

/**
 * Reads the `plugins` list from parsed file contents. A missing or non-list
 * value loads as `[]`. An entry with a missing or relative path, an unknown
 * kind or a non-boolean `enabled` is dropped, as is a second entry for the
 * same path, and the other entries stay. An entry whose `approvedHashes` is
 * `null` or malformed loads as `null` with `enabled: false`, so the plugin
 * must pass review again before it runs (ADR-0047 clause 7). A
 * `protocolVersion` of 1 stays; any other value, or none, is left out, so the
 * record reads as version 0 and the runner refuses a plugin whose `describe`
 * declares another version (ADR-0055 clause 11). A `settings`
 * object keeps every key whose value is a string, boolean or finite number.
 * Unknown keys are dropped.
 */
export function pluginsFromFile(value: unknown): PluginRecord[] {
  if (!Array.isArray(value)) return [];
  const plugins: PluginRecord[] = [];
  const paths = new Set<string>();
  for (const entry of value) {
    if (!isPlainObject(entry)) continue;
    const { path, kind, enabled, approvedHashes } = entry;
    if (!isPluginPath(path) || !isPluginKind(kind) || typeof enabled !== 'boolean' || paths.has(path)) continue;
    paths.add(path);
    let record: PluginRecord;
    if (isApprovedHashes(approvedHashes)) {
      const { command, manifest } = approvedHashes;
      const hashes = manifest === undefined ? { command } : { command, manifest };
      record = { path, kind, enabled, approvedHashes: hashes };
    } else {
      record = { path, kind, enabled: false, approvedHashes: null };
    }
    if (entry.protocolVersion === 1) record.protocolVersion = 1;
    const settings = settingValuesFromFile(entry.settings);
    plugins.push(settings === undefined ? record : { ...record, settings });
  }
  return plugins;
}

/**
 * Reads settings from parsed file contents. A missing field takes its default,
 * so a file from an older version still loads. A bad `theme` or
 * `showHostCounts` also takes its default. `pluginsFromFile` reads `plugins`
 * and drops only its bad entries. A bad value in any other field makes the
 * whole file unusable and returns `null`. Unknown fields are dropped.
 */
export function settingsFromFile(value: unknown, defaults: Settings): Settings | null {
  if (!isPlainObject(value)) return null;
  const merged: Record<string, unknown> = {};
  for (const field of FIELDS) {
    if (field === 'plugins') merged[field] = pluginsFromFile(value[field]);
    else if (!(field in value)) merged[field] = defaults[field];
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

/** The groups and members `settings.json` holds next to the settings. */
export interface GroupState {
  groups: RepoGroup[];
  groupMembers: GroupMember[];
}

const emptyGroupState = (): GroupState => ({ groups: [], groupMembers: [] });

const listField = (file: Record<string, unknown>, key: string): unknown[] => {
  const value = file[key];
  return Array.isArray(value) ? value : [];
};

/**
 * Reads groups and members from parsed file contents. A missing or non-list
 * key loads as `[]`. An entry with a missing or wrong-typed field is dropped,
 * as is a repeated group id or a second record for the same realpath, so a
 * hand-edited file can't give a repo two groups (ADR-0040 clause 4).
 */
export function groupStateFromFile(value: unknown): GroupState {
  if (!isPlainObject(value)) return emptyGroupState();
  const groups: RepoGroup[] = [];
  const ids = new Set<string>();
  for (const entry of listField(value, 'groups')) {
    if (!isPlainObject(entry)) continue;
    const { id, name } = entry;
    if (typeof id !== 'string' || typeof name !== 'string' || ids.has(id)) continue;
    ids.add(id);
    groups.push({ id, name });
  }
  const groupMembers: GroupMember[] = [];
  const realpaths = new Set<string>();
  for (const entry of listField(value, 'groupMembers')) {
    if (!isPlainObject(entry)) continue;
    const { realpath, originUrl, groupId } = entry;
    if (typeof realpath !== 'string' || typeof groupId !== 'string' || realpaths.has(realpath)) continue;
    if (typeof originUrl !== 'string' && originUrl !== null) continue;
    realpaths.add(realpath);
    groupMembers.push({ realpath, originUrl, groupId });
  }
  return { groups, groupMembers };
}

/**
 * Reads the folded section keys from parsed file contents. Anything but a
 * list of strings loads as `[]`. Repeated keys are dropped. Keys that name no
 * stored group stay; the section builder ignores them (ADR-0065 clause 9).
 */
export function foldedSectionsFromFile(value: unknown): string[] {
  if (!isPlainObject(value) || !isStringArray(value.foldedSections)) return [];
  return [...new Set(value.foldedSections)];
}

type NameCheck = { ok: true; name: string } | { ok: false; error: 'invalid-name' | 'duplicate-name' };

/** Trims `input` and checks it against every group except `exceptId`. */
function checkGroupName(input: string, groups: readonly RepoGroup[], exceptId?: string): NameCheck {
  const name = input.trim();
  if (name.length === 0 || name.length > MAX_GROUP_NAME_LENGTH) return { ok: false, error: 'invalid-name' };
  const lower = name.toLowerCase();
  if (groups.some((group) => group.id !== exceptId && group.name.toLowerCase() === lower)) {
    return { ok: false, error: 'duplicate-name' };
  }
  return { ok: true, name };
}

type NewGroupCheck = { ok: true; name: string } | { ok: false; error: 'invalid-name' | 'duplicate-name' | 'limit' };

/** The checks `createGroup` and `createGroupWithMembers` share. */
function checkNewGroup(input: string, groups: readonly RepoGroup[]): NewGroupCheck {
  const check = checkGroupName(input, groups);
  if (!check.ok) return check;
  if (groups.length >= MAX_GROUPS) return { ok: false, error: 'limit' };
  return check;
}

/** A repo to place in a group. `originUrl` follows the `moveRepo` rules. */
export interface RepoRef {
  realpath: string;
  originUrl: string | null | undefined;
}

/**
 * `members` with each repo in `refs` moved to `groupId`, or out of every
 * group for `null`. Each repo keeps at most one record (ADR-0040 clause 4).
 * An `undefined` URL keeps the URL already stored for that realpath, since
 * the stored URL is what lets the record follow the repo if its realpath
 * changes (ADR-0040 clause 6).
 */
function placeMembers(members: readonly GroupMember[], refs: readonly RepoRef[], groupId: string | null): GroupMember[] {
  let next = [...members];
  for (const { realpath, originUrl } of refs) {
    const stored = next.find((member) => member.realpath === realpath)?.originUrl ?? null;
    next = next.filter((member) => member.realpath !== realpath);
    if (groupId !== null) next.push({ realpath, originUrl: originUrl === undefined ? stored : originUrl, groupId });
  }
  return next;
}

const UNKNOWN_GROUP = { ok: false, error: 'unknown-group' } as const;

/** How long, in milliseconds, `undoGroupChange` accepts the newest change's token (ADR-0065 clause 7). */
export const GROUP_UNDO_MS = 10_000;

const STALE_UNDO: UndoGroupChangeResult = { ok: false, error: 'STALE' };
const UNCHANGED: GroupChangeResult = { ok: true, changeToken: null, undoMs: 0 };

/** The state an undo puts back: groups in their order, members and folded keys. */
interface GroupSnapshot extends GroupState {
  foldedSections: string[];
}

/** Options for tests. */
export interface SettingsStoreOptions {
  /**
   * The clock, in milliseconds, that times the undo window. Defaults to
   * `performance.now`, which a change of the system clock does not move.
   */
  now?: () => number;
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

/** What `addPlugin` reads from its argument. Any other field is ignored. */
export interface NewPlugin {
  path: string;
  kind: PluginKind;
}

/** The fields `updatePlugin` may change. */
export type PluginPatch = Partial<Pick<PluginRecord, 'enabled' | 'approvedHashes' | 'protocolVersion'>>;

const PLUGIN_OK: PluginResult = { ok: true };
const UNKNOWN_PLUGIN: PluginResult = { ok: false, error: 'unknown-plugin' };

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
  /**
   * Stores a plugin with `enabled: false` and `approvedHashes: null`, whatever
   * else `plugin` holds (ADR-0047 clause 1). Returns an error, and writes
   * nothing, for a path that is not absolute or is already stored, or for an
   * unknown kind. Rejects with `SettingsListCapError` when `SETTINGS_LIST_CAP`
   * plugins are already stored.
   */
  addPlugin(plugin: NewPlugin): Promise<PluginResult>;
  /**
   * Changes `enabled`, `approvedHashes` or `protocolVersion` of the plugin
   * stored at `path`. A `protocolVersion` of 0 removes the field. A plugin left with `approvedHashes: null` is stored with `enabled: false`,
   * whatever the patch says (ADR-0047 clause 7). Returns `unknown-plugin`, and writes nothing, when no plugin has that path.
   * Rejects with `Invalid settings`, and writes nothing, when the patch holds a
   * bad value.
   */
  updatePlugin(path: string, patch: PluginPatch): Promise<PluginResult>;
  /**
   * Removes the plugin stored at `path`. Returns `unknown-plugin`, and writes
   * nothing, when no plugin has that path or when `accepts` returns false for
   * the record as it stands inside the queue.
   */
  removePlugin(path: string, accepts?: (record: PluginRecord) => boolean): Promise<PluginResult>;
  /**
   * Saves `value` as `fieldId` in the `settings` of the plugin stored at
   * `pluginPath`, keeping every other stored key, declared or not (ADR-0049
   * clause 12). It reads the record inside the write queue, so it merges into
   * the values as the last write left them. Returns `unknown-plugin`, and
   * writes nothing, when no plugin has that path or when `accepts` returns
   * false for the record as it stands inside the queue. Rejects with `Invalid
   * settings`, and writes nothing, for a value that is not a string, boolean
   * or finite number. The caller checks, through `accepts`, that the plugin
   * is enabled and declares the field.
   */
  setPluginSettingValue(
    pluginPath: string,
    fieldId: string,
    value: PluginSettingValue,
    accepts?: (record: PluginRecord) => boolean,
  ): Promise<PluginResult>;
  /** Every stored settings value of the plugin at `pluginPath`, declared or not, or `{}`. */
  getPluginSettingValues(pluginPath: string): PluginSettingValues;
  /**
   * Every group, and the members whose group exists. A member that names a
   * missing group is left out, so its repo shows as Ungrouped (ADR-0040
   * clause 7).
   */
  listGroups(): GroupState;
  /**
   * Adds a group with a new id at the end of the order. The name rules are in
   * `GroupResult`. This method, `createGroupWithMembers`, `moveRepos`,
   * `deleteGroup` and `moveRepo` resolve, when they write, to a new change
   * token, which replaces the one before it. A success that changes nothing
   * resolves to a `null` token and keeps the one before it.
   */
  createGroup(name: string): Promise<GroupChangeResult>;
  /**
   * Adds a group as `createGroup` does and moves every repo in `repos` into
   * it, in one write. Returns the error `createGroup` would, and writes
   * nothing, for a name it refuses or when `MAX_GROUPS` groups exist.
   */
  createGroupWithMembers(name: string, repos: readonly RepoRef[]): Promise<GroupChangeResult>;
  /**
   * Swaps the group with its neighbour in the stored order, in one write.
   * Returns `unknown-group` for an id that is not stored and `at-edge` for the
   * first group moved up or the last moved down, and writes nothing.
   */
  moveGroup(id: string, direction: GroupDirection): Promise<MoveGroupResult>;
  /**
   * Moves every repo in `repos` into `groupId`, or out of every group for
   * `null`, in one write. Each URL follows the `moveRepo` rules. Returns
   * `unknown-group`, and writes nothing, when `groupId` is not stored.
   */
  moveRepos(repos: readonly RepoRef[], groupId: string | null): Promise<GroupChangeResult>;
  /** The stored folded section keys, each a group id or `UNGROUPED_FOLD_KEY`. */
  listFoldedSections(): string[];
  /**
   * Replaces the folded section keys and drops repeats. Writes once, or not
   * at all when the keys are unchanged. Resolves to the stored keys. Rejects
   * with `SettingsListCapError`, and writes nothing, for more than
   * `SETTINGS_LIST_CAP` keys.
   */
  setFoldedSections(keys: readonly string[]): Promise<string[]>;
  /** Changes only the group's name, with the same rules as `createGroup`. */
  renameGroup(id: string, name: string): Promise<GroupResult>;
  /** Removes the group and all its members in one write. */
  deleteGroup(id: string): Promise<GroupChangeResult>;
  /**
   * Replaces any record for `realpath` with one in `groupId`, or only removes
   * it when `groupId` is `null`. The caller passes `originUrl` from its own
   * scan results, already stripped of credentials. `undefined` means the scan
   * has not read the remote yet, so the record keeps the URL it already has.
   */
  moveRepo(realpath: string, originUrl: string | null | undefined, groupId: string | null): Promise<GroupChangeResult>;
  /**
   * Moves each membership whose realpath `scan` no longer lists to the repo
   * `placeRecords` picks, keeping its group id (ADR-0040 clause 6). Every
   * other record stays stored as it is, so its repo shows as Ungrouped until a
   * later scan finds it. Writes once, in the write queue, and only when a
   * record moved. Resolves to whether one did.
   */
  reconcileMemberships(scan: ReconcileScan): Promise<boolean>;
  /**
   * Puts back the groups, their order, the members and the folded keys as
   * they were just before the change `token` names, in one write, and then
   * forgets the token. Returns `STALE`, and writes nothing, when `token` is
   * not the newest change's, more than `GROUP_UNDO_MS` have passed since that
   * change, or a rename, `moveGroup`, `setFoldedSections`, reconciliation or
   * earlier undo has written groups or folded keys since. A
   * `load()` also forgets the token.
   */
  undoGroupChange(token: string): Promise<UndoGroupChangeResult>;
}

/**
 * The memberships after `scan`, or `null` when none moves. The stored URL
 * and the scan's URLs are compared only as `normalizeRemoteUrl` keys.
 */
export function reconciledMembers(members: readonly GroupMember[], scan: ReconcileScan): GroupMember[] | null {
  const placements = placeRecords(
    members.map((member) => ({
      realpath: member.realpath,
      normalizedOriginUrl: member.originUrl === null ? null : normalizeRemoteUrl(member.originUrl),
    })),
    scan,
  );
  if (!placements.some((placement) => placement.kind === 'moved')) return null;
  return members.map((member, i) => {
    const placement = placements[i]!;
    if (placement.kind !== 'moved') return { ...member };
    return {
      realpath: placement.repo.realpath,
      originUrl: stripCredentials(placement.repo.remoteUrl),
      groupId: member.groupId,
    };
  });
}

export function createSettingsStore(
  dirs: StoreDirs,
  fs: JsonFs = defaultJsonFs,
  { now = () => performance.now() }: SettingsStoreOptions = {},
): SettingsStore {
  const { userDataDir, settingsFile } = resolveStorePaths(dirs);
  const enqueue = createWriteQueue();
  let current: Settings | null = null;
  let groupState: GroupState = emptyGroupState();
  let foldedSections: string[] = [];
  // The newest undoable change. Never written to disk (ADR-0065 clause 5), so
  // a new store instance knows no token.
  let lastChange: { token: string; at: number; snapshot: GroupSnapshot } | null = null;

  const copy = (settings: Settings): Settings => structuredClone(settings);

  const loaded = (): Settings => {
    if (current === null) throw new Error('Settings not loaded; call load() first');
    return current;
  };

  const write = async (
    next: Settings,
    nextGroups: GroupState = groupState,
    nextFolded: string[] = foldedSections,
  ): Promise<void> => {
    assertInsideUserData(settingsFile, userDataDir);
    await mkdir(userDataDir, { recursive: true });
    await writeJsonAtomic(settingsFile, { ...next, foldedSections: nextFolded, ...nextGroups }, fs);
    current = next;
    groupState = nextGroups;
    foldedSections = nextFolded;
  };

  // Each check runs inside the queue, against the groups as the write will
  // see them, so a delete queued just before a move makes the move fail.
  // A rename or reorder that writes ends the undo window of the change
  // before it (ADR-0065 clause 8).
  const editGroups = <R extends GroupResult | MoveGroupResult>(change: (state: GroupState) => { result: R; next?: GroupState }) =>
    enqueue(async (): Promise<R> => {
      const settings = loaded();
      const { result, next } = change(structuredClone(groupState));
      if (next !== undefined && JSON.stringify(next) !== JSON.stringify(groupState)) {
        await write(copy(settings), next);
        lastChange = null;
      }
      return result;
    });

  // Like `editGroups`, but a write also takes the snapshot from just before it
  // and hands out a new token for it. A failure, a failed write or a change
  // that writes nothing keeps the token of the change before it.
  const changeGroups = (
    change: (state: GroupState) => { result: Extract<GroupResult, { ok: false }> } | { next: GroupState },
  ) =>
    enqueue(async (): Promise<GroupChangeResult> => {
      const settings = loaded();
      const snapshot: GroupSnapshot = { ...structuredClone(groupState), foldedSections: [...foldedSections] };
      const outcome = change(structuredClone(groupState));
      if ('result' in outcome) return outcome.result;
      if (JSON.stringify(outcome.next) === JSON.stringify(groupState)) return UNCHANGED;
      await write(copy(settings), outcome.next);
      const token = randomUUID();
      lastChange = { token, at: now(), snapshot };
      return { ok: true, changeToken: token, undoMs: GROUP_UNDO_MS };
    });

  const hasGroup = (state: GroupState, id: string): boolean => state.groups.some((group) => group.id === id);

  const update: SettingsStore['update'] = (change) =>
    enqueue(async () => {
      const before = loaded();
      const next = change(copy(before));
      if (!isSettings(next)) throw new Error('Invalid settings');
      if (JSON.stringify(next) !== JSON.stringify(before)) await write(copy(next));
      return copy(loaded());
    });

  // Runs `change` through `update`, so each check sees the plugins as the
  // queued write will, and a rejected change writes nothing.
  const editPlugins = async (
    change: (plugins: PluginRecord[]) => { result: PluginResult; next?: PluginRecord[] },
  ): Promise<PluginResult> => {
    let result = PLUGIN_OK;
    await update((s) => {
      const outcome = change(s.plugins);
      result = outcome.result;
      return outcome.next === undefined ? s : { ...s, plugins: outcome.next };
    });
    return result;
  };

  return {
    file: settingsFile,

    async load() {
      const defaults = defaultSettings(dirs.homeDir);
      lastChange = null;
      const result = await readJson(settingsFile, fs);
      const fromFile = result.kind === 'ok' ? settingsFromFile(result.value, defaults) : null;
      if (result.kind === 'ok' && fromFile !== null) {
        current = fromFile;
        groupState = groupStateFromFile(result.value);
        foldedSections = foldedSectionsFromFile(result.value);
        return { settings: copy(current), source: 'file' };
      }
      current = defaults;
      groupState = emptyGroupState();
      foldedSections = [];
      if (result.kind === 'missing') {
        // First launch: save the defaults, so the default root stays put even
        // if the home folder changes later (requirement R-8 in `docs/flow/prd.md`).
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

    addPlugin: ({ path, kind }) =>
      editPlugins((plugins) => {
        if (!isPluginPath(path)) return { result: { ok: false, error: 'invalid-path' } };
        if (!isPluginKind(kind)) return { result: { ok: false, error: 'invalid-kind' } };
        if (plugins.some((plugin) => plugin.path === path)) return { result: { ok: false, error: 'duplicate-path' } };
        if (plugins.length >= SETTINGS_LIST_CAP) throw new SettingsListCapError();
        return { result: PLUGIN_OK, next: [...plugins, { path, kind, enabled: false, approvedHashes: null }] };
      }),

    updatePlugin: (path, patch) =>
      editPlugins((plugins) => {
        const index = plugins.findIndex((plugin) => plugin.path === path);
        if (index === -1) return { result: UNKNOWN_PLUGIN };
        const next = { ...plugins[index]! };
        if (patch.enabled !== undefined) next.enabled = patch.enabled;
        if (patch.approvedHashes !== undefined) next.approvedHashes = patch.approvedHashes;
        // Version 0 is stored as no field, which reads as 0.
        if (patch.protocolVersion === 0) delete next.protocolVersion;
        else if (patch.protocolVersion !== undefined) next.protocolVersion = patch.protocolVersion;
        if (next.approvedHashes === null) next.enabled = false;
        return { result: PLUGIN_OK, next: plugins.map((plugin, i) => (i === index ? next : plugin)) };
      }),

    removePlugin: (path, accepts = () => true) =>
      editPlugins((plugins) => {
        const record = plugins.find((plugin) => plugin.path === path);
        if (record === undefined || !accepts(structuredClone(record))) return { result: UNKNOWN_PLUGIN };
        return { result: PLUGIN_OK, next: plugins.filter((plugin) => plugin.path !== path) };
      }),

    setPluginSettingValue: (pluginPath, fieldId, value, accepts = () => true) =>
      editPlugins((plugins) => {
        const index = plugins.findIndex((plugin) => plugin.path === pluginPath);
        if (index === -1) return { result: UNKNOWN_PLUGIN };
        const record = plugins[index]!;
        if (!accepts(structuredClone(record))) return { result: UNKNOWN_PLUGIN };
        // A computed key defines an own property, so an id such as
        // `__proto__` can't change the object's prototype.
        const next = { ...record, settings: { ...record.settings, [fieldId]: value } };
        return { result: PLUGIN_OK, next: plugins.map((plugin, i) => (i === index ? next : plugin)) };
      }),

    getPluginSettingValues(pluginPath) {
      const settings = loaded().plugins.find((plugin) => plugin.path === pluginPath)?.settings;
      return settings === undefined ? {} : structuredClone(settings);
    },

    listGroups() {
      loaded();
      const { groups, groupMembers } = structuredClone(groupState);
      const ids = new Set(groups.map((group) => group.id));
      return { groups, groupMembers: groupMembers.filter((member) => ids.has(member.groupId)) };
    },

    createGroup: (input) =>
      changeGroups((state) => {
        const check = checkNewGroup(input, state.groups);
        if (!check.ok) return { result: check };
        state.groups.push({ id: randomUUID(), name: check.name });
        return { next: state };
      }),

    createGroupWithMembers: (input, repos) =>
      changeGroups((state) => {
        const check = checkNewGroup(input, state.groups);
        if (!check.ok) return { result: check };
        const id = randomUUID();
        return {
          next: {
            groups: [...state.groups, { id, name: check.name }],
            groupMembers: placeMembers(state.groupMembers, repos, id),
          },
        };
      }),

    moveGroup: (id, direction) =>
      editGroups<MoveGroupResult>((state) => {
        const index = state.groups.findIndex((group) => group.id === id);
        if (index === -1) return { result: { ok: false, error: 'unknown-group' } };
        const other = direction === 'up' ? index - 1 : index + 1;
        if (other < 0 || other >= state.groups.length) return { result: { ok: false, error: 'at-edge' } };
        const groups = [...state.groups];
        [groups[index], groups[other]] = [groups[other]!, groups[index]!];
        return { result: { ok: true }, next: { groups, groupMembers: state.groupMembers } };
      }),

    moveRepos: (repos, groupId) =>
      changeGroups((state) => {
        if (groupId !== null && !hasGroup(state, groupId)) return { result: UNKNOWN_GROUP };
        return { next: { groups: state.groups, groupMembers: placeMembers(state.groupMembers, repos, groupId) } };
      }),

    listFoldedSections() {
      loaded();
      return [...foldedSections];
    },

    setFoldedSections: (keys) =>
      enqueue(async () => {
        const settings = loaded();
        const next = [...new Set(keys)];
        // Checked inside the queue, as the other list caps are (ADR-0030 clause 1).
        if (next.length > SETTINGS_LIST_CAP) throw new SettingsListCapError();
        if (JSON.stringify(next) !== JSON.stringify(foldedSections)) {
          await write(copy(settings), groupState, next);
          lastChange = null;
        }
        return [...foldedSections];
      }),

    renameGroup: (id, input) =>
      editGroups<GroupResult>((state) => {
        const group = state.groups.find((candidate) => candidate.id === id);
        if (group === undefined) return { result: UNKNOWN_GROUP };
        const check = checkGroupName(input, state.groups, id);
        if (!check.ok) return { result: check };
        group.name = check.name;
        return { result: { ok: true }, next: state };
      }),

    deleteGroup: (id) =>
      changeGroups((state) => {
        if (!hasGroup(state, id)) return { result: UNKNOWN_GROUP };
        return {
          next: {
            groups: state.groups.filter((group) => group.id !== id),
            groupMembers: state.groupMembers.filter((member) => member.groupId !== id),
          },
        };
      }),

    moveRepo: (realpath, originUrl, groupId) =>
      changeGroups((state) => {
        if (groupId !== null && !hasGroup(state, groupId)) return { result: UNKNOWN_GROUP };
        const groupMembers = placeMembers(state.groupMembers, [{ realpath, originUrl }], groupId);
        return { next: { groups: state.groups, groupMembers } };
      }),

    reconcileMemberships: (scan) =>
      // Inside the queue, so it reconciles the members as the last write left them.
      enqueue(async () => {
        const settings = loaded();
        const groupMembers = reconciledMembers(groupState.groupMembers, scan);
        if (groupMembers === null) return false;
        await write(copy(settings), { groups: structuredClone(groupState.groups), groupMembers });
        lastChange = null;
        return true;
      }),

    undoGroupChange: (token) =>
      // Inside the queue, so a change queued before the undo has already
      // replaced or cleared `lastChange` by the time this checks it.
      enqueue(async (): Promise<UndoGroupChangeResult> => {
        const settings = loaded();
        const change = lastChange;
        if (change === null || change.token !== token || now() - change.at > GROUP_UNDO_MS) return STALE_UNDO;
        const { groups, groupMembers, foldedSections: folded } = structuredClone(change.snapshot);
        await write(copy(settings), { groups, groupMembers }, folded);
        lastChange = null;
        return { ok: true };
      }),
  };
}
