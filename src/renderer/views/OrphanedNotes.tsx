// Lists orphaned notes and lets the user reattach one to a current entry or
// delete it. An orphan is a note whose repo the last scan did not find, and
// that the scan could not safely move to another repo (ADR-0004 clauses 5 and
// 6). This view is the only place a note can be deleted. Main checks every
// request again, so this view only asks and shows the answer.

import * as AlertDialog from '@radix-ui/react-alert-dialog';
import * as Dialog from '@radix-ui/react-dialog';
import * as stylex from '@stylexjs/stylex';
import { useCallback, useEffect, useState } from 'react';
import type {
  NoteDeleteResult,
  NoteReattachResult,
  NoteRecord,
  OrphansApi,
  ReattachMode,
  RepoEntry,
} from '../../shared/types';
import { NoteView } from '../notes/NoteView';

const styles = stylex.create({
  view: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
  },
  help: {
    color: '#555',
    fontSize: 13,
    margin: 0,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    listStyle: 'none',
    margin: 0,
    padding: 0,
  },
  row: {
    borderColor: '#ddd',
    borderRadius: 6,
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    padding: 12,
  },
  text: {
    margin: 0,
    whiteSpace: 'pre-wrap',
  },
  meta: {
    color: '#555',
    display: 'grid',
    fontSize: 13,
    gap: 2,
    gridTemplateColumns: 'max-content 1fr',
    columnGap: 8,
    margin: 0,
  },
  metaValue: {
    fontFamily: 'ui-monospace, monospace',
    margin: 0,
    overflowWrap: 'anywhere',
  },
  actions: {
    display: 'flex',
    gap: 8,
    justifyContent: 'flex-end',
  },
  button: {
    font: 'inherit',
    paddingBlock: 4,
    paddingInline: 10,
  },
  empty: {
    color: '#555',
    fontSize: 13,
    fontStyle: 'italic',
  },
  error: {
    color: '#b00020',
    fontSize: 13,
    margin: 0,
  },
  overlay: {
    backgroundColor: 'rgba(0, 0, 0, 0.3)',
    inset: 0,
    position: 'fixed',
  },
  dialog: {
    backgroundColor: 'white',
    borderRadius: 8,
    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.2)',
    display: 'flex',
    flexDirection: 'column',
    fontFamily: 'system-ui, sans-serif',
    gap: 12,
    left: '50%',
    maxHeight: '80vh',
    maxWidth: 520,
    padding: 20,
    position: 'fixed',
    top: '50%',
    transform: 'translate(-50%, -50%)',
    width: '90vw',
  },
  dialogTitle: {
    fontSize: 16,
    margin: 0,
  },
  targets: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    listStyle: 'none',
    margin: 0,
    overflowY: 'auto',
    padding: 0,
  },
  target: {
    display: 'flex',
    flexDirection: 'column',
    font: 'inherit',
    paddingBlock: 6,
    paddingInline: 10,
    textAlign: 'start',
    width: '100%',
  },
  targetPath: {
    color: '#555',
    fontFamily: 'ui-monospace, monospace',
    fontSize: 12,
  },
  quote: {
    borderInlineStartColor: '#ccc',
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 3,
    margin: 0,
    maxHeight: 240,
    overflowY: 'auto',
    paddingInlineStart: 8,
  },
});

type Pending =
  | { kind: 'pick'; note: NoteRecord }
  | { kind: 'conflict'; note: NoteRecord; target: RepoEntry }
  | { kind: 'delete'; note: NoteRecord };

const FAILED = 'Could not save the change. Try again.';

type RefusalCode =
  | Exclude<NoteReattachResult, { ok: true }>['code']
  | Exclude<NoteDeleteResult, { ok: true }>['code'];

const MESSAGES: Record<RefusalCode, string> = {
  CONFLICT: 'That repo already has a note. Try again and choose Replace or Merge.',
  NOT_ORPHAN: 'That note is no longer an orphan. The list now shows the current orphans.',
  UNKNOWN_REPO: 'That repo is not in the last scan. Refresh and try again.',
  TOO_LONG: 'The merged note would be too long. Choose Replace, or shorten one of the notes first.',
  FAILED,
};

export interface OrphanedNotesViewProps {
  api: OrphansApi;
  /** The current entries, which a note can be reattached to. */
  entries: readonly RepoEntry[];
  /** Note text by entry `id`, to show what a Replace or Merge would change. */
  noteTexts: ReadonlyMap<string, string>;
  /** Changes after each scan, since a scan can orphan a note or bring one back. */
  reloadKey: unknown;
  /** Called after a reattach or delete, so the entries can reload their notes. */
  onNotesChanged(): void;
}

export function OrphanedNotesView({ api, entries, noteTexts, reloadKey, onNotesChanged }: OrphanedNotesViewProps) {
  const [orphans, setOrphans] = useState<NoteRecord[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshes, setRefreshes] = useState(0);

  const refresh = useCallback(() => setRefreshes((count) => count + 1), []);

  useEffect(() => {
    let live = true;
    api.listOrphanedNotes().then(
      (list) => {
        if (!live) return;
        setOrphans(list);
        setLoadError(false);
      },
      (failure: unknown) => {
        console.error('Could not list orphaned notes', failure);
        if (live) setLoadError(true);
      },
    );
    return () => {
      live = false;
    };
  }, [api, reloadKey, refreshes]);

  const close = () => {
    if (!busy) setPending(null);
  };

  /** Runs a request, then closes the dialog and refreshes on success. */
  const run = async <R extends NoteReattachResult | NoteDeleteResult>(
    request: () => Promise<R>,
    onRefused?: (result: Exclude<R, { ok: true }>) => boolean,
  ) => {
    setBusy(true);
    setError(null);
    let result: R;
    try {
      result = await request();
    } catch (failure) {
      console.error('Could not change an orphaned note', failure);
      result = { ok: false, code: 'FAILED' } as R;
    }
    setBusy(false);
    if (result.ok) {
      setPending(null);
      refresh();
      onNotesChanged();
      return;
    }
    const refused = result as Exclude<R, { ok: true }>;
    if (onRefused?.(refused)) return;
    setPending(null);
    setError(MESSAGES[refused.code]);
    if (refused.code === 'NOT_ORPHAN') refresh();
  };

  const reattach = (note: NoteRecord, target: RepoEntry, mode?: ReattachMode) =>
    run(
      () => api.reattachNote(mode === undefined ? { noteId: note.id, targetRealpath: target.id } : { noteId: note.id, targetRealpath: target.id, mode }),
      (refused) => {
        if (refused.code !== 'CONFLICT' || mode !== undefined) return false;
        setPending({ kind: 'conflict', note, target });
        return true;
      },
    );

  const remove = (note: NoteRecord) => run(() => api.deleteOrphanedNote(note.id));

  let body;
  if (loadError) {
    body = (
      <p role="alert" {...stylex.props(styles.error)}>
        Could not read orphaned notes.
      </p>
    );
  } else if (orphans === null) {
    body = <p {...stylex.props(styles.help)}>Loading orphaned notes…</p>;
  } else if (orphans.length === 0) {
    body = <p {...stylex.props(styles.empty)}>No orphaned notes. Every note belongs to a repo from the last scan.</p>;
  } else {
    body = (
      <ul aria-label="Orphaned notes" {...stylex.props(styles.list)}>
        {orphans.map((note) => (
          <li key={note.id} data-testid="orphan" {...stylex.props(styles.row)}>
            {note.text === '' ? (
              <p data-testid="orphan-text" {...stylex.props(styles.text)}>
                <em>Empty note</em>
              </p>
            ) : (
              <NoteView data-testid="orphan-text" text={note.text} />
            )}
            <dl {...stylex.props(styles.meta)}>
              <dt>Last known path</dt>
              <dd data-testid="orphan-path" {...stylex.props(styles.metaValue)}>
                {note.lastKnownPath}
              </dd>
              <dt>Last known remote</dt>
              <dd data-testid="orphan-remote" {...stylex.props(styles.metaValue)}>
                {note.lastKnownRemote ?? 'None'}
              </dd>
            </dl>
            <div {...stylex.props(styles.actions)}>
              <button
                type="button"
                aria-label={`Reattach note from ${note.lastKnownPath}`}
                onClick={() => setPending({ kind: 'pick', note })}
                {...stylex.props(styles.button)}
              >
                Reattach…
              </button>
              <button
                type="button"
                aria-label={`Delete note from ${note.lastKnownPath}`}
                onClick={() => setPending({ kind: 'delete', note })}
                {...stylex.props(styles.button)}
              >
                Delete…
              </button>
            </div>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div {...stylex.props(styles.view)}>
      <p {...stylex.props(styles.help)}>
        A note becomes orphaned when a scan no longer finds its repo and cannot tell which repo it moved to. Reattach it
        to a repo, or delete it.
      </p>
      {error !== null && (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
      {body}

      <Dialog.Root open={pending?.kind === 'pick'} onOpenChange={(open) => !open && close()}>
        <Dialog.Portal>
          <Dialog.Overlay {...stylex.props(styles.overlay)} />
          <Dialog.Content {...stylex.props(styles.dialog)}>
            <Dialog.Title {...stylex.props(styles.dialogTitle)}>Reattach note</Dialog.Title>
            <Dialog.Description {...stylex.props(styles.help)}>
              Choose the repo this note belongs to. It then shows on that repo.
            </Dialog.Description>
            {entries.length === 0 ? (
              <p {...stylex.props(styles.empty)}>No repos from the last scan.</p>
            ) : (
              <ul aria-label="Repos" {...stylex.props(styles.targets)}>
                {entries.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => pending?.kind === 'pick' && void reattach(pending.note, entry)}
                      {...stylex.props(styles.target)}
                    >
                      <span>{entry.name}</span>
                      <span {...stylex.props(styles.targetPath)}>{entry.displayPath}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div {...stylex.props(styles.actions)}>
              <Dialog.Close asChild>
                <button type="button" disabled={busy} {...stylex.props(styles.button)}>
                  Cancel
                </button>
              </Dialog.Close>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <AlertDialog.Root open={pending?.kind === 'conflict'} onOpenChange={(open) => !open && close()}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay {...stylex.props(styles.overlay)} />
          <AlertDialog.Content {...stylex.props(styles.dialog)}>
            <AlertDialog.Title {...stylex.props(styles.dialogTitle)}>
              {pending?.kind === 'conflict' ? `${pending.target.name} already has a note` : 'Repo already has a note'}
            </AlertDialog.Title>
            <AlertDialog.Description {...stylex.props(styles.help)}>
              Replace deletes the current note and keeps this one. Merge keeps both texts in one note, the current
              note first.
            </AlertDialog.Description>
            {pending?.kind === 'conflict' && noteTexts.has(pending.target.id) && (
              <blockquote aria-label="Current note" {...stylex.props(styles.quote)}>
                <NoteView text={noteTexts.get(pending.target.id) ?? ''} />
              </blockquote>
            )}
            <div {...stylex.props(styles.actions)}>
              <AlertDialog.Cancel asChild>
                <button type="button" disabled={busy} {...stylex.props(styles.button)}>
                  Cancel
                </button>
              </AlertDialog.Cancel>
              <button
                type="button"
                disabled={busy}
                onClick={() => pending?.kind === 'conflict' && void reattach(pending.note, pending.target, 'merge')}
                {...stylex.props(styles.button)}
              >
                Merge
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => pending?.kind === 'conflict' && void reattach(pending.note, pending.target, 'replace')}
                {...stylex.props(styles.button)}
              >
                Replace
              </button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>

      <AlertDialog.Root open={pending?.kind === 'delete'} onOpenChange={(open) => !open && close()}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay {...stylex.props(styles.overlay)} />
          <AlertDialog.Content {...stylex.props(styles.dialog)}>
            <AlertDialog.Title {...stylex.props(styles.dialogTitle)}>Delete this note?</AlertDialog.Title>
            <AlertDialog.Description {...stylex.props(styles.help)}>
              The note is removed for good. You cannot undo this.
            </AlertDialog.Description>
            {pending?.kind === 'delete' && pending.note.text !== '' && (
              <blockquote {...stylex.props(styles.quote)}>
                <NoteView text={pending.note.text} />
              </blockquote>
            )}
            <div {...stylex.props(styles.actions)}>
              <AlertDialog.Cancel asChild>
                <button type="button" disabled={busy} {...stylex.props(styles.button)}>
                  Cancel
                </button>
              </AlertDialog.Cancel>
              <button
                type="button"
                disabled={busy}
                onClick={() => pending?.kind === 'delete' && void remove(pending.note)}
                {...stylex.props(styles.button)}
              >
                Delete
              </button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </div>
  );
}
