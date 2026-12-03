// Keeps the app off the network while Show issue and pull request counts is on.
// The app's own request filter lets counts requests through then (ADR-0043), so
// a spec that turns the setting on has to block them itself.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Extra launch arguments and environment variables for `_electron.launch`.
 * Every host name fails to resolve, with no proxy to resolve it instead. The
 * app's git reads its user config from the new folder `homeDir`, which clears
 * the credential helpers, so no test reads your real credentials.
 */
export function blockNetwork(homeDir: string): { args: string[]; env: { HOME: string; XDG_CONFIG_HOME: string } } {
  mkdirSync(homeDir);
  writeFileSync(path.join(homeDir, '.gitconfig'), '[credential]\n\thelper =\n');
  return {
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--no-proxy-server'],
    env: { HOME: homeDir, XDG_CONFIG_HOME: homeDir },
  };
}
