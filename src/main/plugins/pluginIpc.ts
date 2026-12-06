// Wires the `plugins:*` channels to the plugin registry. A new path enters the
// registry only from main's own picker, never from the renderer (ADR-0047
// clause 1). The channels that take a path from the renderer, which is
// untrusted, act only when that path is a stored plugin (ADR-0047 clause 8).
// `plugins:openLink` takes a URL instead, and `openPluginLink.ts` checks it
// (ADR-0049 clause 6). `plugins:openPage` also checks the page id and the repo
// (ADR-0049 clause 14). This file takes its Electron objects as arguments so a
// test can drive it without Electron, except that `openPluginLink.ts` imports
// Electron itself.

import {
  IPC_CHANNELS,
  type PluginChangeResult,
  type PluginContributions,
  type PluginOpenLinkResult,
  type PluginPickResult,
  type PluginRecord,
  type PluginReview,
  type PluginRunResult,
  type PluginStatus,
} from '../../shared/types';
import type { OpenDialogOptions, SettingsHandlersDeps, SettingsHandlersIpcMain } from '../ipc/settingsHandlers';
import { SETTINGS_LIST_CAP, SettingsListCapError } from '../persistence/settingsStore';
import type { ScanPlugins } from '../scan/orchestrator';
import type { ScannedRepos } from '../scannedRepos';
import { openPluginLink } from './openPluginLink';
import type { PluginRegistry } from './registry';
import { createPluginRunner, type PluginRunner, type PluginRunnerDeps } from './runner';
import { ensureShellEnv } from './shellEnv';
import * as statusCache from './statusCache';

/**
 * What scans need to call plugins: the stored plugin list, one runner and the
 * shared login shell environment. Only this file, the orchestrator and the
 * registry may import the runner (ADR-0047 clause 9), so the scan wiring gets
 * it from here. Pass the same `runner` to `registerPluginIpc`, so a page opens
 * against the `describe` that launch or Refresh got.
 */
export function createScanPlugins(deps: PluginRunnerDeps): ScanPlugins & { runner: PluginRunner } {
  return {
    listPlugins: () => deps.getStore().get().plugins,
    runner: createPluginRunner(deps),
    ensureShellEnv,
  };
}

export interface OpenPageDeps {
  /** The plugins stored in `settings.json`. */
  listPlugins(): readonly PluginRecord[];
  runner: Pick<PluginRunner, 'runPlugin' | 'latestDescribe'>;
  /** The current or last finished scan. */
  scannedRepos: Pick<ScannedRepos, 'get'>;
  statusCache: Pick<typeof statusCache, 'set'>;
}

type PageResult = PluginRunResult<PluginStatus>;

const stalePage = (message: string): PageResult => ({ ok: false, kind: 'STALE', message, stderr: '' });

// The runner returns its failures as results. This covers a bug that makes it
// reject, so the page or card still gets an error result.
const callFailed = (error: unknown): PageResult => ({
  ok: false,
  kind: 'SPAWN',
  message: `The plugin call failed: ${error instanceof Error ? error.message : String(error)}`,
  stderr: '',
});

/**
 * Runs the view of the page `pageId` from the plugin at `pluginPath`. The
 * arguments come from the renderer, which is untrusted, so it returns `STALE`
 * before any `runPlugin` call when an argument has the wrong type, when the
 * path is not a stored, enabled plugin, when this session has no `describe`
 * for it or its latest one declares no `repo.page` or `nav.page` with that id
 * and a view, or when the repo doesn't fit the page: a `repo.page` needs a
 * realpath from the latest scan and a `nav.page` takes none (ADR-0047 clause 8,
 * ADR-0049 clause 14). `runPlugin` then checks the hashes again.
 *
 * Page calls skip the scan pool (ADR-0047 clause 14). Opening a `repo.page`
 * also runs each of the plugin's `repo.card` views marked `statusOnRefresh:
 * false` for that repo, and stores every result, errors too, in `statusCache`.
 * It resolves after those card calls end, so the cache is fresh by then; a
 * card call that fails never changes the page result.
 */
export async function openPage(
  deps: OpenPageDeps,
  pluginPath: unknown,
  pageId: unknown,
  repoRealpath?: unknown,
): Promise<PageResult> {
  if (typeof pluginPath !== 'string' || typeof pageId !== 'string') return stalePage('The request names no plugin page.');
  if (repoRealpath !== undefined && typeof repoRealpath !== 'string') return stalePage('The request names no repo.');

  const record = deps.listPlugins().find((plugin) => plugin.path === pluginPath);
  if (record === undefined || !record.enabled || record.approvedHashes === null) {
    return stalePage('The plugin is not stored or not enabled.');
  }
  const describe = deps.runner.latestDescribe(pluginPath);
  const page = describe?.contributions.find(
    (contribution) => (contribution.kind === 'repo.page' || contribution.kind === 'nav.page') && contribution.id === pageId,
  );
  if (describe === null || page === undefined || page.view === undefined) {
    return stalePage("The plugin's latest describe declares no such page.");
  }

  if (page.kind === 'nav.page') {
    if (repoRealpath !== undefined) return stalePage('A nav.page takes no repo.');
    return deps.runner
      .runPlugin({ pluginPath, verb: 'status', viewId: page.view })
      .then((result) => result as PageResult, callFailed);
  }

  if (repoRealpath === undefined || deps.scannedRepos.get(repoRealpath) === undefined) {
    return stalePage('The repo is not in the latest scan.');
  }
  const runView = (viewId: string): Promise<PageResult> =>
    deps.runner.runPlugin({ pluginPath, verb: 'status', viewId, repoRealpath }).then((result) => result as PageResult, callFailed);

  const cardViews = new Set(
    describe.contributions
      .filter((contribution) => contribution.kind === 'repo.card' && contribution.statusOnRefresh === false)
      .flatMap((contribution) => (contribution.view === undefined ? [] : [contribution.view])),
  );
  const cards = Promise.allSettled(
    [...cardViews].map(async (viewId) => {
      deps.statusCache.set({ pluginPath, viewId, repoRealpath }, await runView(viewId));
    }),
  );
  const [result] = await Promise.all([runView(page.view), cards]);
  return result;
}

export const PLUGIN_PICKER_OPTIONS: OpenDialogOptions = { properties: ['openFile', 'openDirectory'] };

const STALE_MESSAGE = 'No plugin is stored at that path.';

export interface PluginIpcDeps {
  ipcMain: SettingsHandlersIpcMain;
  /** `dialog.showOpenDialog`, given the IPC event so the picker opens on the asking window. */
  showOpenDialog: SettingsHandlersDeps['showOpenDialog'];
  registry: PluginRegistry;
  /** The plugins stored in `settings.json`. */
  listPlugins(): PluginRecord[];
  /** The runner `createScanPlugins` made, which holds the latest `describe` of each plugin. */
  runner: OpenPageDeps['runner'] & Pick<PluginRunner, 'nextDescribe'>;
  scannedRepos: OpenPageDeps['scannedRepos'];
  /** The running scan, which settles when it ends, or `null` when no scan runs. */
  runningScan(): Promise<unknown> | null;
}

export interface ContributionsDeps {
  listPlugins(): readonly PluginRecord[];
  runner: Pick<PluginRunner, 'latestDescribe' | 'nextDescribe'>;
  registry: Pick<PluginRegistry, 'reviewedDescribe'>;
  runningScan(): Promise<unknown> | null;
}

/**
 * The contributions of each stored plugin that is enabled and approved, in
 * stored order, from a `describe` main validated (ADR-0047 clause 18). For each
 * plugin it takes the runner's latest `describe`, else the one the user
 * approved at the same hashes. Failing both, while a scan runs, it waits for
 * a valid `describe` of that plugin, for every running one to fail, or for the
 * scan to end, because
 * at launch the scan runs `describe` only once it finds a repo. It never
 * starts a `describe` or any other plugin call (ADR-0047 clause 13). A plugin
 * with no `describe`, or whose `describe` failed, is left out.
 */
export async function pluginContributions(deps: ContributionsDeps): Promise<PluginContributions[]> {
  const plugins = deps.listPlugins().flatMap((record) =>
    record.enabled && record.approvedHashes !== null ? [{ path: record.path, hashes: record.approvedHashes }] : [],
  );
  const found = await Promise.all(
    plugins.map(async ({ path: pluginPath, hashes }): Promise<PluginContributions | null> => {
      const known = deps.runner.latestDescribe(pluginPath) ?? deps.registry.reviewedDescribe(pluginPath, hashes);
      if (known !== null) return { path: pluginPath, contributions: known.contributions };
      const scan = deps.runningScan();
      if (scan === null) return null;
      const wait = deps.runner.nextDescribe(pluginPath);
      const scanEnded = scan.then(
        () => deps.runner.latestDescribe(pluginPath),
        () => deps.runner.latestDescribe(pluginPath),
      );
      try {
        const describe = await Promise.race([wait.settled, scanEnded]);
        return describe === null ? null : { path: pluginPath, contributions: describe.contributions };
      } finally {
        wait.cancel();
      }
    }),
  );
  return found.filter((entry): entry is PluginContributions => entry !== null);
}

export function registerPluginIpc(deps: PluginIpcDeps): void {
  const { ipcMain, registry } = deps;

  // Strict equality with a stored path also refuses every non-string value.
  const storedPath = (value: unknown): string | null =>
    deps.listPlugins().find((plugin) => plugin.path === value)?.path ?? null;

  const staleReview = (value: unknown): PluginReview => ({
    stage: 'refused',
    path: typeof value === 'string' ? value : '',
    error: 'STALE',
    message: STALE_MESSAGE,
  });
  const staleChange: PluginChangeResult = { ok: false, error: 'STALE', message: STALE_MESSAGE };

  // Settings values go to the renderer only through `settings:getPluginSections`,
  // which leaves out the ones the plugin no longer declares.
  ipcMain.handle(IPC_CHANNELS.pluginsList, () => deps.listPlugins().map(({ settings: _settings, ...record }) => record));

  ipcMain.handle(IPC_CHANNELS.pluginsPick, async (event): Promise<PluginPickResult> => {
    const picked = await deps.showOpenDialog(event, PLUGIN_PICKER_OPTIONS);
    const pluginPath = picked.filePaths[0];
    if (picked.canceled || pluginPath === undefined) return { canceled: true };
    let added;
    try {
      added = await registry.addPickedPlugin(pluginPath);
    } catch (error) {
      if (error instanceof SettingsListCapError) {
        return { ok: false, message: `You can add at most ${SETTINGS_LIST_CAP} plugins.` };
      }
      throw error;
    }
    if (!added.ok) return added;
    // A remove may land between the add and this read.
    const plugin = deps.listPlugins().find((record) => record.path === pluginPath);
    return plugin === undefined ? { ok: false, message: STALE_MESSAGE } : { ok: true, plugin };
  });

  ipcMain.handle(IPC_CHANNELS.pluginsReview, async (_event, value): Promise<PluginReview> => {
    const pluginPath = storedPath(value);
    return pluginPath === null ? staleReview(value) : registry.getReview(pluginPath);
  });

  ipcMain.handle(IPC_CHANNELS.pluginsConfirmWarning, async (_event, value): Promise<PluginReview> => {
    const pluginPath = storedPath(value);
    return pluginPath === null ? staleReview(value) : registry.confirmWarning(pluginPath);
  });

  // The registry checks the shape of `hashes` itself.
  ipcMain.handle(IPC_CHANNELS.pluginsApprove, async (_event, value, hashes): Promise<PluginChangeResult> => {
    const pluginPath = storedPath(value);
    return pluginPath === null ? staleChange : registry.approve(pluginPath, hashes);
  });

  ipcMain.handle(IPC_CHANNELS.pluginsDisable, async (_event, value): Promise<PluginChangeResult> => {
    const pluginPath = storedPath(value);
    return pluginPath === null ? staleChange : registry.disable(pluginPath);
  });

  ipcMain.handle(IPC_CHANNELS.pluginsRemove, async (_event, value): Promise<PluginChangeResult> => {
    const pluginPath = storedPath(value);
    return pluginPath === null ? staleChange : registry.remove(pluginPath);
  });

  ipcMain.handle(IPC_CHANNELS.pluginsContributions, (): Promise<PluginContributions[]> =>
    pluginContributions({ listPlugins: deps.listPlugins, runner: deps.runner, registry, runningScan: deps.runningScan }),
  );

  ipcMain.handle(IPC_CHANNELS.pluginsOpenLink, (_event, url): Promise<PluginOpenLinkResult> => openPluginLink(url));

  const pageDeps: OpenPageDeps = { listPlugins: deps.listPlugins, runner: deps.runner, scannedRepos: deps.scannedRepos, statusCache };
  ipcMain.handle(
    IPC_CHANNELS.pluginsOpenPage,
    (_event, pluginPath, pageId, repoRealpath): Promise<PluginRunResult<PluginStatus>> =>
      openPage(pageDeps, pluginPath, pageId, repoRealpath),
  );
}
