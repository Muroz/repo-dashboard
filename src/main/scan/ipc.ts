// Wires `scan:start` to `runScan`. It takes its Electron objects as arguments
// so a test can drive it without Electron.

import { IPC_CHANNELS, type HostCountsMessage, type PluginCardResult, type ScanEvent, type Settings } from '../../shared/types';
import {
  runScan as defaultRunScan,
  type CardRepo,
  type GetHostCounts,
  type ScanDeps,
  type ScanPlugins,
  type ScanResult,
} from './orchestrator';
import { createPool, DEFAULT_CONCURRENCY, type Pool } from './pool';

/** The last scan that returned, as approval card calls need it (ADR-0059). */
export interface FinishedScan {
  scanId: number;
  /** The repos of `ScanResult.repos`, so no grouped worktree. */
  repos: readonly CardRepo[];
  /** Sends a card result to the window that started the scan, unless that window has closed. */
  sendCardResult(message: PluginCardResult): void;
}

/** The part of a `WebContents` this module uses. */
export interface ScanEventTarget {
  send(channel: string, message: ScanEvent | HostCountsMessage | PluginCardResult): void;
  isDestroyed(): boolean;
}

/** The part of `ipcMain` this module uses. */
export interface ScanIpcMain {
  on(channel: string, listener: (event: { sender: ScanEventTarget }) => void): unknown;
}

export interface ScanIpcDeps {
  ipcMain: ScanIpcMain;
  getSettings(): Pick<Settings, 'roots' | 'skipList' | 'ignorePatterns'> & Partial<Pick<Settings, 'fetchOnRefresh'>>;
  runScan?: typeof defaultRunScan;
  /** Leave out for no issue and pull request counts. */
  getHostCounts?: GetHostCounts;
  /** Leave out for no plugin calls. */
  plugins?: ScanPlugins;
  /** Sees every event the scan emits, even after the window closes. */
  onScanEvent?(event: ScanEvent): void;
  /**
   * Runs after every scan that returns a result, before `scanFinished` goes
   * out. Main passes a step that reconciles notes and group membership, so a
   * renderer that reloads them on `scanFinished` sees the reconciled records.
   */
  onScanResult(result: ScanResult): Promise<void>;
  /** Leave out for a pool of `DEFAULT_CONCURRENCY`. */
  pool?: Pool;
}

export interface ScanIpc {
  /**
   * Starts a scan that streams to `sender`, as a `scan:start` request does.
   * Main calls it after the user adds a root through the folder picker.
   */
  start(sender: ScanEventTarget): void;
  /** Resolves when the running scan, if any, ends, including its `onScanResult` step. */
  idle(): Promise<ScanResult | null>;
  /** The running scan, as `idle` returns it, or `null` when no scan runs. */
  running(): Promise<ScanResult | null> | null;
  /** The one pool every scan runs its git and plugin jobs in. */
  pool: Pool;
  /** The last scan that returned a result, or `null` before the first. */
  lastFinished(): FinishedScan | null;
}

/**
 * Registers the `scan:start` handler. A request that arrives while a scan is
 * running is dropped, not queued (ADR-0003 clause 7), whether it comes from
 * the renderer or from `start`.
 */
export function registerScanIpc(deps: ScanIpcDeps): ScanIpc {
  const runScan = deps.runScan ?? defaultRunScan;
  const pool = deps.pool ?? createPool(DEFAULT_CONCURRENCY);
  let inFlight: Promise<ScanResult | null> | null = null;
  let lastFinished: FinishedScan | null = null;

  const start = (sender: ScanEventTarget): void => {
    if (inFlight !== null) return;
    const emit = (event: ScanEvent): void => {
      deps.onScanEvent?.(event);
      // The window may close mid-scan; the scan still runs to the end.
      if (!sender.isDestroyed()) sender.send(IPC_CHANNELS.scanEvent, event);
    };
    const sendHostCounts = (message: HostCountsMessage): void => {
      if (!sender.isDestroyed()) sender.send(IPC_CHANNELS.scanHostCounts, message);
    };
    const sendCardResult = (message: PluginCardResult): void => {
      if (!sender.isDestroyed()) sender.send(IPC_CHANNELS.pluginCardResult, message);
    };
    const { getHostCounts, plugins } = deps;
    // Cast, so the type checker doesn't narrow it to `null`: only a callback sets it.
    let cardRepos = null as { scanId: number; repos: CardRepo[] } | null;
    const scanDeps: ScanDeps = {
      pool,
      onCardRepos: (scan) => {
        cardRepos = scan;
      },
      ...(getHostCounts === undefined ? {} : { hostCounts: { getHostCounts, send: sendHostCounts } }),
      ...(plugins === undefined ? {} : { plugins: { ...plugins, send: sendCardResult } }),
    };
    const run = (async () => {
      let settings: ReturnType<ScanIpcDeps['getSettings']>;
      // Read per scan, never cached, so a Settings edit applies from the next
      // scan. Only adding a root through the picker starts a scan itself.
      try {
        settings = deps.getSettings();
      } catch (error) {
        // Still close the request, so the renderer never waits on it forever.
        console.error('Scan failed: cannot read settings', error);
        emit({ type: 'scanStarted', roots: [] });
        emit({ type: 'scanFinished' });
        return null;
      }
      const held: ScanEvent[] = [];
      const holdFinished = (event: ScanEvent): void => {
        if (event.type === 'scanFinished') held.push(event);
        else emit(event);
      };
      try {
        const { roots, skipList, ignorePatterns } = settings;
        // Only a saved `true` turns the fetch on (ADR-0002 clause 3).
        const fetchOnRefresh = settings.fetchOnRefresh === true;
        const result = await runScan({ roots, skipList, ignorePatterns, fetchOnRefresh }, holdFinished, scanDeps);
        // Set before `inFlight` settles, so a caller that waited on this scan
        // reads its repos.
        if (cardRepos !== null) lastFinished = { ...cardRepos, sendCardResult };
        try {
          await deps.onScanResult(result);
        } catch (error) {
          console.error('Could not reconcile notes after the scan', error);
        }
        return result;
      } catch (error) {
        console.error('Scan failed', error);
        return null;
      } finally {
        for (const event of held) emit(event);
      }
    })();
    inFlight = run;
    // Cleared in a callback, not inside `run`: if `getSettings` throws, `run`
    // settles before the assignment above.
    void run.finally(() => {
      inFlight = null;
    });
  };

  deps.ipcMain.on(IPC_CHANNELS.scanStart, ({ sender }) => start(sender));

  return {
    start,
    idle: () => inFlight ?? Promise.resolve(null),
    running: () => inFlight,
    pool,
    lastFinished: () => lastFinished,
  };
}
