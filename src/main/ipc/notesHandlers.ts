// Wires `notes:get-all` and `notes:save` to the notes store. A note belongs to
// a repo by its realpath (ADR-0004 clause 4). The renderer is untrusted, so
// `notes:save` takes only the realpath and the text from it, and reads the
// repo's path and remote from the scan. It takes its Electron objects as
// arguments so a test can drive it without Electron.

import { randomUUID } from 'node:crypto';
import { IPC_CHANNELS, MAX_NOTE_LENGTH, type NoteRecord, type NoteSaveResult } from '../../shared/types';
import { normalizeRemoteUrl } from '../git/remoteUrl';
import type { ReconcileScan } from '../notes/reconcile';
import type { NotesStore } from '../persistence/notesStore';
import { createWriteQueue } from '../persistence/writeQueue';
import type { ScannedRepos } from '../scannedRepos';

/** The part of `ipcMain` this module uses. */
export interface NotesHandlersIpcMain {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): unknown;
}

export interface NotesHandlersDeps {
  ipcMain: NotesHandlersIpcMain;
  getStore(): Pick<NotesStore, 'list' | 'set' | 'reconcileAfterScan'>;
  scannedRepos: Pick<ScannedRepos, 'get'>;
  now?: () => Date;
  newId?: () => string;
}

function remoteFields(
  scanned: string | null | undefined,
  existing: NoteRecord | undefined,
): Pick<NoteRecord, 'normalizedOriginUrl' | 'lastKnownRemote'> {
  // Mid-scan the remote may not be known yet; keep the saved one then.
  if (scanned === undefined) {
    return {
      normalizedOriginUrl: existing?.normalizedOriginUrl ?? null,
      lastKnownRemote: existing?.lastKnownRemote ?? null,
    };
  }
  // ADR-0004 clause 7: only `remoteUrl.ts` parses the URL.
  return { normalizedOriginUrl: scanned === null ? null : normalizeRemoteUrl(scanned), lastKnownRemote: scanned };
}

export interface NotesHandlers {
  /** Pass as `registerScanIpc`'s `onScanResult`. */
  reconcileAfterScan(scan: ReconcileScan): Promise<void>;
}

export function registerNotesHandlers(deps: NotesHandlersDeps): NotesHandlers {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;
  // Finding the record and saving it must run as one step. Otherwise two
  // quick saves of a new note both miss the record and create two of them.
  // Reconciling runs in the same queue, so it cannot move a note onto a repo
  // between a save's lookup and its write, which would leave two notes there.
  const serial = createWriteQueue();

  deps.ipcMain.handle(IPC_CHANNELS.notesGetAll, () => deps.getStore().list());

  deps.ipcMain.handle(IPC_CHANNELS.notesSave, (_event, payload): Promise<NoteSaveResult> => {
    const request = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {};
    const { realpath, text } = request;
    const repo = deps.scannedRepos.get(realpath);
    if (typeof realpath !== 'string' || repo === undefined) {
      return Promise.resolve({ ok: false, code: 'UNKNOWN_REPO' });
    }
    if (typeof text !== 'string') return Promise.resolve({ ok: false, code: 'FAILED' });
    if (text.length > MAX_NOTE_LENGTH) return Promise.resolve({ ok: false, code: 'TOO_LONG' });

    return serial(async (): Promise<NoteSaveResult> => {
      const store = deps.getStore();
      const existing = store.list().find((note) => note.realpath === realpath);
      // Clearing a note that was never saved has nothing to record.
      if (existing === undefined && text === '') return { ok: true, note: null };
      const record: NoteRecord = {
        id: existing?.id ?? newId(),
        realpath,
        ...remoteFields(repo.remoteUrl, existing),
        lastKnownPath: repo.path,
        text,
        updatedAt: now().toISOString(),
      };
      try {
        await store.set(record);
      } catch (error) {
        console.error('Could not save a note', error);
        return { ok: false, code: 'FAILED' };
      }
      // The store strips credentials on save, so return its copy.
      return { ok: true, note: store.list().find((note) => note.id === record.id) ?? record };
    });
  });

  return {
    async reconcileAfterScan(scan) {
      await serial(() => deps.getStore().reconcileAfterScan(scan));
    },
  };
}
