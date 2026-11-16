// The part of startup that runs after Electron's `ready` event. It takes its
// Electron calls as arguments so a test can drive it without Electron.

import type { StoreDirs } from './persistence/paths';

export interface StartupDeps {
  dirs: StoreDirs;
  initStores(dirs: StoreDirs): Promise<void>;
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
  deps.createWindow();
  return true;
}
