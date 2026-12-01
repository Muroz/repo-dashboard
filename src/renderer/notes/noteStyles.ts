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
    paddingBlock: 4,
    paddingInline: 8,
  },
});

/** The class string for a Tiptap `editorProps.attributes.class`. */
export function noteContentClass(editable: boolean): string {
  // Chromium matches :focus-visible on any focus of an editable element, so a
  // click shows the ring too.
  return stylex.props(noteStyles.content, editable && noteStyles.editable, editable && controlStyles.focusRing).className ?? '';
}
