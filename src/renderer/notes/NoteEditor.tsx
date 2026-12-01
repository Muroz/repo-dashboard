import * as stylex from '@stylexjs/stylex';
import { Extension, type Editor } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { getMarkdown, noteExtensions } from './extensions';
import { controlStyles } from '../components/controlStyles';
import { isAllowedExternalUrl } from './markdown';
import { useNoteLinkClick } from './NoteLinks';
import { noteContentClass } from './noteStyles';

const styles = stylex.create({
  editor: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-2)',
  },
  toolbar: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'var(--space-1)',
  },
  // Sizes `controlStyles.button` down to a toolbar button.
  tool: {
    borderRadius: 'var(--radius-sm)',
    fontWeight: 'var(--font-weight-regular)',
    minWidth: 'var(--row-height-sm)',
    paddingInline: 'var(--space-3)',
  },
  // Keeps a hover colour, since it replaces the button's border colours.
  toolActive: {
    backgroundColor: 'var(--color-accent-subtle)',
    borderColor: {
      default: 'var(--color-accent)',
      ':hover': 'var(--color-accent-hover)',
    },
  },
  linkBar: {
    alignItems: 'center',
    display: 'flex',
    fontSize: 'var(--font-size-sm)',
    gap: 'var(--space-2)',
  },
  linkInput: {
    flexGrow: 1,
    fontSize: 'var(--font-size-sm)',
    paddingBlock: 'var(--space-1)',
    paddingInline: 'var(--space-3)',
  },
  linkError: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-sm)',
  },
});

export const LINK_SCHEME_MESSAGE = 'A link must start with http://, https:// or mailto:.';

/** Binds Mod-K to the link field. The callback lives in a ref, so the editor never needs rebuilding. */
function linkShortcut(onLink: { current: () => void }) {
  return Extension.create({
    name: 'linkShortcut',
    addKeyboardShortcuts() {
      return {
        'Mod-k': () => {
          onLink.current();
          return true;
        },
      };
    },
  });
}

interface Tool {
  label: string;
  text: ReactNode;
  isActive(editor: Editor): boolean;
  run(editor: Editor): void;
}

const TOOLS: readonly Tool[] = [
  {
    label: 'Bold',
    text: <b>B</b>,
    isActive: (editor) => editor.isActive('bold'),
    run: (editor) => editor.chain().focus().toggleBold().run(),
  },
  {
    label: 'Italic',
    text: <i>I</i>,
    isActive: (editor) => editor.isActive('italic'),
    run: (editor) => editor.chain().focus().toggleItalic().run(),
  },
  ...([1, 2, 3] as const).map(
    (level): Tool => ({
      label: `Heading ${level}`,
      text: `H${level}`,
      isActive: (editor) => editor.isActive('heading', { level }),
      run: (editor) => editor.chain().focus().toggleHeading({ level }).run(),
    }),
  ),
  {
    label: 'Bulleted list',
    text: '•',
    isActive: (editor) => editor.isActive('bulletList'),
    run: (editor) => editor.chain().focus().toggleBulletList().run(),
  },
  {
    label: 'Numbered list',
    text: '1.',
    isActive: (editor) => editor.isActive('orderedList'),
    run: (editor) => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    label: 'Checklist',
    text: '[ ]',
    isActive: (editor) => editor.isActive('taskList'),
    run: (editor) => editor.chain().focus().toggleTaskList().run(),
  },
  {
    label: 'Inline code',
    text: '`',
    isActive: (editor) => editor.isActive('code'),
    run: (editor) => editor.chain().focus().toggleCode().run(),
  },
  {
    label: 'Code block',
    text: '{ }',
    isActive: (editor) => editor.isActive('codeBlock'),
    run: (editor) => editor.chain().focus().toggleCodeBlock().run(),
  },
];

export interface NoteEditorProps {
  /** The stored Markdown the editor starts from. Later changes to it are ignored. */
  initialText: string;
  /** Names the note for screen readers. */
  label: string;
  /**
   * Gets the note as Markdown after each edit. It never runs for a note the
   * user only opened, so an untouched note is never rewritten.
   */
  onChange(markdown: string): void;
  onBlur(): void;
}

/**
 * A rich text editor for one note that reads and writes Markdown. It has
 * toolbar buttons for each supported element, Mod-B and Mod-I for bold and
 * italic, and Mod-K for a link. A plain click on a link places the cursor;
 * Mod-click opens it.
 */
export function NoteEditor({ initialText, label, onChange, onBlur }: NoteEditorProps) {
  const onLinkClick = useNoteLinkClick({ modifierOnly: true });
  const linkInputId = useId();
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const [linkError, setLinkError] = useState(false);
  const openLinkBar = useRef<() => void>(() => {});
  const callbacks = useRef({ onChange, onBlur });
  callbacks.current = { onChange, onBlur };

  const editor = useEditor({
    extensions: [...noteExtensions(), linkShortcut(openLinkBar)],
    content: initialText,
    injectCSS: false,
    // The user opened the note to type in it.
    autofocus: 'end',
    // Re-render on each transaction, so the toolbar shows the marks at the cursor.
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        class: noteContentClass(true),
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': `Note for ${label}`,
      },
    },
    // Loading the note dispatches no transaction, so this runs only for edits.
    onUpdate: ({ editor: changed }) => callbacks.current.onChange(getMarkdown(changed)),
    onBlur: () => callbacks.current.onBlur(),
  });

  openLinkBar.current = () => {
    if (editor === null) return;
    setLinkError(false);
    setLinkDraft((editor.getAttributes('link').href as string | undefined) ?? '');
  };

  const closeLinkBar = () => {
    setLinkDraft(null);
    setLinkError(false);
    editor?.commands.focus();
  };

  const applyLink = () => {
    if (editor === null || linkDraft === null) return;
    const href = linkDraft.trim();
    if (href === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      closeLinkBar();
      return;
    }
    if (!isAllowedExternalUrl(href)) {
      setLinkError(true);
      return;
    }
    const chain = editor.chain().focus().extendMarkRange('link');
    if (editor.state.selection.empty && !editor.isActive('link')) {
      // No text to turn into a link, so the URL becomes the link text.
      chain.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).run();
    } else {
      chain.setLink({ href }).run();
    }
    closeLinkBar();
  };

  const onLinkKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      applyLink();
    } else if (event.key === 'Escape') {
      // Keep a surrounding dialog open; Escape only leaves the link field.
      event.preventDefault();
      event.stopPropagation();
      closeLinkBar();
    }
  };

  return (
    <div {...stylex.props(styles.editor)}>
      <div role="toolbar" aria-label={`Formatting for ${label}`} {...stylex.props(styles.toolbar)}>
        {editor !== null &&
          TOOLS.map((tool) => {
            const active = tool.isActive(editor);
            return (
              <button
                key={tool.label}
                type="button"
                aria-label={tool.label}
                aria-pressed={active}
                title={tool.label}
                // Keep the selection in the editor while the button is pressed.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => tool.run(editor)}
                {...stylex.props(controlStyles.button, controlStyles.focusRing, styles.tool, active && styles.toolActive)}
              >
                {tool.text}
              </button>
            );
          })}
        {editor !== null && (
          <button
            type="button"
            aria-label="Link"
            aria-pressed={editor.isActive('link')}
            title="Link"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => openLinkBar.current()}
            {...stylex.props(
              controlStyles.button,
              controlStyles.focusRing,
              styles.tool,
              editor.isActive('link') && styles.toolActive,
            )}
          >
            Link
          </button>
        )}
      </div>
      {linkDraft !== null && (
        <div {...stylex.props(styles.linkBar)}>
          <label htmlFor={linkInputId}>URL</label>
          <input
            id={linkInputId}
            type="url"
            value={linkDraft}
            placeholder="https://"
            autoFocus
            aria-invalid={linkError}
            onChange={(event) => {
              setLinkDraft(event.target.value);
              setLinkError(false);
            }}
            onKeyDown={onLinkKeyDown}
            {...stylex.props(controlStyles.field, controlStyles.focusRing, styles.linkInput)}
          />
          <button
            type="button"
            onClick={applyLink}
            {...stylex.props(controlStyles.button, controlStyles.focusRing, styles.tool)}
          >
            Apply
          </button>
          <button
            type="button"
            onClick={closeLinkBar}
            {...stylex.props(controlStyles.button, controlStyles.focusRing, styles.tool)}
          >
            Cancel
          </button>
        </div>
      )}
      {linkError && (
        <span role="alert" {...stylex.props(styles.linkError)}>
          {LINK_SCHEME_MESSAGE}
        </span>
      )}
      <EditorContent editor={editor} onClick={onLinkClick} />
    </div>
  );
}
