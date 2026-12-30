import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC_CHANNELS,
  type HostCountsMessage,
  type OpenTarget,
  type PluginCardResult,
  type PluginJobUpdate,
  type RepoDashboardApi,
  type ScanEvent,
  type Settings,
  type UpdatableSettings,
} from '../shared/types';

// Copies only the two fields of a worktree ref, as the other calls here do.
function openTarget(target: OpenTarget): OpenTarget {
  return typeof target === 'string' ? target : { repoId: target.repoId, index: target.index };
}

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
  onHostCounts(callback) {
    const handler = (_event: IpcRendererEvent, message: HostCountsMessage) => callback(message);
    ipcRenderer.on(IPC_CHANNELS.scanHostCounts, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.scanHostCounts, handler);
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
  openInVSCode(target) {
    return ipcRenderer.invoke(IPC_CHANNELS.openVSCode, openTarget(target));
  },
  revealInFinder(target) {
    return ipcRenderer.invoke(IPC_CHANNELS.openFinder, openTarget(target));
  },
  openTerminal(target) {
    return ipcRenderer.invoke(IPC_CHANNELS.openTerminal, openTarget(target));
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
  async getShowHostCounts() {
    const { showHostCounts }: Settings = await ipcRenderer.invoke(IPC_CHANNELS.settingsGet);
    return showHostCounts;
  },
  setShowHostCounts(on) {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsSetShowHostCounts, on);
  },
  fastForward({ realpath }) {
    return ipcRenderer.invoke(IPC_CHANNELS.repoFastForward, { realpath });
  },
  getWorktreeDetails({ repoId, index }) {
    return ipcRenderer.invoke(IPC_CHANNELS.worktreeDetails, { repoId, index });
  },
  async cancelWorktreeDetails({ repoId, index }) {
    await ipcRenderer.invoke(IPC_CHANNELS.worktreeCancelDetails, { repoId, index });
  },
  listGroups() {
    return ipcRenderer.invoke(IPC_CHANNELS.groupsList);
  },
  createGroup(name) {
    return ipcRenderer.invoke(IPC_CHANNELS.groupsCreate, name);
  },
  renameGroup(id, name) {
    return ipcRenderer.invoke(IPC_CHANNELS.groupsRename, id, name);
  },
  deleteGroup(id) {
    return ipcRenderer.invoke(IPC_CHANNELS.groupsDelete, id);
  },
  moveRepoToGroup(realpath, groupId) {
    return ipcRenderer.invoke(IPC_CHANNELS.groupsMove, realpath, groupId);
  },
  moveGroup(id, direction) {
    return ipcRenderer.invoke(IPC_CHANNELS.groupsReorder, id, direction);
  },
  moveRepos(realpaths, groupId) {
    return ipcRenderer.invoke(IPC_CHANNELS.groupsMoveMany, realpaths, groupId);
  },
  createGroupWithMembers(name, realpaths) {
    return ipcRenderer.invoke(IPC_CHANNELS.groupsCreateWithMembers, name, realpaths);
  },
  undoGroupChange(changeToken) {
    return ipcRenderer.invoke(IPC_CHANNELS.groupsUndo, changeToken);
  },
  setFoldedSections(keys) {
    return ipcRenderer.invoke(IPC_CHANNELS.listPrefsSetFoldedSections, keys);
  },
  getFoldedSections() {
    return ipcRenderer.invoke(IPC_CHANNELS.listPrefsGetFoldedSections);
  },
  openRepoWebPage(realpath) {
    return ipcRenderer.invoke(IPC_CHANNELS.repoOpenWebPage, { realpath });
  },
  openRepoHostList(realpath, kind) {
    return ipcRenderer.invoke(IPC_CHANNELS.repoOpenHostList, { realpath, kind });
  },
  getPluginSettingsSections() {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsGetPluginSections);
  },
  setPluginSettingValue(pluginPath, fieldId, value) {
    return ipcRenderer.invoke(IPC_CHANNELS.settingsSetPluginValue, pluginPath, fieldId, value);
  },
  onNavigateBack(callback) {
    const handler = () => callback();
    ipcRenderer.on(IPC_CHANNELS.navigateBack, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.navigateBack, handler);
    };
  },
  plugins: {
    list() {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginsList);
    },
    summaries() {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginsSummaries);
    },
    pick() {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginsPick);
    },
    review(path) {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginsReview, path);
    },
    confirmWarning(path) {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginsConfirmWarning, path);
    },
    approve(path, { command, manifest }) {
      return ipcRenderer.invoke(
        IPC_CHANNELS.pluginsApprove,
        path,
        manifest === undefined ? { command } : { command, manifest },
      );
    },
    disable(path) {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginsDisable, path);
    },
    remove(path) {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginsRemove, path);
    },
    openLink(url) {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginsOpenLink, url);
    },
    openPage(path, pageId, repoRealpath, input) {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginsOpenPage, path, pageId, repoRealpath, input);
    },
    cachedPage({ pluginPath, pageId, repoRealpath, input }) {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginsCachedPage, { pluginPath, pageId, repoRealpath, input });
    },
    contributions() {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginsContributions);
    },
    onCardResult(listener) {
      const handler = (_event: IpcRendererEvent, message: PluginCardResult) => listener(message);
      ipcRenderer.on(IPC_CHANNELS.pluginCardResult, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.pluginCardResult, handler);
      };
    },
  },
  // Each call copies only the request's own fields, as the calls above do.
  jobs: {
    // Main checks `presetInput` and merges it into `input`. Leave the key out
    // when it is undefined, so a request without one keeps the four-field shape.
    runAction({ pluginPath, actionId, repo, input, presetInput }) {
      return ipcRenderer.invoke(
        IPC_CHANNELS.pluginRunAction,
        presetInput === undefined ? { pluginPath, actionId, repo, input } : { pluginPath, actionId, repo, input, presetInput },
      );
    },
    answer({ pluginPath, jobId, decisionId, choice, notes }) {
      return ipcRenderer.invoke(
        IPC_CHANNELS.pluginAnswer,
        notes === undefined ? { pluginPath, jobId, decisionId, choice } : { pluginPath, jobId, decisionId, choice, notes },
      );
    },
    cancel({ pluginPath, jobId }) {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginCancel, { pluginPath, jobId });
    },
    message({ pluginPath, jobId, text }) {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginMessage, { pluginPath, jobId, text });
    },
    openJob({ pluginPath, jobId }) {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginOpenJob, { pluginPath, jobId });
    },
    listJobs() {
      return ipcRenderer.invoke(IPC_CHANNELS.pluginListJobs);
    },
    async setVisibleJobs({ keys }) {
      await ipcRenderer.invoke(IPC_CHANNELS.pluginSetVisibleJobs, {
        keys: keys.map(({ pluginPath, jobId }) => ({ pluginPath, jobId })),
      });
    },
    markJobOpened(pluginPath, jobId) {
      return ipcRenderer.invoke(IPC_CHANNELS.jobsMarkOpened, pluginPath, jobId);
    },
    onJobUpdate(listener) {
      const handler = (_event: IpcRendererEvent, update: PluginJobUpdate) => listener(update);
      ipcRenderer.on(IPC_CHANNELS.pluginJobUpdate, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.pluginJobUpdate, handler);
      };
    },
  },
};

contextBridge.exposeInMainWorld('repoDashboard', api);
