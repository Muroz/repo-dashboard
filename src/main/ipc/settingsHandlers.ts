// Wires the Settings view's edit channels to the settings store. Every change
// lands in `settings.json` and applies from the next scan. Adding a root
// through the folder picker also starts that scan, so the repos under a new
// root show up without a Refresh. It takes its Electron objects as arguments so a test can drive it
// without Electron.

import { IPC_CHANNELS, type GroupList, type GroupResult, type ListEditResult } from '../../shared/types';
import { stripCredentials } from '../git/remoteUrl';
import { SETTINGS_LIST_CAP, SettingsListCapError, type SettingsStore } from '../persistence/settingsStore';
import { MAX_ITEM_LENGTH, checkIgnorePattern } from '../scan/ignorePatterns';
import type { ScannedRepos } from '../scannedRepos';

const INVALID_NAME: GroupResult = { ok: false, error: 'invalid-name' };
const UNKNOWN_GROUP: GroupResult = { ok: false, error: 'unknown-group' };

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
  /** The current and last scan's repos. `groups:move` stores only a repo found here. */
  scannedRepos: Pick<ScannedRepos, 'get'>;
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
    // (requirement R-7 in `docs/prd.md`).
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

  ipcMain.handle(IPC_CHANNELS.groupsList, (): GroupList => {
    const { groups, groupMembers } = store().listGroups();
    return { groups, members: groupMembers.map(({ realpath, groupId }) => ({ realpath, groupId })) };
  });

  ipcMain.handle(IPC_CHANNELS.groupsCreate, async (_event, name): Promise<GroupResult> =>
    typeof name === 'string' ? store().createGroup(name) : INVALID_NAME,
  );

  ipcMain.handle(IPC_CHANNELS.groupsRename, async (_event, id, name): Promise<GroupResult> => {
    if (typeof id !== 'string') return UNKNOWN_GROUP;
    if (typeof name !== 'string') return INVALID_NAME;
    return store().renameGroup(id, name);
  });

  ipcMain.handle(IPC_CHANNELS.groupsDelete, async (_event, id): Promise<GroupResult> =>
    typeof id === 'string' ? store().deleteGroup(id) : UNKNOWN_GROUP,
  );

  // The renderer names the repo only by its realpath. The stored URL comes
  // from main's own scan results (ADR-0040 clauses 3 and 10).
  ipcMain.handle(IPC_CHANNELS.groupsMove, async (_event, realpath, groupId): Promise<GroupResult> => {
    const repo = deps.scannedRepos.get(realpath);
    if (typeof realpath !== 'string' || repo === undefined) return { ok: false, error: 'unknown-repo' };
    if (typeof groupId !== 'string' && groupId !== null) return UNKNOWN_GROUP;
    // `undefined` means the repo's details have not arrived yet; the store
    // then keeps whatever URL it already holds for the repo.
    const originUrl = typeof repo.remoteUrl === 'string' ? stripCredentials(repo.remoteUrl) : repo.remoteUrl;
    return store().moveRepo(realpath, originUrl, groupId);
  });
}
