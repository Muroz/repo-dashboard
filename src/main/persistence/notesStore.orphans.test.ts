// The notes store's orphan methods: `listOrphans`, `reattach` and
// `deleteOrphan`, on a real temp folder.

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_NOTE_LENGTH, type NoteRecord } from '../../shared/types';
import { stripCredentials } from '../git/remoteUrl';
import { defaultJsonFs, type JsonFs } from './atomicJson';
import { createNotesStore, NotesStoreError, type ReattachOptions, type ReattachTarget } from './notesStore';

// Wraps the real function, so a test can check the store calls it.
vi.mock('../git/remoteUrl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../git/remoteUrl')>();
  return { ...actual, stripCredentials: vi.fn(actual.stripCredentials) };
});

let userDataDir: string;

beforeEach(() => {
  userDataDir = mkdtempSync(path.join(os.tmpdir(), 'notes-orphans-'));
  vi.mocked(stripCredentials).mockClear();
});

afterEach(() => {
  rmSync(userDataDir, { recursive: true, force: true });
});

const NOW = new Date('2026-11-30T09:00:00.000Z');

const orphan: NoteRecord = {
  id: 'orphan',
  realpath: '/code/gone',
  normalizedOriginUrl: 'github.com/acme/gone',
  lastKnownPath: '/code/gone',
  lastKnownRemote: 'git@github.com:acme/gone.git',
  text: 'orphan text',
  updatedAt: '2026-11-01T00:00:00.000Z',
  orphaned: true,
};

const attachedNote: NoteRecord = {
  id: 'attached',
  realpath: '/code/app',
  normalizedOriginUrl: 'github.com/acme/app',
  lastKnownPath: '/code/app',
  lastKnownRemote: 'git@github.com:acme/app.git',
  text: 'app text',
  updatedAt: '2026-11-02T00:00:00.000Z',
};

const app: ReattachTarget = { realpath: '/code/app', path: '/link/app', remoteUrl: 'git@github.com:acme/app.git' };
const other: ReattachTarget = {
  realpath: '/code/other',
  path: '/code/other',
  remoteUrl: 'https://user:s3cret@GitHub.com/acme/other.git?token=abc',
};

const current = new Set(['/code/app', '/code/other']);
const isCurrent = (realpath: string) => current.has(realpath);

const notesFile = () => path.join(userDataDir, 'notes.json');
const onDisk = (): NoteRecord[] => JSON.parse(readFileSync(notesFile(), 'utf8'));

async function storeWith(records: NoteRecord[], fs: JsonFs = defaultJsonFs) {
  writeFileSync(notesFile(), JSON.stringify(records));
  const store = createNotesStore({ userDataDir }, fs);
  await store.load();
  return store;
}

const reattach = (store: Awaited<ReturnType<typeof storeWith>>, options: Partial<ReattachOptions>) =>
  store.reattach({ noteId: 'orphan', target: other, isCurrent, now: NOW, ...options });

describe('listOrphans', () => {
  it('returns each orphan with its text, last known path and last known remote', async () => {
    const store = await storeWith([orphan, attachedNote]);
    expect(store.listOrphans(isCurrent)).toEqual([orphan]);
  });

  it('leaves out a flagged note whose realpath is a current repo again', async () => {
    const store = await storeWith([{ ...orphan, realpath: '/code/other' }]);
    expect(store.listOrphans(isCurrent)).toEqual([]);
  });

  it('leaves out a note without the flag, even when no current repo has its realpath', async () => {
    const { orphaned: _orphaned, ...unflagged } = orphan;
    const store = await storeWith([unflagged]);
    expect(store.listOrphans(isCurrent)).toEqual([]);
  });
});

describe('reattach', () => {
  it('moves the orphan to the target, with the target realpath, path and stripped URLs', async () => {
    const store = await storeWith([orphan, attachedNote]);
    const expected: NoteRecord = {
      id: 'orphan',
      realpath: '/code/other',
      normalizedOriginUrl: 'github.com/acme/other',
      lastKnownPath: '/code/other',
      lastKnownRemote: 'https://GitHub.com/acme/other.git',
      text: 'orphan text',
      updatedAt: NOW.toISOString(),
    };

    await expect(reattach(store, {})).resolves.toEqual(expected);

    expect(store.list()).toEqual([expected, attachedNote]);
    expect(store.listOrphans(isCurrent)).toEqual([]);
    expect(onDisk()).toEqual([expected, attachedNote]);
    expect(readFileSync(notesFile(), 'utf8')).not.toMatch(/s3cret|token|abc/);
    expect(readdirSync(userDataDir)).toEqual(['notes.json']);
  });

  it('passes the target URL through stripCredentials', async () => {
    const store = await storeWith([orphan]);
    await reattach(store, {});
    expect(stripCredentials).toHaveBeenCalledWith(other.remoteUrl);
  });

  it.each([
    { name: 'no remote', remoteUrl: null },
    { name: 'a remote the scan has not read yet', remoteUrl: undefined },
  ])('stores null URLs for a target with $name', async ({ remoteUrl }) => {
    const store = await storeWith([orphan]);
    const note = await reattach(store, { target: { ...other, remoteUrl } });
    expect(note).toMatchObject({ normalizedOriginUrl: null, lastKnownRemote: null });
  });

  it('writes through a temp file and a rename in userData', async () => {
    const open = vi.fn(defaultJsonFs.open);
    const rename = vi.fn(defaultJsonFs.rename);
    const store = await storeWith([orphan], { ...defaultJsonFs, open, rename });
    await reattach(store, {});
    const tmp = String(open.mock.calls[0]![0]);
    expect(path.dirname(tmp)).toBe(userDataDir);
    expect(rename).toHaveBeenCalledWith(tmp, notesFile());
  });

  describe('when the target already has a note', () => {
    it('refuses with CONFLICT and saves nothing when no mode is given', async () => {
      const store = await storeWith([orphan, attachedNote]);
      const before = readFileSync(notesFile(), 'utf8');
      await expect(reattach(store, { target: app })).rejects.toEqual(new NotesStoreError('CONFLICT'));
      expect(store.list()).toEqual([orphan, attachedNote]);
      expect(readFileSync(notesFile(), 'utf8')).toBe(before);
    });

    it('replace deletes the target note and keeps the orphan text', async () => {
      const store = await storeWith([orphan, attachedNote]);
      await reattach(store, { target: app, mode: 'replace' });
      const expected = {
        id: 'orphan',
        realpath: '/code/app',
        normalizedOriginUrl: 'github.com/acme/app',
        lastKnownPath: '/link/app',
        lastKnownRemote: 'git@github.com:acme/app.git',
        text: 'orphan text',
        updatedAt: NOW.toISOString(),
      };
      expect(store.list()).toEqual([expected]);
      expect(onDisk()).toEqual([expected]);
    });

    it('merge keeps one record with the target text, a blank line, then the orphan text', async () => {
      const store = await storeWith([orphan, attachedNote]);
      await reattach(store, { target: app, mode: 'merge' });
      expect(onDisk()).toEqual([
        expect.objectContaining({ id: 'orphan', realpath: '/code/app', text: 'app text\n\norphan text' }),
      ]);
    });

    it('merges a target note with empty text without asking', async () => {
      const store = await storeWith([orphan, { ...attachedNote, text: '' }]);
      await reattach(store, { target: app });
      expect(onDisk()).toEqual([expect.objectContaining({ id: 'orphan', realpath: '/code/app', text: 'orphan text' })]);
    });

    it('refuses a merge longer than the note limit', async () => {
      const store = await storeWith([orphan, { ...attachedNote, text: 'x'.repeat(MAX_NOTE_LENGTH) }]);
      await expect(reattach(store, { target: app, mode: 'merge' })).rejects.toEqual(new NotesStoreError('TOO_LONG'));
      expect(store.list()).toHaveLength(2);
    });
  });

  it.each([
    { name: 'an unknown id', noteId: 'missing', records: [orphan] },
    { name: 'a note that is not orphaned', noteId: 'attached', records: [orphan, attachedNote] },
    {
      name: 'a flagged note whose repo is current again',
      noteId: 'orphan',
      records: [{ ...orphan, realpath: '/code/other' }],
    },
  ])('refuses $name with NOT_ORPHAN', async ({ noteId, records }) => {
    const store = await storeWith(records);
    await expect(reattach(store, { noteId })).rejects.toEqual(new NotesStoreError('NOT_ORPHAN'));
    expect(store.list()).toEqual(records);
  });

  it('refuses a target that is not a current repo', async () => {
    const store = await storeWith([orphan]);
    const target = { ...other, realpath: '/code/nowhere' };
    await expect(reattach(store, { target })).rejects.toEqual(new NotesStoreError('UNKNOWN_REPO'));
    expect(store.list()).toEqual([orphan]);
  });

  it('keeps memory and the file as they were when the write fails', async () => {
    const rename = vi.fn(async () => Promise.reject(new Error('disk full')));
    const store = await storeWith([orphan], { ...defaultJsonFs, rename });
    const before = readFileSync(notesFile(), 'utf8');
    await expect(reattach(store, {})).rejects.toThrow('disk full');
    expect(store.list()).toEqual([orphan]);
    expect(readFileSync(notesFile(), 'utf8')).toBe(before);
  });
});

describe('deleteOrphan', () => {
  it('removes the record from notes.json', async () => {
    const store = await storeWith([orphan, attachedNote]);
    await store.deleteOrphan('orphan', isCurrent);
    expect(store.list()).toEqual([attachedNote]);
    expect(onDisk()).toEqual([attachedNote]);
    expect(readdirSync(userDataDir)).toEqual(['notes.json']);
  });

  it.each([
    { name: 'a note that is not orphaned', id: 'attached', records: [orphan, attachedNote] },
    { name: 'a flagged note whose repo is current again', id: 'orphan', records: [{ ...orphan, realpath: '/code/app' }] },
    { name: 'an unknown id', id: 'missing', records: [orphan] },
  ])('refuses $name and keeps every record', async ({ id, records }) => {
    const store = await storeWith(records);
    const before = readFileSync(notesFile(), 'utf8');
    await expect(store.deleteOrphan(id, isCurrent)).rejects.toEqual(new NotesStoreError('NOT_ORPHAN'));
    expect(store.list()).toEqual(records);
    expect(readFileSync(notesFile(), 'utf8')).toBe(before);
  });

  it('is the only method that removes a note', () => {
    const store = createNotesStore({ userDataDir });
    expect(Object.keys(store).filter((key) => /delete|remove/i.test(key))).toEqual(['deleteOrphan']);
  });
});
