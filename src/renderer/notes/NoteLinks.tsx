import { createContext, useCallback, useContext, type MouseEvent } from 'react';
import type { NoteLinksApi } from '../../shared/types';
import { isAllowedExternalUrl } from './markdown';

const NoteLinksContext = createContext<NoteLinksApi | null>(null);

/** Gives every note view and editor below it the call that opens a link. `App` passes the preload API. */
export const NoteLinksProvider = NoteLinksContext.Provider;

/**
 * Returns a click handler for an element that holds a rendered note. A click
 * on a link never navigates the window. It opens an http, https or mailto
 * link through main, and does nothing for any other link. Without a
 * `NoteLinksProvider`, links do nothing.
 *
 * Pass `modifierOnly` for an editor, where a plain click places the cursor:
 * then only a Cmd-click or Ctrl-click opens the link.
 */
export function useNoteLinkClick({ modifierOnly = false } = {}): (event: MouseEvent<HTMLElement>) => void {
  const api = useContext(NoteLinksContext);
  return useCallback(
    (event) => {
      const anchor = event.target instanceof Element ? event.target.closest('a') : null;
      if (anchor === null) return;
      event.preventDefault();
      if (modifierOnly && !event.metaKey && !event.ctrlKey) return;
      const href = anchor.getAttribute('href');
      if (api === null || !isAllowedExternalUrl(href)) return;
      api.openNoteLink(href!).then(
        (result) => {
          if (!result.ok) console.error('Could not open a link from a note', result.code);
        },
        (error: unknown) => console.error('Could not open a link from a note', error),
      );
    },
    [api, modifierOnly],
  );
}
