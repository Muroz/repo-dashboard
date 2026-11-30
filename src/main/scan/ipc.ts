// Wires `scan:start` to `runScan`. It takes its Electron objects as arguments
// so a test can drive it without Electron.

import { IPC_CHANNELS, type ScanEvent, type Settings } from '../../shared/types';
import { runScan as defaultRunScan, type ScanResult } from './orchestrator';

/** The part of a `WebContents` this module uses. */
export interface ScanEventTarget {
  send(channel: string, event: ScanEvent): void;
  isDestroyed(): boolean;
}

/** The part of `ipcMain` this module uses. */
export interface ScanIpcMain {
  on(channel: string, listener: (event: { sender: ScanEventTarget }) => void): unknown;
}

export interface ScanIpcDeps {
  ipcMain: ScanIpcMain;
  getSettings(): Pick<Settings, 'roots' | 'skipList' | 'ignorePatterns'>;
  runScan?: typeof defaultRunScan;
  /** Sees every event the scan emits, even after the window closes. */
  onScanEvent?(event: ScanEvent): void;
}

/**
 * Registers the `scan:start` handler. A request that arrives while a scan is
 * running is dropped, not queued (ADR-0003 clause 7). `idle()` resolves when
 * the running scan, if any, ends.
 */
export function registerScanIpc(deps: ScanIpcDeps): { idle(): Promise<ScanResult | null> } {
  const runScan = deps.runScan ?? defaultRunScan;
  let inFlight: Promise<ScanResult | null> | null = null;

  deps.ipcMain.on(IPC_CHANNELS.scanStart, ({ sender }) => {
    if (inFlight !== null) return;
    const emit = (event: ScanEvent): void => {
      deps.onScanEvent?.(event);
      // The window may close mid-scan; the scan still runs to the end.
      if (!sender.isDestroyed()) sender.send(IPC_CHANNELS.scanEvent, event);
    };
    const run = (async () => {
      let settings: ReturnType<ScanIpcDeps['getSettings']>;
      // Read per scan, never cached, so a Settings edit applies from the next
      // scan. An edit never starts a scan itself.
      try {
        settings = deps.getSettings();
      } catch (error) {
        // Still close the request, so the renderer never waits on it forever.
        console.error('Scan failed: cannot read settings', error);
        emit({ type: 'scanStarted', roots: [] });
        emit({ type: 'scanFinished' });
        return null;
      }
      try {
        const { roots, skipList, ignorePatterns } = settings;
        return await runScan({ roots, skipList, ignorePatterns }, emit);
      } catch (error) {
        console.error('Scan failed', error);
        return null;
      }
    })();
    inFlight = run;
    // Cleared in a callback, not inside `run`: if `getSettings` throws, `run`
    // settles before the assignment above.
    void run.finally(() => {
      inFlight = null;
    });
  });

  return { idle: () => inFlight ?? Promise.resolve(null) };
}
