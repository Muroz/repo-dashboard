// Spy logs for the end-to-end test in `e2e/readonly-offline.spec.ts`. Each one
// is off unless its environment variable names a file, and always off in a
// packaged app. A log only appends JSON lines to that local file and never
// changes what the app does (ADR-0002 clause 2).
//
// `E2E_HIDDEN_WINDOW` lives here too, because it follows the same rule: tests
// only, and always off in a packaged app.

import { appendFileSync } from 'node:fs';
import type { BrowserWindowConstructorOptions } from 'electron';

/** Names the file that gets one line per git invocation `runGit` spawns. */
export const E2E_GIT_LOG = 'E2E_GIT_LOG';
/** Names the file that gets one line per request the network lockdown blocks. */
export const E2E_NET_LOG = 'E2E_NET_LOG';
/** Names the file that gets one line per plugin or login shell process the app starts. */
export const E2E_SPAWN_LOG = 'E2E_SPAWN_LOG';
/** When `1`, the app keeps its window off the screen and its icon out of the Dock. */
export const E2E_HIDDEN_WINDOW = 'E2E_HIDDEN_WINDOW';

/** A line of the `E2E_SPAWN_LOG` file. */
export interface SpawnLogEntry {
  /** `plugin` for a plugin command `runner.ts` starts, `shellEnv` for the login shell `shellEnv.ts` starts. */
  kind: 'plugin' | 'shellEnv';
  /** The file the app spawns. */
  path: string;
}

export type E2eLogger = (record: unknown) => void;

export interface Runtime {
  versions: { electron?: string };
  defaultApp?: boolean;
}

/**
 * True in a packaged Electron app. Electron sets `process.defaultApp` only when
 * you start an app folder with the `electron` binary, as the e2e test does.
 * It reads only `process`, not the `electron` module, so `runGit` can call it
 * outside Electron, for example in unit tests.
 */
export function isPackagedElectron(runtime: Runtime = process): boolean {
  return runtime.versions.electron !== undefined && runtime.defaultApp !== true;
}

/**
 * Returns `undefined` in a packaged app or when `file` is unset or empty, so
 * the caller can skip logging.
 */
export function e2eLogger(file: string | undefined, packaged = isPackagedElectron()): E2eLogger | undefined {
  if (packaged || file === undefined || file === '') return undefined;
  return (record) => {
    try {
      // Synchronous, so no line is lost when the app quits right after a call.
      appendFileSync(file, `${JSON.stringify(record)}\n`);
    } catch (error) {
      // The test reads the log, so a missing line fails it there.
      console.error(`Could not write the e2e log ${file}`, error);
    }
  };
}

/**
 * Appends `entry` to the `E2E_SPAWN_LOG` file. Does nothing in a packaged app
 * or when the variable is unset or empty, so a normal run keeps no record.
 */
export function recordSpawn(entry: SpawnLogEntry, packaged = isPackagedElectron()): void {
  e2eLogger(process.env[E2E_SPAWN_LOG], packaged)?.(entry);
}

/**
 * True when `E2E_HIDDEN_WINDOW` is exactly `1`. Always false in a packaged
 * app, so a user's app never starts hidden.
 */
export function isE2eHiddenWindow(env: NodeJS.ProcessEnv = process.env, packaged = isPackagedElectron()): boolean {
  return !packaged && env[E2E_HIDDEN_WINDOW] === '1';
}

/**
 * Returns `base` itself unless `isE2eHiddenWindow(env, packaged)` is true. Then
 * it returns a copy that starts hidden. `paintWhenInitiallyHidden` and
 * `backgroundThrottling: false` keep painting, timers and
 * `requestAnimationFrame` running as in a shown window, so screenshots and
 * layout checks still work.
 */
export function windowOptions(
  base: BrowserWindowConstructorOptions,
  env: NodeJS.ProcessEnv = process.env,
  packaged = isPackagedElectron(),
): BrowserWindowConstructorOptions {
  if (!isE2eHiddenWindow(env, packaged)) return base;
  return {
    ...base,
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: { ...base.webPreferences, backgroundThrottling: false },
  };
}

/**
 * A hidden window still leaves the app's icon in the Dock, so an e2e run
 * needs this as well as `windowOptions`. `app.dock` is undefined off macOS.
 */
export function hideDockForE2e(
  app: { dock?: { hide(): void } | undefined },
  env: NodeJS.ProcessEnv = process.env,
  packaged = isPackagedElectron(),
): void {
  if (isE2eHiddenWindow(env, packaged)) app.dock?.hide();
}
