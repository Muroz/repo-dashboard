import * as stylex from '@stylexjs/stylex';
import { controlStyles } from '../components/controlStyles';

/**
 * Styles for the element ProseMirror edits or renders into. The page's CSP
 * blocks the `<style>` tag Tiptap would inject, so the editors pass
 * `injectCSS: false` and these give the same text wrapping.
 */
export const noteStyles = stylex.create({
  content: {
    fontSize: 13,
    overflowWrap: 'break-word',
    // ProseMirror needs this to keep spaces and line breaks as typed.
    whiteSpace: 'pre-wrap',
  },
  editable: {
    borderColor: '#bbb',
    borderStyle: 'solid',
    borderWidth: 1,
    minHeight: 80,
    // Was 4px, which no layout token equals, so it snaps to `--space-item`
    // (8px), the nearest (ADR-0075 clause 8).
    paddingBlock: 'var(--space-item)',
    paddingInline: 'var(--space-item)',
  },
});

/**
 * A plain class on every note body. Tiptap draws a task list's checkboxes
 * itself, outside React, so `noteContent.css` styles them through this class.
 */
export const NOTE_CONTENT_CLASS = 'note-content';

/** The class string for a Tiptap `editorProps.attributes.class`. */
export function noteContentClass(editable: boolean): string {
  // Chromium matches :focus-visible on any focus of an editable element, so a
  // click shows the ring too.
  const atomic = stylex.props(noteStyles.content, editable && noteStyles.editable, editable && controlStyles.focusRing);
  return [NOTE_CONTENT_CLASS, atomic.className ?? ''].join(' ').trim();
}
