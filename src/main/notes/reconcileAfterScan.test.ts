// The notes store's `reconcileAfterScan`, on a real temp folder, and the
// wiring that runs it after every scan.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type NoteRecord, type ScanEvent } from '../../shared/types';
import { defaultJsonFs, type JsonFs } from '../persistence/atomicJson';
import { createNotesStore } from '../persistence/notesStore';
import type { ScanEventTarget } from '../scan/ipc';
import type { ScanResult } from '../scan/orchestrator';
import { registerScanAndNotesIpc } from '../scanAndNotesIpc';

let userDataDir: string;

beforeEach(() => {
  userDataDir = mkdtempSync(path.join(os.tmpdir(), 'notes-reconcile-'));
});

afterEach(() => {
  rmSync(userDataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const saved: NoteRecord = {
  id: 'n1',
  realpath: '/code/app',
  normalizedOriginUrl: 'github.com/acme/app',
  lastKnownPath: '/code/app',
  lastKnownRemote: 'git@github.com:acme/app.git',
  text: 'hello',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

const movedScan: ScanResult = {
  roots: ['/code'],
  repos: [{ id: '/code/moved', name: 'moved', path: '/code/moved', realpath: '/code/moved', remoteUrl: 'git@github.com:acme/app.git' }],
  grouped: [],
  rootErrors: [],
  dirErrors: [],
};

const moved: NoteRecord = { ...saved, realpath: '/code/moved', lastKnownPath: '/code/moved' };

function writeNotes(records: unknown[]): string {
  const file = path.join(userDataDir, 'notes.json');
  writeFileSync(file, JSON.stringify(records));
  return file;
}

async function loadedStore(fs: JsonFs = defaultJsonFs) {
  const store = createNotesStore({ userDataDir }, fs);
  await store.load();
  return store;
}

describe('NotesStore.reconcileAfterScan', () => {
  it('saves the reconciled notes through the atomic write, which leaves no temp file', async () => {
    writeNotes([saved]);
    const open = vi.fn(defaultJsonFs.open);
    const rename = vi.fn(defaultJsonFs.rename);
    const store = await loadedStore({ ...defaultJsonFs, open, rename });

    await expect(store.reconcileAfterScan(movedScan)).resolves.toBe(true);

    expect(store.list()).toEqual([moved]);
    expect(readdirSync(userDataDir)).toEqual(['notes.json']);
    // A temp file next to the target, then a rename over it (ADR-0004 clause 2).
    const tmp = String(open.mock.calls[0]![0]);
    expect(path.dirname(tmp)).toBe(userDataDir);
    expect(rename).toHaveBeenCalledWith(tmp, path.join(userDataDir, 'notes.json'));
    const relaunched = await loadedStore();
    expect(relaunched.list()).toEqual([moved]);
  });

  it('round-trips the orphaned flag', async () => {
    writeNotes([saved]);
    const store = await loadedStore();
    await store.reconcileAfterScan({ ...movedScan, repos: [] });
    expect(JSON.parse(readFileSync(path.join(userDataDir, 'notes.json'), 'utf8'))).toEqual([{ ...saved, orphaned: true }]);
    expect((await loadedStore()).list()).toEqual([{ ...saved, orphaned: true }]);
  });

  it('writes nothing when nothing changed', async () => {
    writeNotes([moved]);
    const open = vi.fn(defaultJsonFs.open);
    const store = await loadedStore({ ...defaultJsonFs, open });
    await expect(store.reconcileAfterScan(movedScan)).resolves.toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps every note when the scan found nothing', async () => {
    writeNotes([saved, { ...saved, id: 'n2', realpath: '/x', lastKnownPath: '/x' }]);
    const store = await loadedStore();
    await store.reconcileAfterScan({ ...movedScan, repos: [] });
    expect(store.list()).toHaveLength(2);
    expect((await loadedStore()).list()).toHaveLength(2);
  });

  it('leaves the file and memory as they were when the write fails', async () => {
    const file = writeNotes([saved]);
    const before = readFileSync(file, 'utf8');
    const rename = vi.fn(async () => Promise.reject(new Error('disk full')));
    const store = await loadedStore({ ...defaultJsonFs, rename });
    await expect(store.reconcileAfterScan(movedScan)).rejects.toThrow('disk full');
    expect(store.list()).toEqual([saved]);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(readdirSync(userDataDir)).toEqual(['notes.json']);
  });

  it('rejects before load', () => {
    const store = createNotesStore({ userDataDir });
    expect(() => store.reconcileAfterScan(movedScan)).toThrow('Notes not loaded');
  });

  it('quarantines a file whose orphaned flag is not true', async () => {
    writeNotes([{ ...saved, orphaned: false }]);
    const store = createNotesStore({ userDataDir });
    await expect(store.load()).resolves.toMatchObject({ source: 'recovered' });
  });
});

describe('the scan and notes wiring', () => {
  function setup(result: ScanResult) {
    return (async () => {
      writeNotes([saved]);
      const store = await loadedStore();
      let startScan: ((event: { sender: ScanEventTarget }) => void) | undefined;
      const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
      const wiring = registerScanAndNotesIpc({
        ipcMain: {
          on: (_channel, listener) => (startScan = listener),
          handle: (channel, listener) => handlers.set(channel, listener),
        },
        getSettings: () => ({ roots: result.roots, skipList: [], ignorePatterns: [] }),
        getNotesStore: () => store,
        runScan: async (_request, emit) => {
          emit({ type: 'scanStarted', roots: result.roots });
          emit({ type: 'scanFinished' });
          return result;
        },
      });
      // What `notes:get-all` returns at the moment the renderer hears each event.
      const seen: { type: ScanEvent['type']; notes: NoteRecord[] }[] = [];
      const getAll = () => handlers.get(IPC_CHANNELS.notesGetAll)!({}) as NoteRecord[];
      const sender: ScanEventTarget = {
        send: (_channel, event) => seen.push({ type: event.type, notes: getAll() }),
        isDestroyed: () => false,
      };
      return {
        seen,
        scan: async () => {
          startScan!({ sender });
          await wiring.idle();
        },
      };
    })();
  }

  it('moves the note before the renderer hears scanFinished', async () => {
    const t = await setup(movedScan);
    await t.scan();
    expect(t.seen).toEqual([
      { type: 'scanStarted', notes: [saved] },
      { type: 'scanFinished', notes: [moved] },
    ]);
  });

  it('reconciles again on a rescan', async () => {
    const t = await setup(movedScan);
    await t.scan();
    await t.scan();
    expect(t.seen.at(-1)).toEqual({ type: 'scanFinished', notes: [moved] });
  });

  it('lists the orphan a scan leaves, then reattaches it to a repo that scan found', async () => {
    writeNotes([saved]);
    const store = await loadedStore();
    let startScan: ((event: { sender: ScanEventTarget }) => void) | undefined;
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const other = { id: '/code/other', name: 'other', path: '/code/other', realpath: '/code/other' };
    const otherRemote = 'git@github.com:acme/other.git';
    const wiring = registerScanAndNotesIpc({
      ipcMain: {
        on: (_channel, listener) => (startScan = listener),
        handle: (channel, listener) => handlers.set(channel, listener),
      },
      getSettings: () => ({ roots: ['/code'], skipList: [], ignorePatterns: [] }),
      getNotesStore: () => store,
      runScan: async (_request, emit) => {
        emit({ type: 'scanStarted', roots: ['/code'] });
        emit({ type: 'repoFound', ...other, displayPath: other.path, maybeWorktree: false });
        emit({
          type: 'repoDetails',
          id: other.id,
          details: {
            head: { kind: 'branch', name: 'main' },
            changes: { staged: 0, modified: 0, untracked: 0 },
            upstream: null,
            lastCommit: null,
            remoteUrl: otherRemote,
            webPageUrl: null,
            worktrees: [],
            projectTypes: [],
          },
        });
        emit({ type: 'scanFinished' });
        return { roots: ['/code'], repos: [{ ...other, remoteUrl: otherRemote }], grouped: [], rootErrors: [], dirErrors: [] };
      },
    });
    startScan!({ sender: { send: () => {}, isDestroyed: () => false } });
    await wiring.idle();

    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    expect(invoke(IPC_CHANNELS.notesListOrphans)).toEqual([{ ...saved, orphaned: true }]);
    await expect(invoke(IPC_CHANNELS.notesReattach, { noteId: 'n1', targetRealpath: '/code/other' })).resolves.toMatchObject({
      ok: true,
      note: { realpath: '/code/other', normalizedOriginUrl: 'github.com/acme/other', lastKnownRemote: otherRemote },
    });
    expect(invoke(IPC_CHANNELS.notesListOrphans)).toEqual([]);
    await expect(invoke(IPC_CHANNELS.notesDeleteOrphan, 'n1')).resolves.toEqual({ ok: false, code: 'NOT_ORPHAN' });
  });

  it('orphans nothing when every root failed', async () => {
    const t = await setup({ ...movedScan, repos: [], rootErrors: ['/code'] });
    await t.scan();
    expect(t.seen.at(-1)).toEqual({ type: 'scanFinished', notes: [saved] });
  });
});
