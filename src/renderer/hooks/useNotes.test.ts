// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NoteRecord, NoteSaveResult, NotesApi } from '../../shared/types';
import { useNotes } from './useNotes';

afterEach(() => {
  vi.restoreAllMocks();
});

const record = (realpath: string, text: string, id = text): NoteRecord => ({
  id,
  realpath,
  normalizedOriginUrl: null,
  lastKnownPath: realpath,
  lastKnownRemote: null,
  text,
  updatedAt: '2026-11-29T12:00:00.000Z',
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function loaded(records: NoteRecord[], saveNote: NotesApi['saveNote'] = vi.fn()) {
  const api: NotesApi = { getNotes: async () => records, saveNote };
  const hook = renderHook(() => useNotes(api));
  await act(async () => {});
  return hook;
}

const OK: NoteSaveResult = { ok: true, note: null };

describe('useNotes', () => {
  it('keeps the first record when several share a realpath, as main does', async () => {
    const { result } = await loaded([record('/a', 'first'), record('/a', 'second'), record('/b', 'other')]);
    expect(result.current.status).toBe('ready');
    expect(result.current.texts.get('/a')).toBe('first');
    expect(result.current.texts.get('/b')).toBe('other');
  });

  it.each([
    { name: 'resolves', settle: (d: ReturnType<typeof deferred<NoteRecord[]>>) => d.resolve([record('/a', 'x')]) },
    { name: 'rejects', settle: (d: ReturnType<typeof deferred<NoteRecord[]>>) => d.reject(new Error('ipc down')) },
  ])('changes no state when getNotes $name after unmount', async ({ settle }) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pending = deferred<NoteRecord[]>();
    const { result, unmount } = renderHook(() => useNotes({ getNotes: () => pending.promise, saveNote: vi.fn() }));
    const before = result.current;
    unmount();
    await act(async () => settle(pending));
    expect(result.current).toBe(before);
    expect(result.current.status).toBe('loading');
    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'resolves', settle: (d: ReturnType<typeof deferred<NoteRecord[]>>) => d.resolve([record('/a', 'stale')]) },
    { name: 'rejects', settle: (d: ReturnType<typeof deferred<NoteRecord[]>>) => d.reject(new Error('ipc down')) },
  ])('ignores an older getNotes call that $name after the api changes', async ({ settle }) => {
    const stale = deferred<NoteRecord[]>();
    const { result, rerender } = renderHook(({ api }) => useNotes(api), {
      initialProps: { api: { getNotes: () => stale.promise, saveNote: vi.fn() } as NotesApi },
    });
    rerender({ api: { getNotes: async () => [record('/a', 'fresh')], saveNote: vi.fn() } });
    await act(async () => {});
    await act(async () => settle(stale));
    expect(result.current.status).toBe('ready');
    expect(result.current.texts.get('/a')).toBe('fresh');
  });

  it('shows the new text before main replies and keeps it after a good save', async () => {
    const reply = deferred<NoteSaveResult>();
    const { result } = await loaded([record('/a', 'old')], () => reply.promise);
    let saving!: Promise<NoteSaveResult>;
    act(() => {
      saving = result.current.save('/a', 'new');
    });
    expect(result.current.texts.get('/a')).toBe('new');
    await act(async () => {
      reply.resolve(OK);
      await saving;
    });
    expect(result.current.texts.get('/a')).toBe('new');
  });

  it.each([
    { name: 'UNKNOWN_REPO', reply: (d: ReturnType<typeof deferred<NoteSaveResult>>) => d.resolve({ ok: false, code: 'UNKNOWN_REPO' }) },
    { name: 'TOO_LONG', reply: (d: ReturnType<typeof deferred<NoteSaveResult>>) => d.resolve({ ok: false, code: 'TOO_LONG' }) },
    { name: 'FAILED', reply: (d: ReturnType<typeof deferred<NoteSaveResult>>) => d.resolve({ ok: false, code: 'FAILED' }) },
    { name: 'a rejected call', reply: (d: ReturnType<typeof deferred<NoteSaveResult>>) => d.reject(new Error('ipc down')) },
  ])('restores the confirmed text after $name', async ({ reply }) => {
    const pending = deferred<NoteSaveResult>();
    const { result } = await loaded([record('/a', 'old')], () => pending.promise);
    let saving!: Promise<NoteSaveResult>;
    act(() => {
      saving = result.current.save('/a', 'new');
    });
    await act(async () => {
      reply(pending);
      await saving.catch(() => {});
    });
    expect(result.current.texts.get('/a')).toBe('old');
  });

  it('removes the text again when the first save of a new note fails', async () => {
    const { result } = await loaded([], async () => ({ ok: false, code: 'FAILED' }));
    await act(async () => {
      await result.current.save('/a', 'new');
    });
    expect(result.current.texts.has('/a')).toBe(false);
  });

  it('keeps the newest text while it is in flight, even when an older save fails', async () => {
    const replies = [deferred<NoteSaveResult>(), deferred<NoteSaveResult>()];
    const saveNote = vi.fn<NotesApi['saveNote']>();
    for (const reply of replies) saveNote.mockReturnValueOnce(reply.promise);
    const { result } = await loaded([record('/a', 'old')], saveNote);
    act(() => {
      void result.current.save('/a', 'one');
      void result.current.save('/a', 'two');
    });
    await act(async () => replies[0]!.resolve({ ok: false, code: 'FAILED' }));
    expect(result.current.texts.get('/a')).toBe('two');
  });

  it('shows an older save that succeeds after the newest one was refused', async () => {
    const older = deferred<NoteSaveResult>();
    const saveNote = vi
      .fn<NotesApi['saveNote']>()
      .mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce({ ok: false, code: 'TOO_LONG' });
    const { result } = await loaded([record('/a', 'old')], saveNote);
    await act(async () => {
      void result.current.save('/a', 'one');
      await result.current.save('/a', 'two');
    });
    expect(result.current.texts.get('/a')).toBe('old');
    await act(async () => older.resolve(OK));
    expect(result.current.texts.get('/a')).toBe('one');
  });

  it('keeps other realpaths when one save fails', async () => {
    const { result } = await loaded([record('/a', 'a'), record('/b', 'b')], async () => ({ ok: false, code: 'FAILED' }));
    await act(async () => {
      await result.current.save('/a', 'changed');
    });
    expect(Object.fromEntries(result.current.texts)).toEqual({ '/a': 'a', '/b': 'b' });
  });
});
