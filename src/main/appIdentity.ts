// Names the app Repo Dashboard while keeping its data where it was.
//
// Electron names the userData folder after the app. Before `productName` was
// set, that name came from package.json `name`, so settings.json and notes.json
// live in `<appData>/repo-dashboard`. Pinning userData to that folder keeps them
// there after the rename (ADR-0004 clause 1).

import path from 'node:path';

export const APP_NAME = 'Repo Dashboard';
export const LEGACY_USERDATA_DIRNAME = 'repo-dashboard';

/** The parts of Electron's `app` this module uses. */
export interface IdentityApp {
  getPath(name: 'appData'): string;
  setPath(name: 'userData', value: string): void;
  setName(name: string): void;
  commandLine: { hasSwitch(name: string): boolean };
}

/** Call before the `ready` event and before anything reads userData. */
export function configureAppIdentity(app: IdentityApp): void {
  // Electron has already pointed userData at `--user-data-dir` when it is
  // given, as the end-to-end tests do. Pinning over it would send them to the
  // real settings and notes.
  if (!app.commandLine.hasSwitch('user-data-dir')) {
    // Set userData before setName so nothing can derive the default from the
    // new name in between. The explicit path then stays at the old folder,
    // whatever the order of later reads.
    app.setPath('userData', path.join(app.getPath('appData'), LEGACY_USERDATA_DIRNAME));
  }
  app.setName(APP_NAME);
}
