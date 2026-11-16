// Holds `notes.json` (ADR-0004). The file is a JSON array of note records,
// and every change rewrites the whole file. Matching notes to moved repos is
// T-015's job; this store only keeps records by id. No method takes a path,
// so a caller cannot point a write at a repo (ADR-0004 clause 3).

import { mkdir } from 'node:fs/promises';
import type { NoteRecord } from '../../shared/types';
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
    typeof v.updatedAt === 'string'
  );
}

// A remote URL can carry a token or password, and ADR-0004 clause 4 forbids
// storing one. The same rule covers `https://u:p@host/x`, the scheme-less
// `u:p@host/x` that `normalizedOriginUrl` uses, and scp-style `u:p@host:x`.
// Everything up to the last `@` is userinfo, because a password can hold an
// unencoded `@`. The check fails closed: when the userinfo holds a `/`, or no
// host follows the `@`, the code cannot tell userinfo from path, so it returns
// `null` rather than risk keeping a secret. A bare `git` user is an SSH login,
// not a secret, so it stays.
// A token can also ride in the query string or fragment, as in
// `https://host/x.git?access_token=...`. Git needs neither to name a repo, so
// the code drops both. It handles userinfo first: a `?` or `#` before the last
// `@` may be part of a password, so that case also returns `null`.
// A remote can also be a local path, such as `/home/u/src/c#tools`. Git reads
// `?`, `#` and `@` there as part of the path, so the code returns a local path
// unchanged, before any userinfo or query handling. It treats a value as a
// local path when it starts with `/`, `\`, `~`, `.`, a Windows drive such as
// `C:\`, or `file://`. A relative path such as `src/c#tools` looks the same as
// a scheme-less `host/path`, so it still goes through the URL rules.
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const HOST_AT_START = /^(?:\[[^\]\s]*\]|[^/:?#\s]+)(?:$|[/:?#])/;
const QUERY_OR_FRAGMENT = /[?#][\s\S]*$/;
const LOCAL_PATH = /^(?:[/\\~.]|[a-z]:[/\\]|file:\/\/)/i;

function stripUrlCredentials(value: string): string | null {
  if (LOCAL_PATH.test(value)) return value;
  let url = value;
  const at = value.lastIndexOf('@');
  if (at !== -1) {
    const scheme = SCHEME.exec(value)?.[0] ?? '';
    const userinfo = value.slice(scheme.length, at);
    const hostAndPath = value.slice(at + 1);
    if (/[/?#]/.test(userinfo) || !HOST_AT_START.test(hostAndPath)) return null;
    if (userinfo !== 'git') url = scheme + hostAndPath;
  }
  return url.replace(QUERY_OR_FRAGMENT, '');
}

const stripNullable = (value: string | null): string | null =>
  value === null ? null : stripUrlCredentials(value);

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
  /** Resolves `false` when no record had that id. */
  delete(id: string): Promise<boolean>;
  list(): NoteRecord[];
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

    delete(id) {
      loaded();
      return enqueue(async () => {
        const next = new Map(loaded());
        if (!next.delete(id)) return false;
        await persist(next);
        return true;
      });
    },

    list() {
      return [...loaded().values()].map((record) => ({ ...record }));
    },
  };
}
