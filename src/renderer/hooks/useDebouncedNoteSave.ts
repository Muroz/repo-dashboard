import { useCallback, useEffect, useRef } from 'react';

/** How long typing must stop before a note saves. */
export const NOTE_SAVE_DELAY_MS = 750;

export interface DebouncedNoteSave {
  /** Restarts the timer; `save` gets `text` once typing stops. */
  schedule(text: string): void;
  /** Saves the pending text now, if any. */
  flush(): void;
}

/**
 * Debounces note saves so typing does not write `notes.json` on every
 * keystroke. Unmounting flushes, so closing a card mid-edit loses nothing.
 */
export function useDebouncedNoteSave(
  save: (text: string) => void,
  delayMs: number = NOTE_SAVE_DELAY_MS,
): DebouncedNoteSave {
  const saveRef = useRef(save);
  const pending = useRef<{ text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  const flush = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const next = pending.current;
    pending.current = null;
    if (next !== null) saveRef.current(next.text);
  }, []);

  const schedule = useCallback(
    (text: string) => {
      pending.current = { text };
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(flush, delayMs);
    },
    [delayMs, flush],
  );

  useEffect(() => flush, [flush]);

  return { schedule, flush };
}
