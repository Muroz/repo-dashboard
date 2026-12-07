// The part of startup that runs after Electron's `ready` event. It takes its
// Electron calls as arguments so a test can drive it without Electron.

import type { PluginRecord, Theme } from '../shared/types';
import type { StoreDirs } from './persistence/paths';
import { ensureShellEnv } from './plugins/shellEnv';

export interface StartupDeps {
  dirs: StoreDirs;
  initStores(dirs: StoreDirs): Promise<void>;
  /** The saved theme. Called only after `initStores` resolves. */
  getTheme(): Theme;
  /** The saved plugins. Called only after `initStores` resolves. */
  getPlugins(): PluginRecord[];
  applyTheme(theme: Theme): void;
  /** `JobPoller.start`, which polls the stored jobs of enabled version 1 plugins. */
  startJobPoller(): Promise<void>;
  createWindow(): void;
  showErrorBox(title: string, content: string): void;
  quit(): void;
}

/** Resolves `true` when it opened the window, `false` when it quit. */
export async function openWhenStoresLoad(deps: StartupDeps): Promise<boolean> {
  try {
    await deps.initStores(deps.dirs);
  } catch (error) {
    // Quit rather than run on defaults: a later save would overwrite settings
    // that exist but could not be read.
    console.error('Could not load saved settings and notes', error);
    deps.showErrorBox(
      'Repo Dashboard could not start',
      `Could not read the saved settings and notes in ${deps.dirs.userDataDir}.\n\n${String(error)}`,
    );
    deps.quit();
    return false;
  }
  // Not awaited: the window shouldn't wait on a slow shell. With no plugin
  // enabled, the shell never starts (ADR-0047 clauses 12 and 16).
  if (deps.getPlugins().some((plugin) => plugin.enabled)) void ensureShellEnv();
  // With no enabled version 1 plugin, the poller reads no jobs.json and runs
  // no timer (ADR-0057 clause 15). A plugin approved later starts its own
  // jobs' polling.
  if (deps.getPlugins().some((plugin) => plugin.enabled && plugin.approvedHashes !== null && plugin.protocolVersion === 1)) {
    deps.startJobPoller().catch((error: unknown) => console.error('Could not start polling the stored jobs', error));
  }
  // Before the window exists, so its first paint already uses the saved
  // theme (ADR-0017 clause 9).
  deps.applyTheme(deps.getTheme());
  deps.createWindow();
  return true;
}
