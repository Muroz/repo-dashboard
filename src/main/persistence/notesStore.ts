// Holds `notes.json` (ADR-0004). The file is a JSON array of note records,
// and every change rewrites the whole file. `reconcileAfterScan` matches notes
// to moved repos through `notes/reconcile.ts`. No method takes a path to
// write, so a caller cannot point a write at a repo (ADR-0004 clause 3).
// `deleteOrphan` is the only method that removes a note, and it refuses any
// note that is not an orphan (ADR-0004 clause 6).

import { mkdir } from 'node:fs/promises';
import { MAX_NOTE_LENGTH, type NoteRecord, type ReattachMode } from '../../shared/types';
import { normalizeRemoteUrl, stripCredentials } from '../git/remoteUrl';
import { reconcileNotes, type ReconcileScan } from '../notes/reconcile';
import { defaultJsonFs, quarantine, readJson, writeJsonAtomic, type JsonFs } from './atomicJson';
import { assertInsideUserData, resolveStorePaths, type StoreDirs } from './paths';
import { createWriteQueue } from './writeQueue';

const isStringOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';

export function isNoteRecord(value: unknown): value is NoteRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    v.id !== '' &&
    typeof v.realpath === 'string' &&
    isStringOrNull(v.normalizedOriginUrl) &&
    typeof v.lastKnownPath === 'string' &&
    isStringOrNull(v.lastKnownRemote) &&
    typeof v.text === 'string' &&
    typeof v.updatedAt === 'string' &&
    (v.orphaned === undefined || v.orphaned === true)
  );
}

// ADR-0004 clause 4 forbids storing a credential, and clause 7 keeps URL
// parsing in `remoteUrl.ts`, so both URL fields go through `stripCredentials`.
const stripNullable = (value: string | null): string | null =>
  value === null ? null : stripCredentials(value);

function withoutCredentials(record: NoteRecord): NoteRecord {
  return {
    ...record,
    normalizedOriginUrl: stripNullable(record.normalizedOriginUrl),
    lastKnownRemote: stripNullable(record.lastKnownRemote),
  };
}

const hasCredentials = (record: NoteRecord): boolean =>
  record.normalizedOriginUrl !== stripNullable(record.normalizedOriginUrl) ||
  record.lastKnownRemote !== stripNullable(record.lastKnownRemote);

/** Says whether a realpath belongs to a repo from the current or last scan. */
export type IsCurrentRepo = (realpath: string) => boolean;

/**
 * A note is an orphan when the last scan that could read its location found
 * no repo for it (`orphaned: true`), and its realpath is not a current repo.
 * The second check keeps a note off the orphan list once its repo is back,
 * before the next reconcile clears the flag.
 */
const isOrphan = (record: NoteRecord, isCurrent: IsCurrentRepo): boolean =>
  record.orphaned === true && !isCurrent(record.realpath);

/** The scanned repo an orphan moves to, as `ScannedRepos` reports it. */
export interface ReattachTarget {
  realpath: string;
  path: string;
  /** `undefined` while the scan has not read the remote yet. */
  remoteUrl: string | null | undefined;
}

export interface ReattachOptions {
  noteId: string;
  target: ReattachTarget;
  /** Required when the target already has a note with text. */
  mode?: ReattachMode | undefined;
  isCurrent: IsCurrentRepo;
  now: Date;
}

export type NotesStoreErrorCode = 'NOT_ORPHAN' | 'UNKNOWN_REPO' | 'CONFLICT' | 'TOO_LONG';

/** A refused `reattach` or `deleteOrphan`. The store saved nothing. */
export class NotesStoreError extends Error {
  constructor(readonly code: NotesStoreErrorCode) {
    super(`Note change refused: ${code}`);
    this.name = 'NotesStoreError';
  }
}

const joinTexts = (texts: readonly string[]): string => texts.filter((text) => text !== '').join('\n\n');

export interface NotesStore {
  readonly file: string;
  /** Reads the file. Call once before the other methods. */
  load(): Promise<{ source: 'file' | 'defaults' | 'recovered'; backupPath?: string }>;
  get(id: string): NoteRecord | undefined;
  /**
   * Adds or replaces the record with the same id, and resolves once it is on
   * disk. It first removes any credentials, query string and fragment from
   * the two URL fields, and sets a field to `null` when it holds an `@` it
   * cannot parse. It leaves a local-path remote unchanged.
   */
  set(record: NoteRecord): Promise<void>;
  list(): NoteRecord[];
  listOrphans(isCurrent: IsCurrentRepo): NoteRecord[];
  /**
   * Moves an orphan to `target`: it takes the target's realpath, path and
   * remote, and loses the orphaned flag. When another note on the target has
   * text, `mode` decides. `replace` deletes that note. `merge` deletes it too,
   * and puts its text, a blank line, then the orphan's text in the orphan's
   * record. Either way the orphan's record and id remain. A note on
   * the target with empty text holds nothing, so it merges without asking.
   * Rejects with a `NotesStoreError` when it refuses, and resolves to the
   * saved record otherwise.
   */
  reattach(options: ReattachOptions): Promise<NoteRecord>;
  /** Deletes an orphan. Rejects with `NOT_ORPHAN` for any other id. */
  deleteOrphan(id: string, isCurrent: IsCurrentRepo): Promise<void>;
  /**
   * Matches every note to the repos `scan` found, using `reconcileNotes`, and
   * saves the result when anything changed. Resolves `true` when it saved.
   */
  reconcileAfterScan(scan: ReconcileScan): Promise<boolean>;
}

export function createNotesStore(
  dirs: Pick<StoreDirs, 'userDataDir'>,
  fs: JsonFs = defaultJsonFs,
): NotesStore {
  const { userDataDir, notesFile } = resolveStorePaths(dirs);
  const enqueue = createWriteQueue();
  let notes: Map<string, NoteRecord> | null = null;

  const loaded = (): Map<string, NoteRecord> => {
    if (notes === null) throw new Error('Notes not loaded; call load() first');
    return notes;
  };

  // Writes `next` and only then makes it current, so a failed write leaves
  // memory matching the file.
  const persist = async (next: Map<string, NoteRecord>): Promise<void> => {
    assertInsideUserData(notesFile, userDataDir);
    await mkdir(userDataDir, { recursive: true });
    await writeJsonAtomic(notesFile, [...next.values()], fs);
    notes = next;
  };

  return {
    file: notesFile,

    async load() {
      const result = await readJson(notesFile, fs);
      if (
        result.kind === 'ok' &&
        Array.isArray(result.value) &&
        result.value.every(isNoteRecord) &&
        // A Map keeps only the last record per id, so duplicates would lose notes.
        new Set(result.value.map((record) => record.id)).size === result.value.length
      ) {
        const records = result.value;
        const cleaned = new Map(records.map((record) => [record.id, withoutCredentials(record)]));
        notes = cleaned;
        // ADR-0004 clause 6 lets only the user delete a note, so an older file
        // with a credentialed URL gets cleaned and rewritten, not quarantined.
        if (records.some(hasCredentials)) await enqueue(() => persist(cleaned));
        return { source: 'file' };
      }
      notes = new Map();
      if (result.kind === 'missing') return { source: 'defaults' };
      const backupPath =
        result.kind === 'corrupt' ? result.backupPath : await quarantine(notesFile, fs);
      return { source: 'recovered', backupPath };
    },

    get(id) {
      const record = loaded().get(id);
      return record && { ...record };
    },

    set(record) {
      loaded();
      if (!isNoteRecord(record)) return Promise.reject(new Error('Invalid note record'));
      const copy = withoutCredentials(record);
      return enqueue(() => persist(new Map(loaded()).set(copy.id, copy)));
    },

    list() {
      return [...loaded().values()].map((record) => ({ ...record }));
    },

    listOrphans(isCurrent) {
      return [...loaded().values()].filter((record) => isOrphan(record, isCurrent)).map((record) => ({ ...record }));
    },

    reattach({ noteId, target, mode, isCurrent, now }) {
      loaded();
      return enqueue(async () => {
        const orphan = loaded().get(noteId);
        if (orphan === undefined || !isOrphan(orphan, isCurrent)) throw new NotesStoreError('NOT_ORPHAN');
        if (!isCurrent(target.realpath)) throw new NotesStoreError('UNKNOWN_REPO');
        const onTarget = [...loaded().values()].filter((record) => record.realpath === target.realpath);
        const hasText = onTarget.some((record) => record.text !== '');
        if (hasText && mode === undefined) throw new NotesStoreError('CONFLICT');
        const text = mode === 'replace' ? orphan.text : joinTexts([...onTarget.map((r) => r.text), orphan.text]);
        if (text.length > MAX_NOTE_LENGTH) throw new NotesStoreError('TOO_LONG');

        // ADR-0004 clause 7: `remoteUrl.ts` parses the URL and strips credentials.
        const remote = target.remoteUrl ?? null;
        const { orphaned: _orphaned, ...rest } = orphan;
        const record: NoteRecord = {
          ...rest,
          realpath: target.realpath,
          lastKnownPath: target.path,
          normalizedOriginUrl: remote === null ? null : normalizeRemoteUrl(remote),
          lastKnownRemote: remote === null ? null : stripCredentials(remote),
          text,
          updatedAt: now.toISOString(),
        };
        const next = new Map(loaded());
        for (const replaced of onTarget) next.delete(replaced.id);
        next.set(record.id, withoutCredentials(record));
        await persist(next);
        return { ...next.get(record.id)! };
      });
    },

    deleteOrphan(id, isCurrent) {
      loaded();
      return enqueue(async () => {
        const record = loaded().get(id);
        if (record === undefined || !isOrphan(record, isCurrent)) throw new NotesStoreError('NOT_ORPHAN');
        const next = new Map(loaded());
        next.delete(id);
        await persist(next);
      });
    },

    reconcileAfterScan(scan) {
      loaded();
      // Inside the queue, so it reconciles the notes as the last save left them.
      return enqueue(async () => {
        const { notes: next, changed } = reconcileNotes([...loaded().values()], scan);
        if (!changed) return false;
        await persist(new Map(next.map((record) => [record.id, withoutCredentials(record)])));
        return true;
      });
    },
  };
}
