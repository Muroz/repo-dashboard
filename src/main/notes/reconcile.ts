// Matches saved notes to the repos a scan found (ADR-0004 clauses 5 and 6).
// A wrong match shows a note on the wrong repo, so every rule here prefers
// orphaning a note, or leaving it alone, over a guess. An orphaned note keeps
// its old realpath, so a later scan can still match it.

import path from 'node:path';
import type { NoteRecord } from '../../shared/types';
import { normalizeRemoteUrl, stripCredentials } from '../git/remoteUrl';
import type { ScanResult } from '../scan/orchestrator';

export type ReconcileScan = Pick<ScanResult, 'roots' | 'repos' | 'grouped' | 'rootErrors' | 'dirErrors'>;

export interface ReconcileResult {
  /** One record per input note, in the same order. */
  notes: NoteRecord[];
  /** `false` when every record equals its input, so there is nothing to save. */
  changed: boolean;
}

type Repo = ReconcileScan['repos'][number];

const FIELDS = [
  'id',
  'realpath',
  'normalizedOriginUrl',
  'lastKnownPath',
  'lastKnownRemote',
  'text',
  'updatedAt',
  'orphaned',
] as const satisfies readonly (keyof NoteRecord)[];

const sameNote = (a: NoteRecord, b: NoteRecord): boolean => FIELDS.every((field) => a[field] === b[field]);

function isUnder(p: string, dir: string): boolean {
  return p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
}

function attached(note: NoteRecord, fields: Partial<NoteRecord>): NoteRecord {
  const { orphaned: _orphaned, ...rest } = note;
  return { ...rest, ...fields };
}

// The scan reads remotes already stripped, but ADR-0004 clause 7 makes the
// store strip every URL it keeps, whatever its source.
const remoteFields = (remoteUrl: string | null): Pick<NoteRecord, 'normalizedOriginUrl' | 'lastKnownRemote'> =>
  remoteUrl === null
    ? { normalizedOriginUrl: null, lastKnownRemote: null }
    : { normalizedOriginUrl: normalizeRemoteUrl(remoteUrl), lastKnownRemote: stripCredentials(remoteUrl) };

/**
 * Matches each note to a repo in `scan`, and never drops a note:
 *
 * - A note whose realpath the scan found stays, loses any orphaned flag and
 *   takes the repo's current path and remote. A remote the scan could not
 *   read stays as saved.
 * - Otherwise, the note moves to the one repo whose normalized origin URL
 *   equals its own. It does not move when another note already has that
 *   repo's realpath, or when a second unmatched note would also move to it.
 *   It also does not move if the scan left any repo's remote unread, since
 *   an unread remote could be a second match.
 * - Otherwise, it gets `orphaned: true` and keeps its realpath and paths.
 *
 * A scan that could not read part of the disk must not look as if the repos
 * there were deleted. So when every root ended with a root error, for example
 * because a drive is unmounted, this returns the notes unchanged. A note whose
 * last known path or realpath lies under an errored root or folder also stays
 * as it is. A scan with no roots orphans every note it cannot match.
 */
export function reconcileNotes(notes: readonly NoteRecord[], scan: ReconcileScan): ReconcileResult {
  const roots = new Set(scan.roots.map((root) => path.resolve(root)));
  const erroredRoots = new Set(scan.rootErrors.map((root) => path.resolve(root)));
  if (roots.size > 0 && [...roots].every((root) => erroredRoots.has(root))) {
    return { notes: notes.map((note) => ({ ...note })), changed: false };
  }
  const unreadable = [...erroredRoots, ...scan.dirErrors.map((dir) => path.resolve(dir))];

  const byRealpath = new Map<string, Repo>(scan.repos.map((repo) => [repo.realpath, repo]));
  const grouped = new Set(scan.grouped);
  const byUrl = new Map<string, Repo[]>();
  for (const repo of scan.repos) {
    if (typeof repo.remoteUrl !== 'string') continue;
    const key = normalizeRemoteUrl(repo.remoteUrl);
    if (key === null) continue;
    byUrl.set(key, [...(byUrl.get(key) ?? []), repo]);
  }
  const everyRemoteRead = scan.repos.every((repo) => repo.remoteUrl !== undefined);

  const held = new Set(notes.filter((note) => byRealpath.has(note.realpath)).map((note) => note.realpath));
  const isUnreadable = (note: NoteRecord): boolean =>
    unreadable.some((dir) => isUnder(note.lastKnownPath, dir) || isUnder(note.realpath, dir));
  // The notes the mapping below leaves in place. Only the others may move, so
  // only they compete for a repo.
  const staysPut = (note: NoteRecord): boolean =>
    held.has(note.realpath) || grouped.has(note.realpath) || isUnreadable(note);
  const target = (note: NoteRecord): Repo | undefined => {
    if (note.normalizedOriginUrl === null || !everyRemoteRead) return undefined;
    const matches = byUrl.get(note.normalizedOriginUrl) ?? [];
    return matches.length === 1 && !held.has(matches[0]!.realpath) ? matches[0] : undefined;
  };
  const claims = new Map<string, number>();
  for (const note of notes) {
    if (staysPut(note)) continue;
    const repo = target(note);
    if (repo) claims.set(repo.realpath, (claims.get(repo.realpath) ?? 0) + 1);
  }

  const next = notes.map((note): NoteRecord => {
    const present = byRealpath.get(note.realpath);
    if (present) {
      return attached(note, {
        lastKnownPath: present.path,
        ...(present.remoteUrl === undefined ? {} : remoteFields(present.remoteUrl)),
      });
    }
    // A linked worktree folded into its main repo still exists; the scan
    // just does not list it, so it has no fresh path or remote to record.
    if (grouped.has(note.realpath)) return attached(note, {});
    if (isUnreadable(note)) return { ...note };
    const repo = target(note);
    if (repo && claims.get(repo.realpath) === 1) {
      return attached(note, { realpath: repo.realpath, lastKnownPath: repo.path, ...remoteFields(repo.remoteUrl ?? null) });
    }
    return { ...note, orphaned: true };
  });

  return { notes: next, changed: next.some((note, i) => !sameNote(note, notes[i]!)) };
}
