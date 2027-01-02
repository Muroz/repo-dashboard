import * as stylex from '@stylexjs/stylex';
import { createContext, useCallback, useContext, useRef, useState } from 'react';
import { MAX_NOTE_LENGTH, type NoteSaveResult } from '../../shared/types';
import { useDebouncedNoteSave } from '../hooks/useDebouncedNoteSave';
import type { NotesState } from '../hooks/useNotes';
import { toPlainFirstLine } from '../notes/markdown';
import { NoteDialog } from '../notes/NoteDialog';
import { NoteEditor } from '../notes/NoteEditor';
import { controlStyles } from './controlStyles';
import { Disclosure } from './Disclosure';
import { Button } from './patterns/Button';
import { rowStyles } from './rowLayout';
import { NotePreviewSkeleton } from './skeletons/NotePreviewSkeleton';

const styles = stylex.create({
  note: {
    display: 'flex',
    flexDirection: 'column',
    gap: 'var(--space-item)',
  },
  skeleton: {
    flexGrow: 1,
    minWidth: 0,
  },
  toggle: {
    flexShrink: 0,
  },
  preview: {
    alignItems: 'center',
    color: 'var(--color-text-muted)',
    display: 'flex',
    fontSize: 'var(--font-size-sm)',
    gap: 'var(--space-item)',
    minWidth: 0,
  },
  icon: {
    flexShrink: 0,
  },
  message: {
    color: 'var(--color-status-error-fg)',
    fontSize: 'var(--font-size-sm)',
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
  const [open, setOpen] = useState(false);
  // The text the editor last opened with, and a key that remounts it on each
  // open. It outlives a close, so the region collapses with its content.
  const [draft, setDraft] = useState<{ key: number; text: string } | null>(null);
  const [viewing, setViewing] = useState(false);
  const [tooLong, setTooLong] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const latestSave = useRef(0);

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

  const preview = notePreview(saved);
  const openEditor = () => {
    setDraft((last) => ({ key: (last?.key ?? 0) + 1, text: saved }));
    setOpen(true);
  };
  const toggle = (next: boolean) => {
    if (next) {
      openEditor();
    } else {
      flush();
      setOpen(false);
      setTooLong(false);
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
      {/* One row while closed, so the preview and its skeleton take the same
          space (ADR-0019 clause 1). The editor opens inline below it (clause 6). */}
      <div data-testid="note-bar" {...stylex.props(rowStyles.disclosureRow)}>
        <Disclosure
          open={open}
          onToggle={toggle}
          label={open ? 'Close note' : saved === '' ? 'Add note' : 'Edit note'}
          ariaLabel={`${open ? 'Close' : saved === '' ? 'Add' : 'Edit'} note for ${label}`}
          disabled={status !== 'ready'}
          title={status === 'error' ? 'Notes could not load.' : undefined}
          regionTestId="note-editor-region"
          triggerStyle={[controlStyles.button, styles.toggle]}
          regionStyle={rowStyles.below}
        >
          {draft !== null && (
            <NoteEditor key={draft.key} initialText={draft.text} label={label} onChange={onEdit} onBlur={flush} />
          )}
        </Disclosure>
        <span {...stylex.props(rowStyles.shrink, rowStyles.fill, rowStyles.lineHeight)}>
          {!open && saved.trim() !== '' && (
            <Button
              variant="secondary"
              aria-label={`View note for ${label}`}
              onClick={() => setViewing(true)}
              {...stylex.props(styles.toggle)}
            >
              View note
            </Button>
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
        </span>
      </div>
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
          openEditor();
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
