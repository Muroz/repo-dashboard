// Wires the scan and notes handlers together, as `main.ts` uses them, so a
// test can drive the real wiring. The notes handlers accept only realpaths
// that the last scan reported, through `createScanIndexes`. Every scan result
// goes through note reconciliation (ADR-0004 clauses 5 and 6) and group
// membership reconciliation (ADR-0040 clause 6) before the renderer hears
// `scanFinished`.

import { registerNotesHandlers, type NotesHandlersDeps, type NotesHandlersIpcMain } from './ipc/notesHandlers';
import type { KnownPaths } from './knownPaths';
import type { SettingsStore } from './persistence/settingsStore';
import { registerScanIpc, type ScanEventTarget, type ScanIpc, type ScanIpcDeps, type ScanIpcMain } from './scan/ipc';
import type { ScanPlugins, ScanResult } from './scan/orchestrator';
import { createScanIndexes } from './scanIndexes';
import type { ScannedRepos } from './scannedRepos';

export interface ScanAndNotesIpcDeps {
  ipcMain: ScanIpcMain & NotesHandlersIpcMain;
  getSettings: ScanIpcDeps['getSettings'];
  getSettingsStore(): Pick<SettingsStore, 'reconcileMemberships'>;
  getNotesStore: NotesHandlersDeps['getStore'];
  runScan?: ScanIpcDeps['runScan'];
  getHostCounts?: ScanIpcDeps['getHostCounts'];
  /**
   * Builds what scans need to call plugins, given the scan state the runner
   * checks each repo against. Leave out for no plugin calls.
   */
  createPlugins?(scannedRepos: ScannedRepos): ScanPlugins;
}

export function registerScanAndNotesIpc(deps: ScanAndNotesIpcDeps): {
  knownPaths: KnownPaths;
  scannedRepos: ScannedRepos;
  startScan(sender: ScanEventTarget): void;
  idle(): Promise<ScanResult | null>;
  running(): Promise<ScanResult | null> | null;
  pool: ScanIpc['pool'];
  lastFinished: ScanIpc['lastFinished'];
} {
  const { knownPaths, scannedRepos, onScanEvent } = createScanIndexes();
  const notes = registerNotesHandlers({ ipcMain: deps.ipcMain, getStore: deps.getNotesStore, scannedRepos });
  // Both run to the end even when the other fails, so a bad notes file never
  // stops a group from following its repo, or the other way round.
  const reconcileAfterScan = async (result: ScanResult): Promise<void> => {
    const [notesDone, groupsDone] = await Promise.allSettled([
      notes.reconcileAfterScan(result),
      (async () => deps.getSettingsStore().reconcileMemberships(result))(),
    ]);
    if (groupsDone.status === 'rejected') {
      console.error('Could not reconcile group membership after the scan', groupsDone.reason);
    }
    if (notesDone.status === 'rejected') throw notesDone.reason;
  };
  const scan = registerScanIpc({
    ipcMain: deps.ipcMain,
    getSettings: deps.getSettings,
    onScanEvent,
    onScanResult: reconcileAfterScan,
    ...(deps.runScan === undefined ? {} : { runScan: deps.runScan }),
    ...(deps.getHostCounts === undefined ? {} : { getHostCounts: deps.getHostCounts }),
    ...(deps.createPlugins === undefined ? {} : { plugins: deps.createPlugins(scannedRepos) }),
  });
  return {
    knownPaths,
    scannedRepos,
    startScan: scan.start,
    idle: scan.idle,
    running: scan.running,
    pool: scan.pool,
    lastFinished: scan.lastFinished,
  };
}
