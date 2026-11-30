import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useRef } from 'react';
import { noteExtensions } from './extensions';
import { useNoteLinkClick } from './NoteLinks';
import { noteContentClass } from './noteStyles';

export interface NoteViewProps {
  /** The note's Markdown, as stored in `notes.json`. */
  text: string;
  /** Names the note for screen readers. */
  label?: string;
  'data-testid'?: string;
}

/**
 * Renders a note's Markdown, read-only. It never renders raw HTML or loads an
 * image (see `noteExtensions`), and a link opens only through main.
 */
export function NoteView({ text, label, 'data-testid': testId }: NoteViewProps) {
  const onClick = useNoteLinkClick();
  const editor = useEditor({
    extensions: noteExtensions(),
    content: text,
    editable: false,
    injectCSS: false,
    editorProps: {
      attributes: {
        class: noteContentClass(false),
        ...(label === undefined ? {} : { 'aria-label': label }),
      },
    },
  });

  const shown = useRef(text);
  useEffect(() => {
    if (editor === null || shown.current === text) return;
    shown.current = text;
    editor.commands.setContent(text, { emitUpdate: false });
  }, [editor, text]);

  return <EditorContent editor={editor} onClick={onClick} data-testid={testId} />;
}
