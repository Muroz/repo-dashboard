import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC_CHANNELS,
  type RepoDashboardApi,
  type ScanEvent,
  type Settings,
  type UpdatableSettings,
} from '../shared/types';

const api: RepoDashboardApi = {
  startScan() {
    ipcRenderer.send(IPC_CHANNELS.scanStart);
  },
  onScanEvent(listener) {
    // Wrap the listener so the renderer never sees the IpcRendererEvent,
    // which would give it access to `sender`.
    const handler = (_event: IpcRendererEvent, scanEvent: ScanEvent) => listener(scanEvent);
    ipcRenderer.on(IPC_CHANNELS.scanEvent, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.scanEvent, handler);
    };
  },
  async getListPrefs() {
    const { sort, filter, typeFilter }: Settings = await ipcRenderer.invoke(IPC_CHANNELS.settingsGet);
    return { sort, filter, typeFilter };
  },
  async getScanSettings() {
    const { roots, ignorePatterns, skipList }: Settings = await ipcRenderer.invoke(IPC_CHANNELS.settingsGet);
    return { roots, ignorePatterns, skipList };
  },
  addRootViaPicker() {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsAddRootViaPicker);
  },
  removeRoot(root) {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsRemoveRoot, root);
  },
  addIgnorePattern(pattern) {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsAddIgnorePattern, pattern);
  },
  removeIgnorePattern(pattern) {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsRemoveIgnorePattern, pattern);
  },
  addSkipEntry(entry) {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsAddSkipEntry, entry);
  },
  removeSkipEntry(entry) {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsRemoveSkipEntry, entry);
  },
  resetSkipList() {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsResetSkipList);
  },
  async getFetchOnRefresh() {
    const { fetchOnRefresh }: Settings = await ipcRenderer.invoke(IPC_CHANNELS.settingsGet);
    return fetchOnRefresh;
  },
  setFetchOnRefresh(on) {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsSetFetchOnRefresh, on);
  },
  async updateListPrefs(patch) {
    const { sort, filter, typeFilter }: UpdatableSettings = await ipcRenderer.invoke(IPC_CHANNELS.settingsUpdate, patch);
    return { sort, filter, typeFilter };
  },
  async getTheme() {
    const { theme }: Settings = await ipcRenderer.invoke(IPC_CHANNELS.settingsGet);
    return theme;
  },
  async setTheme(theme) {
    const saved: UpdatableSettings = await ipcRenderer.invoke(IPC_CHANNELS.settingsUpdate, { theme });
    return saved.theme;
  },
  openInVSCode(path) {
    return ipcRenderer.invoke(IPC_CHANNELS.openVSCode, path);
  },
  revealInFinder(path) {
    return ipcRenderer.invoke(IPC_CHANNELS.openFinder, path);
  },
  openTerminal(path) {
    return ipcRenderer.invoke(IPC_CHANNELS.openTerminal, path);
  },
  getNotes() {
    return ipcRenderer.invoke(IPC_CHANNELS.notesGetAll);
  },
  saveNote({ realpath, text }) {
    return ipcRenderer.invoke(IPC_CHANNELS.notesSave, { realpath, text });
  },
  listOrphanedNotes() {
    return ipcRenderer.invoke(IPC_CHANNELS.notesListOrphans);
  },
  reattachNote({ noteId, targetRealpath, mode }) {
    return ipcRenderer.invoke(
      IPC_CHANNELS.notesReattach,
      mode === undefined ? { noteId, targetRealpath } : { noteId, targetRealpath, mode },
    );
  },
  deleteOrphanedNote(noteId) {
    return ipcRenderer.invoke(IPC_CHANNELS.notesDeleteOrphan, noteId);
  },
  openNoteLink(url) {
    return ipcRenderer.invoke(IPC_CHANNELS.notesOpenExternal, url);
  },
  getCommitsBetween({ path, side }) {
    return ipcRenderer.invoke(IPC_CHANNELS.gitCommitsBetween, { path, side });
  },
  async getAllowFastForward() {
    const { allowFastForward }: Settings = await ipcRenderer.invoke(IPC_CHANNELS.settingsGet);
    return allowFastForward;
  },
  setAllowFastForward(on) {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsSetAllowFastForward, on);
  },
  fastForward({ realpath }) {
    return ipcRenderer.invoke(IPC_CHANNELS.repoFastForward, { realpath });
  },
  getWorktreeDetails(repoPath, worktreePath) {
    return ipcRenderer.invoke(IPC_CHANNELS.worktreeDetails, { repoPath, worktreePath });
  },
};

contextBridge.exposeInMainWorld('repoDashboard', api);
