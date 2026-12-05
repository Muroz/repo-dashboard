// Wires the `plugins:*` channels to the plugin registry. A new path enters the
// registry only from main's own picker, never from the renderer (ADR-0047
// clause 1). The channels that take a path from the renderer, which is
// untrusted, act only when that path is a stored plugin (ADR-0047 clause 8).
// `plugins:openLink` takes a URL instead, and `openPluginLink.ts` checks it
// (ADR-0049 clause 6). This file takes its Electron objects as arguments so a
// test can drive it without Electron, except that `openPluginLink.ts` imports
// Electron itself.

import {
  IPC_CHANNELS,
  type PluginChangeResult,
  type PluginOpenLinkResult,
  type PluginPickResult,
  type PluginRecord,
  type PluginReview,
} from '../../shared/types';
import type { OpenDialogOptions, SettingsHandlersDeps, SettingsHandlersIpcMain } from '../ipc/settingsHandlers';
import { SETTINGS_LIST_CAP, SettingsListCapError } from '../persistence/settingsStore';
import type { ScanPlugins } from '../scan/orchestrator';
import { openPluginLink } from './openPluginLink';
import type { PluginRegistry } from './registry';
import { createPluginRunner, type PluginRunnerDeps } from './runner';
import { ensureShellEnv } from './shellEnv';

/**
 * What scans need to call plugins: the stored plugin list, one runner and the
 * shared login shell environment. Only this file, the orchestrator and the
 * registry may import the runner (ADR-0047 clause 9), so the scan wiring gets
 * it from here.
 */
export function createScanPlugins(deps: PluginRunnerDeps): ScanPlugins {
  return {
    listPlugins: () => deps.getStore().get().plugins,
    runner: createPluginRunner(deps),
    ensureShellEnv,
  };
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

  ipcMain.handle(IPC_CHANNELS.pluginsList, () => deps.listPlugins());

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

  ipcMain.handle(IPC_CHANNELS.pluginsOpenLink, (_event, url): Promise<PluginOpenLinkResult> => openPluginLink(url));
}
