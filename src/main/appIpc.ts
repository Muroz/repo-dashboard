// Registers every IPC handler the app uses, as `main.ts` wires them, so a test
// can drive the real wiring with a fake `ipcMain`. This file never imports
// Electron. The default openers in `openers.ts` and `ipc/openExternal.ts`
// import `shell` from `electron`, `theme.ts` imports `nativeTheme` and
// `hosts/hostCounts.ts` imports `net`, so a test of this file mocks `electron`.

import { registerCommitsIpc } from './commitsIpc';
import { getHostCounts } from './hosts/hostCounts';
import { registerFastForwardIpc } from './ipc/fastForward';
import { registerOpenExternalIpc, registerRepoPageIpc } from './ipc/openExternal';
import { registerWorktreeDetailsIpc } from './ipc/worktreeDetails';
import type { ScanEventTarget } from './scan/ipc';
import { registerOpenIpc, type OpenIpcDeps } from './openIpc';
import type { NotesStore } from './persistence/notesStore';
import { registerSettingsIpc } from './persistence/settingsIpc';
import type { SettingsStore } from './persistence/settingsStore';
import type { JobStore } from './persistence/jobStore';
import { JobPoller, type JobPollerDeps } from './plugins/jobPoller';
import type { OpenDecisionTargets } from './plugins/jobDecisionRecovery';
import { submitJobCall } from './plugins/jobPool';
import {
  createScanPlugins,
  jobUpdateSender,
  registerPluginIpc,
  registerPluginJobIpc,
  type PluginIpc,
  type PluginJobIpcDeps,
} from './plugins/pluginIpc';
import { createPluginRegistry } from './plugins/registry';
import { registerSettingsHandlers, type SettingsHandlersDeps } from './ipc/settingsHandlers';
import { registerScanAndNotesIpc, type ScanAndNotesIpcDeps } from './scanAndNotesIpc';
import { applyTheme } from './theme';

/** The parts of `ipcMain` the handlers use. */
export type AppIpcMain = ScanAndNotesIpcDeps['ipcMain'] & SettingsHandlersDeps['ipcMain'];

export interface AppIpcDeps {
  ipcMain: AppIpcMain;
  getSettingsStore(): SettingsStore;
  getNotesStore(): NotesStore;
  showOpenDialog: SettingsHandlersDeps['showOpenDialog'];
  getJobStore(): JobStore;
  /** The windows that get `plugin:jobUpdate` pushes. */
  jobUpdateTargets: Parameters<typeof jobUpdateSender>[0];
  runScan?: ScanAndNotesIpcDeps['runScan'];
  openers?: OpenIpcDeps['openers'];
}

/**
 * Registers every handler. Also returns the job poller without starting it:
 * `main.ts` hands its `start` to `startup.ts`, which calls it at launch.
 */
export function registerAppIpc(
  deps: AppIpcDeps,
): ReturnType<typeof registerScanAndNotesIpc> & { jobPoller: JobPoller; jobEndCardsIdle: PluginIpc['jobEndCardsIdle'] } {
  const { ipcMain } = deps;
  // Scans and page opens share one runner, and with it each plugin's latest
  // `describe`.
  const shared: { plugins?: ReturnType<typeof createScanPlugins> } = {};

  // The job store exists only once the stores load, so each call looks it up.
  const jobStore: PluginJobIpcDeps['jobStore'] & JobPollerDeps['jobStore'] = {
    listJobs: () => deps.getJobStore().listJobs(),
    getJob: (key) => deps.getJobStore().getJob(key),
    startJob: (request, spawnRun) => deps.getJobStore().startJob(request, spawnRun),
    setStateIfActive: (key, state) => deps.getJobStore().setStateIfActive(key, state),
    appendHistory: (key, entries) => deps.getJobStore().appendHistory(key, entries),
    applyEventBatch: (key, batch) => deps.getJobStore().applyEventBatch(key, batch),
    markOpened: (key, at) => deps.getJobStore().markOpened(key, at),
  };
  const sendJobUpdate = jobUpdateSender(deps.jobUpdateTargets);
  // Callers ask for a describe only on a request or a poll, after the scan
  // wiring below has built the runner.
  const latestDescribe = (pluginPath: string) => shared.plugins?.runner.latestDescribe(pluginPath) ?? null;
  // One registry, so the describe a user approves in Settings is the one that
  // contributions, job calls and polls fall back to.
  const registry = createPluginRegistry({ getStore: deps.getSettingsStore, latestDescribe });
  const resolveDescribe = registry.resolveDescribe;
  // Set once the plugin channels are registered below. The poller only calls
  // it after a poll, and polling starts at launch, after this function returns.
  let onJobEnded: PluginIpc['onJobEnded'] | null = null;
  const jobPoller = new JobPoller({
    jobPool: { submitJobCall },
    jobStore,
    plugins: { getStore: deps.getSettingsStore, resolveDescribe },
    onUpdate: sendJobUpdate,
    onJobEnded: (job) => onJobEnded?.(job),
  });
  // Card and page `status` results carry the open decisions of waiting jobs.
  const openDecisions: OpenDecisionTargets = { jobStore, jobPoller, pushJobUpdate: sendJobUpdate };

  // The handlers read settings only when a request arrives, and the renderer
  // can only send one after the stores load and the window opens.
  const scan = registerScanAndNotesIpc({
    ipcMain,
    getSettings: () => deps.getSettingsStore().get(),
    getSettingsStore: deps.getSettingsStore,
    getNotesStore: deps.getNotesStore,
    getHostCounts: (remote) => getHostCounts(remote),
    createPlugins: (scannedRepos) => {
      shared.plugins = createScanPlugins({ getStore: deps.getSettingsStore, scannedRepos });
      return { ...shared.plugins, openDecisions };
    },
    ...(deps.runScan === undefined ? {} : { runScan: deps.runScan }),
  });
  registerSettingsIpc({ ipcMain, getStore: deps.getSettingsStore, applyTheme });
  // `registerScanAndNotesIpc` calls `createPlugins` before it returns.
  const plugins = shared.plugins;
  if (plugins === undefined) throw new Error('The scan wiring built no plugin runner.');
  registerSettingsHandlers({
    ipcMain,
    getStore: deps.getSettingsStore,
    showOpenDialog: deps.showOpenDialog,
    // Electron passes an invoke event whose `sender` is the asking window.
    startScan: (event) => scan.startScan((event as { sender: ScanEventTarget }).sender),
    scannedRepos: scan.scannedRepos,
    latestDescribe,
  });
  registerOpenIpc({
    ipcMain,
    knownPaths: scan.knownPaths,
    scannedRepos: scan.scannedRepos,
    ...(deps.openers === undefined ? {} : { openers: deps.openers }),
  });
  registerCommitsIpc({ ipcMain, knownPaths: scan.knownPaths });
  registerOpenExternalIpc({ ipcMain });
  registerRepoPageIpc({ ipcMain, scannedRepos: scan.scannedRepos });
  // Only repos, not the worktree paths `knownPaths` also holds: the app never
  // updates a worktree (ADR-0020 clause 7).
  registerFastForwardIpc({
    ipcMain,
    scannedRepos: scan.scannedRepos,
    getSettings: () => deps.getSettingsStore().get(),
  });
  registerWorktreeDetailsIpc({ ipcMain, scannedRepos: scan.scannedRepos });

  const pluginIpc = registerPluginIpc({
    ipcMain,
    showOpenDialog: deps.showOpenDialog,
    registry,
    listPlugins: () => deps.getSettingsStore().get().plugins,
    runner: plugins.runner,
    scannedRepos: scan.scannedRepos,
    runningScan: scan.running,
    pool: scan.pool,
    lastFinishedScan: scan.lastFinished,
    jobPoller,
    openDecisions,
  });
  onJobEnded = pluginIpc.onJobEnded;
  registerPluginJobIpc({
    ipcMain,
    getStore: deps.getSettingsStore,
    resolveDescribe,
    scannedRepos: scan.scannedRepos,
    jobStore,
    jobPool: { submitJobCall },
    jobPoller,
    sendJobUpdate,
  });
  return { ...scan, jobPoller, jobEndCardsIdle: pluginIpc.jobEndCardsIdle };
}
