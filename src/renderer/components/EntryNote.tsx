import * as stylex from '@stylexjs/stylex';
import { createContext, useCallback, useContext, useId, useRef, useState } from 'react';
import { MAX_NOTE_LENGTH, type NoteSaveResult } from '../../shared/types';
import { useDebouncedNoteSave } from '../hooks/useDebouncedNoteSave';
import type { NotesState } from '../hooks/useNotes';
import { toPlainFirstLine } from '../notes/markdown';
import { NoteDialog } from '../notes/NoteDialog';
import { NoteEditor } from '../notes/NoteEditor';
import { rowStyles } from './rowLayout';
import { NotePreviewSkeleton } from './skeletons/NotePreviewSkeleton';

const styles = stylex.create({
  note: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  skeleton: {
    flexGrow: 1,
    minWidth: 0,
  },
  toggle: {
    flexShrink: 0,
    font: 'inherit',
    fontSize: 12,
    paddingBlock: 2,
    paddingInline: 8,
  },
  preview: {
    alignItems: 'center',
    color: '#555',
    display: 'flex',
    fontSize: 12,
    gap: 4,
    minWidth: 0,
  },
  icon: {
    flexShrink: 0,
  },
  message: {
    color: '#b00020',
    fontSize: 12,
  },
});

const NotesContext = createContext<NotesState | null>(null);

/** Gives every `EntryNote` below it the loaded notes and the save call. `App` passes `useNotes`. */
export const NotesProvider = NotesContext.Provider;

/** The preview's length cap, so a long first line cannot widen the card. */
export const PREVIEW_LENGTH = 80;

/**
 * The first line with text, as plain text without Markdown syntax, cut to
 * `PREVIEW_LENGTH` with an ellipsis. Empty when the note is blank.
 */
export function notePreview(text: string): string {
  const line = toPlainFirstLine(text);
  return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH - 1)}…` : line;
}

const FAILURE_MESSAGES: Record<Exclude<NoteSaveResult, { ok: true }>['code'], string> = {
  UNKNOWN_REPO: 'This repo is not in the current scan, so the note was not saved. Refresh and try again.',
  TOO_LONG: `The note is too long to save. Keep it to ${MAX_NOTE_LENGTH} characters or fewer.`,
  FAILED: 'Could not save the note.',
};

export interface EntryNoteProps {
  /** The entry's `id`, which is the repo's realpath. */
  realpath: string;
  /** Names the repo in the button label, for screen readers. */
  label: string;
}

/**
 * A rich text note for one entry, stored as Markdown. Collapsed, it shows the
 * note's first line as plain text, and View note opens the whole note in a
 * dialog. The toggle opens an editor in place. Edits save after typing stops,
 * and at once when the editor loses focus.
 */
export function EntryNote({ realpath, label }: EntryNoteProps) {
  const notes = useContext(NotesContext);
  if (notes === null) throw new Error('EntryNote needs a NotesProvider');
  const { save: saveNote, status, texts } = notes;
  const saved = texts.get(realpath) ?? '';
  // The text the editor opened with; `null` while the note is collapsed.
  const [draft, setDraft] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);
  const [tooLong, setTooLong] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const latestSave = useRef(0);
  const editorId = useId();

  const save = useCallback(
    (text: string) => {
      const request = ++latestSave.current;
      // A slow earlier save must not overwrite the message from a newer one.
      const show = (next: string | null) => {
        if (request === latestSave.current) setMessage(next);
      };
      saveNote(realpath, text).then(
        (result) => show(result.ok ? null : FAILURE_MESSAGES[result.code]),
        () => show(FAILURE_MESSAGES.FAILED),
      );
    },
    [saveNote, realpath],
  );
  const { schedule, flush } = useDebouncedNoteSave(save);

  const open = draft !== null;
  const preview = notePreview(saved);
  const toggle = () => {
    if (open) {
      flush();
      setDraft(null);
      setTooLong(false);
    } else {
      setDraft(saved);
    }
  };

  const onEdit = (markdown: string) => {
    // Main refuses a note over the limit, so the editor keeps the last text
    // that fits as the pending save and says why the rest did not save.
    const over = markdown.length > MAX_NOTE_LENGTH;
    setTooLong(over);
    if (!over) schedule(markdown);
  };

  const shownMessage = tooLong ? FAILURE_MESSAGES.TOO_LONG : message;

  return (
    <div data-testid="entry-note" {...stylex.props(styles.note)}>
      {/* One fixed row, so the preview and its skeleton take the same space (ADR-0019 clause 1). */}
      <div data-testid="note-bar" {...stylex.props(rowStyles.row)}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? editorId : undefined}
          aria-label={`${open ? 'Close' : saved === '' ? 'Add' : 'Edit'} note for ${label}`}
          disabled={status !== 'ready'}
          title={status === 'error' ? 'Notes could not load.' : undefined}
          onClick={toggle}
          {...stylex.props(styles.toggle)}
        >
          {open ? 'Close note' : saved === '' ? 'Add note' : 'Edit note'}
        </button>
        {!open && saved.trim() !== '' && (
          <button
            type="button"
            aria-label={`View note for ${label}`}
            onClick={() => setViewing(true)}
            {...stylex.props(styles.toggle)}
          >
            View note
          </button>
        )}
        {status === 'loading' && (
          <span {...stylex.props(styles.skeleton)}>
            <NotePreviewSkeleton />
          </span>
        )}
        {!open && preview !== '' && (
          <span data-testid="note-preview" title={toPlainFirstLine(saved)} {...stylex.props(styles.preview)}>
            <NoteIcon />
            <span {...stylex.props(rowStyles.truncate)}>{preview}</span>
          </span>
        )}
      </div>
      {open && <NoteEditor id={editorId} initialText={draft} label={label} onChange={onEdit} onBlur={flush} />}
      {shownMessage !== null && (
        <span role="alert" {...stylex.props(styles.message)}>
          {shownMessage}
        </span>
      )}
      <NoteDialog
        open={viewing}
        onOpenChange={setViewing}
        label={label}
        text={saved}
        onEdit={() => {
          setViewing(false);
          setDraft(saved);
        }}
      />
    </div>
  );
}

function NoteIcon() {
  return (
    <svg
      aria-hidden="true"
      data-testid="note-icon"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      {...stylex.props(styles.icon)}
    >
      <path d="M2 1.5h6l2 2v7H2z M4 5h4 M4 7h4 M4 9h2" />
    </svg>
  );
}
