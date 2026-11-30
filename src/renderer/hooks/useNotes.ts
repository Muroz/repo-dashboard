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
 * Loads every note once and keeps them by realpath, apart from the scan
 * store. A rescan rebuilds the entries, and each one finds its note again
 * by `id`.
 */
export function useNotes(api: NotesApi): NotesState {
  const [status, setStatus] = useState<NotesState['status']>('loading');
  const [texts, setTexts] = useState<ReadonlyMap<string, string>>(() => new Map());
  // Per realpath: the text main last confirmed, and the newest save started.
  const confirmed = useRef(new Map<string, { seq: number; text: string }>());
  const newest = useRef(new Map<string, { seq: number; failed: boolean }>());
  const seq = useRef(0);

  useEffect(() => {
    let live = true;
    api.getNotes().then(
      (records) => {
        if (!live) return;
        const loaded = textsByRealpath(records);
        confirmed.current = new Map([...loaded].map(([realpath, text]) => [realpath, { seq: 0, text }]));
        setTexts(loaded);
        setStatus('ready');
      },
      () => {
        if (live) setStatus('error');
      },
    );
    return () => {
      live = false;
    };
  }, [api]);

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
