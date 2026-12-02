import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  IPC_CHANNELS,
  MAX_NOTE_LENGTH,
  type NoteDeleteResult,
  type NoteReattachResult,
  type NoteRecord,
  type NoteSaveResult,
} from '../../shared/types';
import { createNotesStore } from '../persistence/notesStore';
import { createWriteQueue } from '../persistence/writeQueue';
import type { ScannedRepo } from '../scannedRepos';
import { registerNotesHandlers, type NotesHandlersDeps } from './notesHandlers';

// The real queue, wrapped so a test can see each task the handlers hand it.
vi.mock('../persistence/writeQueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../persistence/writeQueue')>();
  return { createWriteQueue: vi.fn(() => vi.fn(actual.createWriteQueue())) };
});

let userDataDir: string;

beforeEach(() => {
  userDataDir = mkdtempSync(path.join(os.tmpdir(), 'notes-handlers-'));
});

afterEach(() => {
  rmSync(userDataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

type Handler = (event: unknown, ...args: unknown[]) => unknown;

async function setup(
  repos: Record<string, ScannedRepo> = {},
  store?: ReturnType<NotesHandlersDeps['getStore']>,
) {
  const real = createNotesStore({ userDataDir });
  await real.load();
  const handlers = new Map<string, Handler>();
  let ids = 0;
  const notes = registerNotesHandlers({
    ipcMain: { handle: (channel, listener) => handlers.set(channel, listener) },
    getStore: () => store ?? real,
    scannedRepos: { get: (realpath) => (typeof realpath === 'string' ? repos[realpath] : undefined) },
    now: () => new Date('2026-11-29T12:00:00.000Z'),
    newId: () => `note-${++ids}`,
  });
  const save = (payload: unknown) => handlers.get(IPC_CHANNELS.notesSave)!({}, payload) as Promise<NoteSaveResult>;
  const getAll = () => handlers.get(IPC_CHANNELS.notesGetAll)!({}) as NoteRecord[];
  const listOrphans = () => handlers.get(IPC_CHANNELS.notesListOrphans)!({}) as NoteRecord[];
  const reattach = (payload: unknown) =>
    handlers.get(IPC_CHANNELS.notesReattach)!({}, payload) as Promise<NoteReattachResult>;
  const deleteOrphan = (noteId: unknown) =>
    handlers.get(IPC_CHANNELS.notesDeleteOrphan)!({}, noteId) as Promise<NoteDeleteResult>;
  return {
    store: real,
    handlers,
    save,
    getAll,
    listOrphans,
    reattach,
    deleteOrphan,
    reconcile: notes.reconcileAfterScan,
  };
}

const app: ScannedRepo = { path: '/link/app', remoteUrl: 'git@github.com:acme/app.git' };

describe('notes:save', () => {
  it('creates a record keyed by realpath, with the scanned path and the normalized origin URL', async () => {
    const t = await setup({ '/real/app': app });
    const result = await t.save({ realpath: '/real/app', text: 'hello' });
    const expected: NoteRecord = {
      id: 'note-1',
      realpath: '/real/app',
      normalizedOriginUrl: 'github.com/acme/app',
      lastKnownPath: '/link/app',
      lastKnownRemote: 'git@github.com:acme/app.git',
      text: 'hello',
      updatedAt: '2026-11-29T12:00:00.000Z',
    };
    expect(result).toEqual({ ok: true, note: expected });
    expect(t.getAll()).toEqual([expected]);
  });

  it('edits the same record on a second save', async () => {
    const t = await setup({ '/real/app': app });
    await t.save({ realpath: '/real/app', text: 'one' });
    await t.save({ realpath: '/real/app', text: 'two' });
    expect(t.getAll()).toEqual([expect.objectContaining({ id: 'note-1', text: 'two' })]);
  });

  it('ignores any path or remote the renderer sends and uses the scan', async () => {
    const t = await setup({ '/real/app': app });
    await t.save({
      realpath: '/real/app',
      text: 'x',
      path: '/real/app/.git/hooks',
      remote: 'https://evil.example/x',
      originUrl: 'https://evil.example/x',
    });
    expect(t.getAll()[0]).toMatchObject({ lastKnownPath: '/link/app', lastKnownRemote: app.remoteUrl });
  });

  it('stores a credentialed URL stripped and normalized, and leaves no temp file', async () => {
    const t = await setup({
      '/real/app': { path: '/real/app', remoteUrl: 'https://user:s3cret@GitHub.com/acme/app.git?token=abc' },
    });
    await t.save({ realpath: '/real/app', text: 'x' });
    expect(t.getAll()[0]).toMatchObject({
      normalizedOriginUrl: 'github.com/acme/app',
      lastKnownRemote: 'https://GitHub.com/acme/app.git',
    });
    const raw = readFileSync(path.join(userDataDir, 'notes.json'), 'utf8');
    expect(raw).not.toMatch(/s3cret|token|abc/);
    expect(readdirSync(userDataDir)).toEqual(['notes.json']);
  });

  it('stores null URLs for a repo with no remote', async () => {
    const t = await setup({ '/real/app': { path: '/real/app', remoteUrl: null } });
    await t.save({ realpath: '/real/app', text: 'x' });
    expect(t.getAll()[0]).toMatchObject({ normalizedOriginUrl: null, lastKnownRemote: null });
  });

  it('keeps the saved remote when the scan has not read it yet', async () => {
    const repos: Record<string, ScannedRepo> = { '/real/app': app };
    const t = await setup(repos);
    await t.save({ realpath: '/real/app', text: 'one' });
    repos['/real/app'] = { path: '/real/app', remoteUrl: undefined };
    await t.save({ realpath: '/real/app', text: 'two' });
    expect(t.getAll()[0]).toMatchObject({
      text: 'two',
      lastKnownPath: '/real/app',
      normalizedOriginUrl: 'github.com/acme/app',
      lastKnownRemote: app.remoteUrl,
    });
  });

  it('stores null URLs for a new note when the scan has not read the remote yet', async () => {
    const t = await setup({ '/real/app': { path: '/real/app', remoteUrl: undefined } });
    await t.save({ realpath: '/real/app', text: 'x' });
    expect(t.getAll()[0]).toMatchObject({ normalizedOriginUrl: null, lastKnownRemote: null });
  });

  it('writes nothing for an empty note that was never saved', async () => {
    const t = await setup({ '/real/app': app });
    await expect(t.save({ realpath: '/real/app', text: '' })).resolves.toEqual({ ok: true, note: null });
    expect(readdirSync(userDataDir)).toEqual([]);
  });

  it('saves an emptied note as empty text rather than deleting it', async () => {
    const t = await setup({ '/real/app': app });
    await t.save({ realpath: '/real/app', text: 'x' });
    await t.save({ realpath: '/real/app', text: '' });
    expect(t.getAll()).toEqual([expect.objectContaining({ id: 'note-1', text: '' })]);
  });

  it.each([
    { name: 'a realpath the scan did not report', payload: { realpath: '/elsewhere', text: 'x' } },
    { name: 'a realpath that is not a string', payload: { realpath: 42, text: 'x' } },
    { name: 'a payload that is not an object', payload: 'nope' },
    { name: 'a null payload', payload: null },
  ])('refuses $name and writes nothing', async ({ payload }) => {
    const t = await setup({ '/real/app': app });
    await expect(t.save(payload)).resolves.toEqual({ ok: false, code: 'UNKNOWN_REPO' });
    expect(readdirSync(userDataDir)).toEqual([]);
  });

  it('refuses text that is not a string', async () => {
    const t = await setup({ '/real/app': app });
    await expect(t.save({ realpath: '/real/app', text: { length: 1 } })).resolves.toEqual({ ok: false, code: 'FAILED' });
    expect(readdirSync(userDataDir)).toEqual([]);
  });

  it('refuses text over the limit and accepts text at it', async () => {
    const t = await setup({ '/real/app': app });
    await expect(t.save({ realpath: '/real/app', text: 'x'.repeat(MAX_NOTE_LENGTH + 1) })).resolves.toEqual({
      ok: false,
      code: 'TOO_LONG',
    });
    await expect(t.save({ realpath: '/real/app', text: 'x'.repeat(MAX_NOTE_LENGTH) })).resolves.toMatchObject({
      ok: true,
    });
  });

  it('reports FAILED when the store cannot write', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = {
      ...createNotesStore({ userDataDir }),
      list: () => [],
      set: vi.fn(async () => Promise.reject(new Error('disk full'))),
    };
    const t = await setup({ '/real/app': app }, failing);
    await expect(t.save({ realpath: '/real/app', text: 'x' })).resolves.toEqual({ ok: false, code: 'FAILED' });
    expect(console.error).toHaveBeenCalledWith('Could not save a note', expect.any(Error));
  });

  it('creates one record when two saves of a new note overlap', async () => {
    const t = await setup({ '/real/app': app });
    await Promise.all([t.save({ realpath: '/real/app', text: 'a' }), t.save({ realpath: '/real/app', text: 'ab' })]);
    expect(t.getAll()).toEqual([expect.objectContaining({ id: 'note-1', text: 'ab' })]);
  });

  it('writes two back-to-back saves of one note through the write queue, one after the other in arrival order (ADR-0029)', async () => {
    const real = createNotesStore({ userDataDir });
    await real.load();
    const events: string[] = [];
    let finishFirstWrite!: () => void;
    const firstWrite = new Promise<void>((resolve) => (finishFirstWrite = resolve));
    const slow = {
      ...real,
      set: vi.fn(async (record: NoteRecord) => {
        events.push(`start ${record.text}`);
        if (record.text === 'first') await firstWrite;
        await real.set(record);
        events.push(`end ${record.text}`);
      }),
    };
    const t = await setup({ '/real/app': app }, slow);
    const queued = vi.mocked(createWriteQueue).mock.results.at(-1)!.value as Mock;
    queued.mockClear();

    const first = t.save({ realpath: '/real/app', text: 'first' });
    const second = t.save({ realpath: '/real/app', text: 'second' });
    expect(queued).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(events).toEqual(['start first']));
    finishFirstWrite();
    await Promise.all([first, second]);

    expect(events).toEqual(['start first', 'end first', 'start second', 'end second']);
    expect(real.list()).toEqual([expect.objectContaining({ realpath: '/real/app', text: 'second' })]);
  });

  it('survives a new store instance on the same folder, as after a relaunch', async () => {
    const t = await setup({ '/real/app': app });
    await t.save({ realpath: '/real/app', text: 'remember me' });
    const relaunched = createNotesStore({ userDataDir });
    await relaunched.load();
    expect(relaunched.list()).toEqual(t.getAll());
  });
});

describe('reconcileAfterScan', () => {
  it('runs after a save already queued, so it cannot move a note onto the repo that save attaches to', async () => {
    const t = await setup({ '/real/new': app });
    const old: NoteRecord = {
      id: 'old',
      realpath: '/real/gone',
      normalizedOriginUrl: 'github.com/acme/app',
      lastKnownPath: '/real/gone',
      lastKnownRemote: app.remoteUrl ?? null,
      text: 'old text',
      updatedAt: '2026-11-01T00:00:00.000Z',
    };
    await t.store.set(old);
    const scan = {
      roots: ['/real'],
      repos: [{ id: '/real/new', name: 'new', path: '/real/new', realpath: '/real/new', remoteUrl: app.remoteUrl }],
      grouped: [],
      rootErrors: [],
      dirErrors: [],
    };

    await Promise.all([t.save({ realpath: '/real/new', text: 'new text' }), t.reconcile(scan)]);

    expect(t.getAll()).toEqual([
      { ...old, orphaned: true },
      expect.objectContaining({ id: 'note-1', realpath: '/real/new', text: 'new text' }),
    ]);
  });
});

describe('notes:get-all', () => {
  it('returns an empty list before any note exists', async () => {
    const t = await setup();
    expect(t.getAll()).toEqual([]);
  });
});

describe('orphan channels', () => {
  const orphan: NoteRecord = {
    id: 'orphan',
    realpath: '/real/gone',
    normalizedOriginUrl: 'github.com/acme/gone',
    lastKnownPath: '/real/gone',
    lastKnownRemote: 'git@github.com:acme/gone.git',
    text: 'orphan text',
    updatedAt: '2026-11-01T00:00:00.000Z',
    orphaned: true,
  };
  const { orphaned: _orphaned, ...unflagged } = orphan;
  const attachedNote: NoteRecord = { ...unflagged, id: 'attached', realpath: '/real/app', text: 'app text' };

  async function withNotes(records: NoteRecord[]) {
    const t = await setup({ '/real/app': app });
    for (const record of records) await t.store.set(record);
    return t;
  }

  it('registers no channel that deletes a note other than notes:deleteOrphan', async () => {
    const t = await setup();
    expect([...t.handlers.keys()].filter((channel) => /delete|remove/i.test(channel))).toEqual(['notes:deleteOrphan']);
  });

  it('notes:listOrphans lists notes the scan does not report', async () => {
    const t = await withNotes([orphan, { ...orphan, id: 'back', realpath: '/real/app' }]);
    expect(t.listOrphans()).toEqual([orphan]);
  });

  it('notes:reattach takes the path and remote from the scan, not the renderer', async () => {
    const t = await withNotes([orphan]);
    const result = await t.reattach({
      noteId: 'orphan',
      targetRealpath: '/real/app',
      path: '/evil',
      remoteUrl: 'https://evil.example/x',
    });
    const expected: NoteRecord = {
      id: 'orphan',
      realpath: '/real/app',
      normalizedOriginUrl: 'github.com/acme/app',
      lastKnownPath: '/link/app',
      lastKnownRemote: 'git@github.com:acme/app.git',
      text: 'orphan text',
      updatedAt: '2026-11-29T12:00:00.000Z',
    };
    expect(result).toEqual({ ok: true, note: expected });
    expect(t.getAll()).toEqual([expected]);
    expect(t.listOrphans()).toEqual([]);
  });

  it('notes:reattach answers CONFLICT, then replaces or merges once the renderer sends a mode', async () => {
    const t = await withNotes([orphan, attachedNote]);
    await expect(t.reattach({ noteId: 'orphan', targetRealpath: '/real/app' })).resolves.toEqual({
      ok: false,
      code: 'CONFLICT',
    });
    expect(t.getAll()).toEqual([orphan, attachedNote]);
    await expect(t.reattach({ noteId: 'orphan', targetRealpath: '/real/app', mode: 'merge' })).resolves.toMatchObject({
      ok: true,
      note: { text: 'app text\n\norphan text' },
    });
  });

  it('notes:reattach with replace drops the target note', async () => {
    const t = await withNotes([orphan, attachedNote]);
    await t.reattach({ noteId: 'orphan', targetRealpath: '/real/app', mode: 'replace' });
    expect(t.getAll()).toEqual([expect.objectContaining({ id: 'orphan', text: 'orphan text' })]);
  });

  it.each([
    { name: 'a target the scan did not report', payload: { noteId: 'orphan', targetRealpath: '/elsewhere' }, code: 'UNKNOWN_REPO' },
    { name: 'a target that is not a string', payload: { noteId: 'orphan', targetRealpath: 7 }, code: 'UNKNOWN_REPO' },
    { name: 'a note id that is not a string', payload: { noteId: 1, targetRealpath: '/real/app' }, code: 'NOT_ORPHAN' },
    { name: 'a payload that is not an object', payload: 'nope', code: 'NOT_ORPHAN' },
    { name: 'a note that is not orphaned', payload: { noteId: 'attached', targetRealpath: '/real/app' }, code: 'NOT_ORPHAN' },
    { name: 'an unknown mode', payload: { noteId: 'orphan', targetRealpath: '/real/app', mode: 'both' }, code: 'FAILED' },
  ])('notes:reattach refuses $name with $code and saves nothing', async ({ payload, code }) => {
    const t = await withNotes([orphan, attachedNote]);
    await expect(t.reattach(payload)).resolves.toEqual({ ok: false, code });
    expect(t.getAll()).toEqual([orphan, attachedNote]);
  });

  it('notes:reattach answers TOO_LONG when a merge would pass the limit', async () => {
    const t = await withNotes([orphan, { ...attachedNote, text: 'x'.repeat(MAX_NOTE_LENGTH) }]);
    await expect(t.reattach({ noteId: 'orphan', targetRealpath: '/real/app', mode: 'merge' })).resolves.toEqual({
      ok: false,
      code: 'TOO_LONG',
    });
  });

  it('notes:deleteOrphan removes an orphan', async () => {
    const t = await withNotes([orphan, attachedNote]);
    await expect(t.deleteOrphan('orphan')).resolves.toEqual({ ok: true });
    expect(t.getAll()).toEqual([attachedNote]);
    expect(JSON.parse(readFileSync(path.join(userDataDir, 'notes.json'), 'utf8'))).toEqual([attachedNote]);
  });

  it.each([
    { name: 'a note that is not orphaned', id: 'attached' },
    { name: 'an unknown id', id: 'missing' },
    { name: 'an id that is not a string', id: { id: 'orphan' } },
  ])('notes:deleteOrphan refuses $name', async ({ id }) => {
    const t = await withNotes([orphan, attachedNote]);
    await expect(t.deleteOrphan(id)).resolves.toEqual({ ok: false, code: 'NOT_ORPHAN' });
    expect(t.getAll()).toEqual([orphan, attachedNote]);
  });

  it('both channels report FAILED, and log, when the store cannot write', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const real = createNotesStore({ userDataDir });
    await real.load();
    await real.set(orphan);
    const failing = {
      ...real,
      reattach: vi.fn(async () => Promise.reject(new Error('disk full'))),
      deleteOrphan: vi.fn(async () => Promise.reject(new Error('disk full'))),
    };
    const t = await setup({ '/real/app': app }, failing);
    await expect(t.reattach({ noteId: 'orphan', targetRealpath: '/real/app' })).resolves.toEqual({
      ok: false,
      code: 'FAILED',
    });
    await expect(t.deleteOrphan('orphan')).resolves.toEqual({ ok: false, code: 'FAILED' });
    expect(console.error).toHaveBeenCalledWith('Could not reattach a note', expect.any(Error));
    expect(console.error).toHaveBeenCalledWith('Could not delete a note', expect.any(Error));
  });
});
