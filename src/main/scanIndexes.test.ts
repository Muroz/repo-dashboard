import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type NoteSaveResult, type ScanEvent } from '../shared/types';
import { createNotesStore } from './persistence/notesStore';
import type { ScanEventTarget } from './scan/ipc';
import { registerScanAndNotesIpc } from './scanAndNotesIpc';

let userDataDir: string;

beforeEach(() => {
  userDataDir = mkdtempSync(path.join(os.tmpdir(), 'scan-indexes-'));
});

afterEach(() => {
  rmSync(userDataDir, { recursive: true, force: true });
});

const SCAN: ScanEvent[] = [
  { type: 'scanStarted', roots: ['/code'] },
  {
    type: 'repoFound',
    id: '/real/app',
    name: 'app',
    path: '/code/app',
    realpath: '/real/app',
    displayPath: '/code/app',
    maybeWorktree: false,
  },
  { type: 'scanFinished' },
];

// Uses the wiring `main.ts` uses: the scan feeds `onScanEvent`, and the notes
// handlers read `scannedRepos`.
async function setup() {
  const store = createNotesStore({ userDataDir });
  await store.load();
  let startScan: ((event: { sender: ScanEventTarget }) => void) | undefined;
  let saveHandler: ((event: unknown, payload: unknown) => unknown) | undefined;
  const { knownPaths, idle } = registerScanAndNotesIpc({
    ipcMain: {
      on: (_channel, listener) => (startScan = listener),
      handle: (channel, listener) => channel === IPC_CHANNELS.notesSave && (saveHandler = listener),
    },
    getSettings: () => ({ roots: ['/code'], skipList: [], ignorePatterns: [] }),
    getSettingsStore: () => ({ reconcileMemberships: async () => false }),
    getNotesStore: () => store,
    runScan: async (_request, emit) => {
      for (const event of SCAN) emit(event);
      return { roots: ['/code'], repos: [], grouped: [], rootErrors: [], dirErrors: [] };
    },
  });
  return {
    knownPaths,
    runScan: async () => {
      startScan!({ sender: { send: vi.fn(), isDestroyed: () => false } });
      await idle();
    },
    save: () => saveHandler!({}, { realpath: '/real/app', text: 'hello' }) as Promise<NoteSaveResult>,
  };
}

describe('createScanIndexes', () => {
  it('refuses a note before any scan, as the handlers trust only the scan', async () => {
    const t = await setup();
    await expect(t.save()).resolves.toEqual({ ok: false, code: 'UNKNOWN_REPO' });
  });

  it('feeds each scan event to both indexes, so a save and an open action both accept the repo', async () => {
    const t = await setup();
    await t.runScan();
    await expect(t.save()).resolves.toMatchObject({ ok: true, note: { realpath: '/real/app', text: 'hello' } });
    expect(t.knownPaths.isKnownPath('/code/app')).toBe(true);
  });
});
