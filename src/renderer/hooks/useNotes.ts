import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NoteRecord, NoteSaveResult, NotesApi } from '../../shared/types';

export interface NotesState {
  /** `ready` once `notes.json` has loaded. Editing waits for it, so an edit cannot overwrite an unloaded note. */
  status: 'loading' | 'ready' | 'error';
  /** Note text by realpath, which is also each entry's `id`. */
  texts: ReadonlyMap<string, string>;
  save(realpath: string, text: string): Promise<NoteSaveResult>;
}

// Main attaches a save to the first record with that realpath, so the
// renderer shows that one too.
function textsByRealpath(records: readonly NoteRecord[]): Map<string, string> {
  const texts = new Map<string, string>();
  for (const record of records) if (!texts.has(record.realpath)) texts.set(record.realpath, record.text);
  return texts;
}

/**
 * Loads every note and keeps them by realpath, apart from the scan store. A
 * rescan rebuilds the entries, and each one finds its note again by `id`.
 * Pass a `reloadKey` that changes after each scan: main may have moved notes
 * to new realpaths after a scan, so the hook loads them again.
 */
export function useNotes(api: NotesApi, reloadKey: unknown = 0): NotesState {
  const [status, setStatus] = useState<NotesState['status']>('loading');
  const [texts, setTexts] = useState<ReadonlyMap<string, string>>(() => new Map());
  // Per realpath: the text main last confirmed, and the newest save started.
  const confirmed = useRef(new Map<string, { seq: number; text: string }>());
  const newest = useRef(new Map<string, { seq: number; failed: boolean }>());
  const seq = useRef(0);

  useEffect(() => {
    let live = true;
    const asOf = seq.current;
    api.getNotes().then(
      (records) => {
        if (!live) return;
        // The result may miss a save started after this call, or one main had
        // not written yet. For those realpaths, the text on screen is newer.
        const keepLocal = new Set<string>();
        for (const [realpath, latest] of newest.current) {
          const inFlight = !latest.failed && latest.seq > (confirmed.current.get(realpath)?.seq ?? 0);
          if (latest.seq > asOf || inFlight) keepLocal.add(realpath);
        }
        const loaded = textsByRealpath(records);
        const nextConfirmed = new Map<string, { seq: number; text: string }>();
        for (const [realpath, text] of loaded) if (!keepLocal.has(realpath)) nextConfirmed.set(realpath, { seq: asOf, text });
        for (const realpath of keepLocal) {
          const last = confirmed.current.get(realpath);
          if (last !== undefined) nextConfirmed.set(realpath, last);
        }
        confirmed.current = nextConfirmed;
        setTexts((current) => {
          const next = new Map([...loaded].filter(([realpath]) => !keepLocal.has(realpath)));
          for (const realpath of keepLocal) {
            const text = current.get(realpath);
            if (text !== undefined) next.set(realpath, text);
          }
          return next;
        });
        setStatus('ready');
      },
      () => {
        // A failed reload keeps the notes already shown.
        if (live) setStatus((current) => (current === 'ready' ? current : 'error'));
      },
    );
    return () => {
      live = false;
    };
  }, [api, reloadKey]);

  const save = useCallback(
    (realpath: string, text: string) => {
      const mine = ++seq.current;
      newest.current.set(realpath, { seq: mine, failed: false });
      // Update the text before main replies, so a collapsed card previews it at once.
      setTexts((current) => new Map(current).set(realpath, text));
      const settle = (ok: boolean) => {
        const last = confirmed.current.get(realpath);
        // Main saves in order, but a refused save replies before a queued one.
        if (ok && (last === undefined || mine > last.seq)) confirmed.current.set(realpath, { seq: mine, text });
        const latest = newest.current.get(realpath)!;
        if (latest.seq === mine) latest.failed = !ok;
        // Restore only once the newest save has failed. While it is in flight,
        // the card keeps showing what the user typed last.
        if (!latest.failed) return;
        const restored = confirmed.current.get(realpath)?.text;
        setTexts((current) => {
          const next = new Map(current);
          if (restored === undefined) next.delete(realpath);
          else next.set(realpath, restored);
          return next;
        });
      };
      return api.saveNote({ realpath, text }).then(
        (result) => {
          settle(result.ok);
          return result;
        },
        (error: unknown) => {
          settle(false);
          throw error;
        },
      );
    },
    [api],
  );

  return useMemo(() => ({ status, texts, save }), [status, texts, save]);
}
