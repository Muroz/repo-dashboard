// The notes store's `reconcileAfterScan` and the settings store's
// `reconcileMemberships`, on a real temp folder, and the wiring that runs
// both after every scan.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type GroupMember, type NoteRecord, type ScanEvent } from '../../shared/types';
import { defaultJsonFs, type JsonFs } from '../persistence/atomicJson';
import { createNotesStore } from '../persistence/notesStore';
import { createSettingsStore } from '../persistence/settingsStore';
import type { ScanEventTarget } from '../scan/ipc';
import type { ScanResult } from '../scan/orchestrator';
import { registerScanAndNotesIpc } from '../scanAndNotesIpc';

// Records when each queued write starts and ends, so a test can check that
// a write finished before the renderer heard an event. The queue still runs
// as written.
const queueLog = vi.hoisted((): string[] => []);
vi.mock('../persistence/writeQueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../persistence/writeQueue')>();
  return {
    createWriteQueue: () => {
      const enqueue = actual.createWriteQueue();
      return <T>(task: () => Promise<T>): Promise<T> => {
        queueLog.push('enqueued');
        return enqueue(async () => {
          try {
            return await task();
          } finally {
            queueLog.push('write done');
          }
        });
      };
    },
  };
});

let userDataDir: string;

beforeEach(() => {
  userDataDir = mkdtempSync(path.join(os.tmpdir(), 'notes-reconcile-'));
  queueLog.length = 0;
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
        getSettingsStore: () => ({ reconcileMemberships: async () => false }),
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
        send: (_channel, event) => seen.push({ type: (event as ScanEvent).type, notes: getAll() }),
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
      getSettingsStore: () => ({ reconcileMemberships: async () => false }),
      getNotesStore: () => store,
      runScan: async (_request, emit) => {
        emit({ type: 'scanStarted', roots: ['/code'] });
        emit({ type: 'repoFound', ...other, displayPath: other.path, maybeWorktree: false });
        emit({
          type: 'repoDetails',
          scanId: 1,
          id: other.id,
          details: {
            head: { kind: 'branch', name: 'main' },
            changes: { staged: 0, modified: 0, untracked: 0 },
            upstream: null,
            lastCommit: null,
            remoteUrl: otherRemote,
            webPageUrl: null,
            normalizedRemoteUrl: null,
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

// Repo URLs and realpaths come from scanned repos and may be hostile
// (ADR-0040 clause 10). These carry credentials, a query, mixed case and the
// scp-style form, so a match only holds after `remoteUrl.ts` normalizes them.
const STORED_URL = 'git@GitHub.com:acme/app.git';
const SCANNED_URL = 'https://bot:ghp_secret@github.com/acme/app.git?access_token=leak';
const SCANNED_URL_STRIPPED = 'https://github.com/acme/app.git';

type ScanRepo = ScanResult['repos'][number];
const repo = (realpath: string, remoteUrl: string | null | undefined): ScanRepo => ({
  id: realpath,
  name: path.basename(realpath),
  path: realpath,
  realpath,
  remoteUrl,
});
const scanOf = (...repos: ScanRepo[]): ScanResult => ({ roots: ['/code'], repos, grouped: [], rootErrors: [], dirErrors: [] });

const GROUPS = [
  { id: 'g1', name: 'Work' },
  { id: 'g2', name: 'Side' },
];
const member = (realpath: string, originUrl: string | null, groupId = 'g1'): GroupMember => ({ realpath, originUrl, groupId });

const settingsPath = () => path.join(userDataDir, 'settings.json');
const membersOnDisk = (): GroupMember[] => JSON.parse(readFileSync(settingsPath(), 'utf8')).groupMembers;

async function settingsWithMembers(groupMembers: GroupMember[], fs: JsonFs = defaultJsonFs) {
  writeFileSync(settingsPath(), JSON.stringify({ roots: ['/code'], groups: GROUPS, groupMembers }));
  const store = createSettingsStore({ userDataDir, homeDir: path.join(userDataDir, 'home') }, fs);
  await expect(store.load()).resolves.toMatchObject({ source: 'file' });
  return store;
}

describe('SettingsStore.reconcileMemberships', () => {
  it('moves a record whose realpath is gone to the one repo with the same normalized URL, keeping its group', async () => {
    const store = await settingsWithMembers([member('/code/app', STORED_URL)]);
    await expect(store.reconcileMemberships(scanOf(repo('/code/moved', SCANNED_URL)))).resolves.toBe(true);
    const expected = [member('/code/moved', SCANNED_URL_STRIPPED)];
    expect(store.listGroups().groupMembers).toEqual(expected);
    expect(membersOnDisk()).toEqual(expected);
    expect(readFileSync(settingsPath(), 'utf8')).not.toMatch(/ghp_secret|access_token/);
  });

  it('leaves the record alone when two repos share its URL', async () => {
    const records = [member('/code/app', STORED_URL)];
    const store = await settingsWithMembers(records);
    const scan = scanOf(repo('/code/a', SCANNED_URL), repo('/code/b', 'ssh://git@github.com:22/acme/app/'));
    await expect(store.reconcileMemberships(scan)).resolves.toBe(false);
    expect(store.listGroups().groupMembers).toEqual(records);
    expect(membersOnDisk()).toEqual(records);
  });

  it('keeps the record stored, unchanged, when no repo has its URL', async () => {
    const records = [member('/code/app', STORED_URL)];
    const store = await settingsWithMembers(records);
    await expect(store.reconcileMemberships(scanOf(repo('/code/other', 'git@github.com:acme/other.git')))).resolves.toBe(false);
    expect(store.listGroups().groupMembers).toEqual(records);
    expect(membersOnDisk()).toEqual(records);
  });

  it('leaves a record with a null originUrl alone, even next to a repo with no remote', async () => {
    const records = [member('/code/app', null)];
    const store = await settingsWithMembers(records);
    await expect(store.reconcileMemberships(scanOf(repo('/code/moved', null), repo('/code/x', SCANNED_URL)))).resolves.toBe(false);
    expect(store.listGroups().groupMembers).toEqual(records);
  });

  it('keeps the target repo its own record and leaves the moved one alone, so no realpath has two records', async () => {
    const records = [member('/code/app', STORED_URL, 'g1'), member('/code/moved', null, 'g2')];
    const store = await settingsWithMembers(records);
    await expect(store.reconcileMemberships(scanOf(repo('/code/moved', SCANNED_URL)))).resolves.toBe(false);
    const after = store.listGroups().groupMembers;
    expect(after).toEqual(records);
    expect(new Set(after.map((m) => m.realpath)).size).toBe(after.length);
  });

  it('never rewrites a record whose realpath the scan found, even when its URL now matches another repo', async () => {
    const records = [member('/code/app', STORED_URL)];
    const store = await settingsWithMembers(records);
    const scan = scanOf(repo('/code/app', 'git@github.com:acme/renamed.git'), repo('/code/copy', SCANNED_URL));
    await expect(store.reconcileMemberships(scan)).resolves.toBe(false);
    expect(store.listGroups().groupMembers).toEqual(records);
    expect(membersOnDisk()).toEqual(records);
  });

  it('moves no record while a repo remote is unread, since it could be a second match', async () => {
    const records = [member('/code/app', STORED_URL)];
    const store = await settingsWithMembers(records);
    await expect(store.reconcileMemberships(scanOf(repo('/code/moved', SCANNED_URL), repo('/code/x', undefined)))).resolves.toBe(false);
    expect(store.listGroups().groupMembers).toEqual(records);
  });

  it('moves no record under a folder the scan could not read', async () => {
    const records = [member('/code/locked/app', STORED_URL)];
    const store = await settingsWithMembers(records);
    const scan = { ...scanOf(repo('/code/moved', SCANNED_URL)), dirErrors: ['/code/locked'] };
    await expect(store.reconcileMemberships(scan)).resolves.toBe(false);
    expect(store.listGroups().groupMembers).toEqual(records);
  });
});

describe('the scan wiring and group membership', () => {
  async function wire(opts: {
    members: GroupMember[];
    result: ScanResult;
    settingsFs?: JsonFs;
    getSettingsStore?: () => { reconcileMemberships: (scan: ScanResult) => Promise<boolean> };
  }) {
    writeNotes([saved]);
    const notes = await loadedStore();
    const settings = await settingsWithMembers(opts.members, opts.settingsFs);
    let startScan: ((event: { sender: ScanEventTarget }) => void) | undefined;
    const wiring = registerScanAndNotesIpc({
      ipcMain: { on: (_channel, listener) => (startScan = listener), handle: () => undefined },
      getSettings: () => ({ roots: opts.result.roots, skipList: [], ignorePatterns: [] }),
      getSettingsStore: opts.getSettingsStore ?? (() => settings),
      getNotesStore: () => notes,
      runScan: async (_request, emit) => {
        emit({ type: 'scanStarted', roots: opts.result.roots });
        emit({ type: 'scanFinished' });
        return opts.result;
      },
    });
    // What `settings.json` holds at the moment the renderer hears each event.
    const onDiskAtSend: Partial<Record<ScanEvent['type'], GroupMember[]>> = {};
    const sender: ScanEventTarget = {
      send: (_channel, event) => {
        const { type } = event as ScanEvent;
        queueLog.push(`send ${type}`);
        onDiskAtSend[type] = membersOnDisk();
      },
      isDestroyed: () => false,
    };
    return {
      settings,
      notes,
      onDiskAtSend,
      sends: () => queueLog.filter((entry) => entry.startsWith('send ')),
      scan: async () => {
        queueLog.length = 0;
        startScan!({ sender });
        await wiring.idle();
      },
    };
  }

  it('finishes the reconciled membership write before scanFinished goes to the renderer', async () => {
    const settingsFs: JsonFs = {
      ...defaultJsonFs,
      rename: async (from, to) => {
        await defaultJsonFs.rename(from, to);
        queueLog.push(`renamed ${String(to)}`);
      },
    };
    const t = await wire({
      members: [member('/code/app', STORED_URL)],
      result: scanOf(repo('/code/moved', SCANNED_URL)),
      settingsFs,
    });
    await t.scan();

    // The saved note follows the same repo, so the notes store writes too.
    // Every queued task, notes and settings both, ends before scanFinished.
    expect(queueLog[0]).toBe('send scanStarted');
    expect(queueLog.at(-1)).toBe('send scanFinished');
    const count = (entry: string) => queueLog.filter((e) => e === entry).length;
    expect(count('enqueued')).toBeGreaterThanOrEqual(2);
    expect(count('write done')).toBe(count('enqueued'));
    expect(count(`renamed ${settingsPath()}`)).toBe(1);
    const moved = [member('/code/moved', SCANNED_URL_STRIPPED)];
    expect(t.onDiskAtSend.scanStarted).toEqual([member('/code/app', STORED_URL)]);
    expect(t.onDiskAtSend.scanFinished).toEqual(moved);
    expect(t.settings.listGroups().groupMembers).toEqual(moved);
  });

  it('still reconciles notes and sends scanFinished when the membership write fails', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const t = await wire({
      members: [member('/code/app', STORED_URL)],
      result: movedScan,
      settingsFs: { ...defaultJsonFs, rename: async () => Promise.reject(new Error('disk full')) },
    });
    await t.scan();
    expect(t.sends()).toEqual(['send scanStarted', 'send scanFinished']);
    expect(t.notes.list()).toEqual([moved]);
    expect(t.settings.listGroups().groupMembers).toEqual([member('/code/app', STORED_URL)]);
    expect(errorLog).toHaveBeenCalledWith('Could not reconcile group membership after the scan', expect.any(Error));
  });

  it('still reconciles notes and sends scanFinished when the settings store cannot be reached', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const t = await wire({
      members: [],
      result: movedScan,
      getSettingsStore: () => {
        throw new Error('Stores not initialised');
      },
    });
    await t.scan();
    expect(t.sends()).toEqual(['send scanStarted', 'send scanFinished']);
    expect(t.notes.list()).toEqual([moved]);
    expect(errorLog).toHaveBeenCalledWith('Could not reconcile group membership after the scan', expect.any(Error));
  });

  it('still moves the membership when note reconciliation fails', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const t = await wire({ members: [member('/code/app', STORED_URL)], result: scanOf(repo('/code/moved', SCANNED_URL)) });
    vi.spyOn(t.notes, 'reconcileAfterScan').mockRejectedValueOnce(new Error('notes broken'));
    await t.scan();
    expect(t.sends()).toEqual(['send scanStarted', 'send scanFinished']);
    expect(t.settings.listGroups().groupMembers).toEqual([member('/code/moved', SCANNED_URL_STRIPPED)]);
    expect(errorLog).toHaveBeenCalledWith('Could not reconcile notes after the scan', expect.any(Error));
    expect(errorLog).not.toHaveBeenCalledWith('Could not reconcile group membership after the scan', expect.anything());
  });
});
