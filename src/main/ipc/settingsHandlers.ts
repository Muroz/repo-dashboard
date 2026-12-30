// Wires the Settings view's edit channels to the settings store. Every change
// lands in `settings.json` and applies from the next scan. Adding a root
// through the folder picker also starts that scan, so the repos under a new
// root show up without a Refresh. It takes its Electron objects as arguments so a test can drive it
// without Electron.

import { declaredSettingFields, declaredSettingValues, fitsSettingField } from '../../shared/pluginSettings';
import {
  IPC_CHANNELS,
  type GroupChangeResult,
  type GroupList,
  type GroupResult,
  type ListEditResult,
  type MoveGroupResult,
  type UndoGroupChangeResult,
  type PluginDescribe,
  type PluginRecord,
  type PluginSettingResult,
  type PluginSettingsSection,
} from '../../shared/types';
import { stripCredentials } from '../git/remoteUrl';
import { SETTINGS_LIST_CAP, SettingsListCapError, type RepoRef, type SettingsStore } from '../persistence/settingsStore';
import { MAX_ITEM_LENGTH, checkIgnorePattern } from '../scan/ignorePatterns';
import type { ScannedRepo, ScannedRepos } from '../scannedRepos';

const INVALID_NAME = { ok: false, error: 'invalid-name' } as const;
const UNKNOWN_GROUP = { ok: false, error: 'unknown-group' } as const;
const UNKNOWN_REPO = { ok: false, error: 'unknown-repo' } as const;
const STALE_UNDO: UndoGroupChangeResult = { ok: false, error: 'STALE' };

const LIST_FULL_MESSAGE = `The list holds at most ${SETTINGS_LIST_CAP} items.`;

// The store checks the cap inside its write queue and decides (ADR-0030
// clause 3), so this layer only turns that rejection into the message.
async function addToList(add: () => Promise<string[]>): Promise<ListEditResult> {
  try {
    return { ok: true, list: await add() };
  } catch (error) {
    if (error instanceof SettingsListCapError) return { ok: false, error: LIST_FULL_MESSAGE };
    throw error;
  }
}

/** The part of `ipcMain` this module uses. */
export interface SettingsHandlersIpcMain {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown;
}

/** The part of Electron's `OpenDialogReturnValue` this module reads. */
export interface FolderPickResult {
  canceled: boolean;
  filePaths: string[];
}

/** The part of Electron's `OpenDialogOptions` the app's pickers set. */
export interface OpenDialogOptions {
  properties: ('openFile' | 'openDirectory')[];
}

export interface SettingsHandlersDeps {
  ipcMain: SettingsHandlersIpcMain;
  getStore(): SettingsStore;
  /**
   * `dialog.showOpenDialog`, given the IPC event so `main.ts` can attach the
   * dialog to the window that asked.
   */
  showOpenDialog(event: unknown, options: OpenDialogOptions): Promise<FolderPickResult>;
  /**
   * Starts a scan that streams to the window that sent `event`. The scan IPC
   * ignores it while a scan runs (ADR-0003 clause 7).
   */
  startScan(event: unknown): void;
  /**
   * The current and last scan's repos. `groups:move`, `groups:moveMany` and
   * `groups:createWithMembers` store only repos found here.
   */
  scannedRepos: Pick<ScannedRepos, 'get'>;
  /** The plugin runner's `latestDescribe`, which names the settings fields each plugin declares. */
  latestDescribe(pluginPath: string): PluginDescribe | null;
}

const STALE_SETTING: PluginSettingResult = { ok: false, error: 'STALE' };

/**
 * The Settings sections of the stored, enabled plugins, in stored order. A
 * plugin gets one only when its latest `describe` this session has a
 * `settings.section` contribution. Each section's `values` leaves out every
 * stored id that `describe` doesn't declare.
 */
export function pluginSettingsSections(
  plugins: readonly PluginRecord[],
  latestDescribe: SettingsHandlersDeps['latestDescribe'],
): PluginSettingsSection[] {
  return plugins.flatMap((plugin) => {
    if (!plugin.enabled) return [];
    const describe = latestDescribe(plugin.path);
    if (describe === null) return [];
    const section = describe.contributions.find((contribution) => contribution.kind === 'settings.section');
    if (section === undefined) return [];
    const fields = declaredSettingFields(describe);
    return [
      {
        pluginPath: plugin.path,
        title: section.title ?? '',
        fields: structuredClone(fields),
        values: declaredSettingValues(fields, plugin.settings),
      },
    ];
  });
}

type SkipCheck = { ok: true; entry: string } | { ok: false; error: string };

/** The walker compares skip entries with single folder names (ADR-0003 clause 3). */
export function checkSkipEntry(input: unknown): SkipCheck {
  if (typeof input !== 'string' || input.trim() === '') return { ok: false, error: 'Enter a folder name.' };
  const entry = input.trim();
  if (entry.length > MAX_ITEM_LENGTH) return { ok: false, error: `Use at most ${MAX_ITEM_LENGTH} characters.` };
  if (/[/\\]/.test(entry)) {
    return { ok: false, error: 'Enter a single folder name, without "/". Use an ignore pattern to skip a path.' };
  }
  if (entry === '.' || entry === '..') return { ok: false, error: 'Enter a folder name.' };
  return { ok: true, entry };
}

export function registerSettingsHandlers(deps: SettingsHandlersDeps): void {
  const { ipcMain } = deps;
  const store = () => deps.getStore();

  ipcMain.handle(IPC_CHANNELS.settingsAddRootViaPicker, async (event) => {
    const result = await deps.showOpenDialog(event, { properties: ['openDirectory'] });
    const picked = result.filePaths[0];
    if (result.canceled || picked === undefined) return null;
    // Saved as picked, symlinks and all: the scanner resolves the root itself
    // (ADR-0007 clause 1) and reports a missing or unreadable one
    // (requirement R-7 in `docs/flow/prd.md`).
    // This channel resolves to the roots, so a full list comes back as a
    // rejection that carries the cap message.
    const added = await addToList(async () => (await store().addRoot(picked)).roots);
    if (!added.ok) throw new Error(added.error);
    const roots = added.list;
    // Scan only once the root is on disk, since the scan reads the saved roots.
    // Scan even when the root was already saved: the user may have just
    // created a root that the last scan found missing.
    deps.startScan(event);
    return roots;
  });

  // The renderer is untrusted, so a removal payload that is not a string
  // changes nothing and returns the current list.
  ipcMain.handle(IPC_CHANNELS.settingsRemoveRoot, async (_event, root) =>
    typeof root === 'string' ? (await store().removeRoot(root)).roots : store().get().roots,
  );

  ipcMain.handle(IPC_CHANNELS.settingsAddIgnorePattern, async (_event, input): Promise<ListEditResult> => {
    const check = checkIgnorePattern(input);
    if (!check.ok) return check;
    return addToList(async () => (await store().addIgnorePattern(check.pattern)).ignorePatterns);
  });

  ipcMain.handle(IPC_CHANNELS.settingsRemoveIgnorePattern, async (_event, pattern) =>
    typeof pattern === 'string'
      ? (await store().removeIgnorePattern(pattern)).ignorePatterns
      : store().get().ignorePatterns,
  );

  ipcMain.handle(IPC_CHANNELS.settingsAddSkipEntry, async (_event, input): Promise<ListEditResult> => {
    const check = checkSkipEntry(input);
    if (!check.ok) return check;
    return addToList(async () => (await store().addSkipEntry(check.entry)).skipList);
  });

  ipcMain.handle(IPC_CHANNELS.settingsRemoveSkipEntry, async (_event, entry) =>
    typeof entry === 'string' ? (await store().removeSkipEntry(entry)).skipList : store().get().skipList,
  );

  ipcMain.handle(IPC_CHANNELS.settingsResetSkipList, async () => (await store().resetSkipList()).skipList);

  // Only a real boolean changes the setting, so a stray payload can't turn
  // network access on (ADR-0002 clause 2).
  ipcMain.handle(IPC_CHANNELS.settingsSetFetchOnRefresh, async (_event, on) =>
    typeof on === 'boolean' ? (await store().setFetchOnRefresh(on)).fetchOnRefresh : store().get().fetchOnRefresh,
  );

  // Likewise, a stray payload can't turn on updates (ADR-0009 clause 1).
  ipcMain.handle(IPC_CHANNELS.settingsSetAllowFastForward, async (_event, on) =>
    typeof on === 'boolean'
      ? (await store().setAllowFastForward(on)).allowFastForward
      : store().get().allowFastForward,
  );

  // Likewise, a stray payload can't turn on host counts requests (ADR-0043 clause 1).
  ipcMain.handle(IPC_CHANNELS.settingsSetShowHostCounts, async (_event, on) =>
    typeof on === 'boolean' ? (await store().setShowHostCounts(on)).showHostCounts : store().get().showHostCounts,
  );

  ipcMain.handle(IPC_CHANNELS.settingsGetPluginSections, (): PluginSettingsSection[] =>
    pluginSettingsSections(store().get().plugins, deps.latestDescribe),
  );

  // The renderer is untrusted, so this saves only a value of a field that an
  // enabled plugin's latest describe declares, and only when it fits the
  // field. The checks here pick the error to return; `stillDeclared` runs
  // them again inside the store's queue, so a disable or a new describe that
  // lands before the write makes it return STALE. This handler never writes
  // the file.
  ipcMain.handle(
    IPC_CHANNELS.settingsSetPluginValue,
    async (_event, pluginPath, fieldId, value): Promise<PluginSettingResult> => {
      const declaredField = (record: PluginRecord) =>
        record.enabled
          ? declaredSettingFields(deps.latestDescribe(record.path)).find((entry) => entry.id === fieldId)
          : undefined;
      const record = store().get().plugins.find((plugin) => plugin.path === pluginPath);
      const field = record === undefined ? undefined : declaredField(record);
      if (record === undefined || field === undefined) return STALE_SETTING;
      if (!fitsSettingField(field, value)) return { ok: false, error: 'invalid-value' };
      const stillDeclared = (current: PluginRecord) => {
        const now = declaredField(current);
        return now !== undefined && fitsSettingField(now, value);
      };
      const saved = await store().setPluginSettingValue(record.path, field.id, value, stillDeclared);
      return saved.ok ? { ok: true, value } : STALE_SETTING;
    },
  );

  ipcMain.handle(IPC_CHANNELS.groupsList, (): GroupList => {
    const { groups, groupMembers } = store().listGroups();
    return { groups, members: groupMembers.map(({ realpath, groupId }) => ({ realpath, groupId })) };
  });

  ipcMain.handle(IPC_CHANNELS.groupsCreate, async (_event, name): Promise<GroupChangeResult> =>
    typeof name === 'string' ? store().createGroup(name) : INVALID_NAME,
  );

  ipcMain.handle(IPC_CHANNELS.groupsRename, async (_event, id, name): Promise<GroupResult> => {
    if (typeof id !== 'string') return UNKNOWN_GROUP;
    if (typeof name !== 'string') return INVALID_NAME;
    return store().renameGroup(id, name);
  });

  ipcMain.handle(IPC_CHANNELS.groupsDelete, async (_event, id): Promise<GroupChangeResult> =>
    typeof id === 'string' ? store().deleteGroup(id) : UNKNOWN_GROUP,
  );

  ipcMain.handle(IPC_CHANNELS.groupsMove, async (_event, realpath, groupId): Promise<GroupChangeResult> => {
    const repo = deps.scannedRepos.get(realpath);
    if (typeof realpath !== 'string' || repo === undefined) return UNKNOWN_REPO;
    if (typeof groupId !== 'string' && groupId !== null) return UNKNOWN_GROUP;
    return store().moveRepo(realpath, scanOriginUrl(repo), groupId);
  });

  ipcMain.handle(IPC_CHANNELS.groupsReorder, async (_event, id, direction): Promise<MoveGroupResult> => {
    if (typeof id !== 'string') return UNKNOWN_GROUP;
    if (direction !== 'up' && direction !== 'down') return { ok: false, error: 'invalid-direction' };
    return store().moveGroup(id, direction);
  });

  // Every realpath must be in the scan before the store sees any of them, so
  // one stale repo moves none.
  const scannedRefs = (realpaths: unknown): RepoRef[] | null => {
    if (!Array.isArray(realpaths)) return null;
    const refs: RepoRef[] = [];
    for (const realpath of new Set<unknown>(realpaths)) {
      const repo = typeof realpath === 'string' ? deps.scannedRepos.get(realpath) : undefined;
      if (repo === undefined) return null;
      refs.push({ realpath: realpath as string, originUrl: scanOriginUrl(repo) });
    }
    return refs;
  };

  ipcMain.handle(IPC_CHANNELS.groupsMoveMany, async (_event, realpaths, groupId): Promise<GroupChangeResult> => {
    const refs = scannedRefs(realpaths);
    if (refs === null) return UNKNOWN_REPO;
    if (typeof groupId !== 'string' && groupId !== null) return UNKNOWN_GROUP;
    return store().moveRepos(refs, groupId);
  });

  ipcMain.handle(IPC_CHANNELS.groupsCreateWithMembers, async (_event, name, realpaths): Promise<GroupChangeResult> => {
    const refs = scannedRefs(realpaths);
    if (refs === null) return UNKNOWN_REPO;
    if (typeof name !== 'string') return INVALID_NAME;
    return store().createGroupWithMembers(name, refs);
  });

  // The store decides whether the token is still the newest; a token that is
  // not text can't match one, so it gets the same answer without a queue turn.
  ipcMain.handle(IPC_CHANNELS.groupsUndo, async (_event, token): Promise<UndoGroupChangeResult> =>
    typeof token === 'string' ? store().undoGroupChange(token) : STALE_UNDO,
  );

  ipcMain.handle(IPC_CHANNELS.listPrefsSetFoldedSections, async (_event, keys): Promise<ListEditResult> => {
    if (!Array.isArray(keys) || !keys.every((key) => typeof key === 'string')) {
      return { ok: false, error: 'Folded sections must be a list of section keys.' };
    }
    return addToList(() => store().setFoldedSections(keys));
  });

  ipcMain.handle(IPC_CHANNELS.listPrefsGetFoldedSections, (): string[] => store().listFoldedSections());
}

// The renderer names a repo only by its realpath. The stored URL comes from
// main's own scan results, stripped of credentials (ADR-0040 clauses 3 and
// 10). `undefined` means the repo's details have not arrived yet; the store
// then keeps whatever URL it already holds for the repo.
function scanOriginUrl(repo: ScannedRepo): string | null | undefined {
  return typeof repo.remoteUrl === 'string' ? stripCredentials(repo.remoteUrl) : repo.remoteUrl;
}
