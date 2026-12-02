// Matches saved notes and group memberships to the repos a scan found
// (ADR-0004 clauses 5 and 6, ADR-0040 clause 6). A wrong match shows a note
// or a group on the wrong repo, so every rule here prefers orphaning a
// record, or leaving it alone, over a guess. An orphaned record keeps its old
// realpath, so a later scan can still match it.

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
type RepoWithRemote = Repo & { remoteUrl: string };

const hasRemote = (repo: Repo): repo is RepoWithRemote => typeof repo.remoteUrl === 'string';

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

/** A saved record that follows its repo: a note, or a group membership. */
export interface PlaceableRecord {
  realpath: string;
  /** `normalizeRemoteUrl` output, or `null` when the record has no URL. */
  normalizedOriginUrl: string | null;
  /** A second path the record knows its repo by, such as a note's last known path. */
  lastKnownPath?: string;
}

/** Where `placeRecords` puts one record. */
export type Placement =
  /** The scan found the record's realpath. */
  | { kind: 'present'; repo: Repo }
  /** The realpath is a linked worktree the scan folded into its main repo. */
  | { kind: 'grouped' }
  /** The realpath lies where the scan could not read, so it may still exist. */
  | { kind: 'unreadable' }
  /** The realpath is gone and the record moves to `repo`, matched on its remote. */
  | { kind: 'moved'; repo: RepoWithRemote }
  /** The realpath is gone and no single repo matches. */
  | { kind: 'unmatched' };

/**
 * The one matching rule notes and group memberships share (ADR-0004 clauses
 * 5 and 6, ADR-0040 clause 6). Returns one placement per record, in order.
 *
 * A record moves only to the one repo whose normalized origin URL equals its
 * own. It does not move when another record already has that repo's
 * realpath, or when a second record would also move to it. It also does not
 * move if the scan left any repo's remote unread, since an unread remote
 * could be a second match.
 *
 * A scan that could not read part of the disk must not look as if the repos
 * there were deleted. So when every root ended with a root error, for example
 * because a drive is unmounted, every record is `unreadable`. So is a record
 * whose realpath or last known path lies under an errored root or folder.
 */
export function placeRecords(records: readonly PlaceableRecord[], scan: ReconcileScan): Placement[] {
  const roots = new Set(scan.roots.map((root) => path.resolve(root)));
  const erroredRoots = new Set(scan.rootErrors.map((root) => path.resolve(root)));
  if (roots.size > 0 && [...roots].every((root) => erroredRoots.has(root))) {
    return records.map(() => ({ kind: 'unreadable' }));
  }
  const unreadable = [...erroredRoots, ...scan.dirErrors.map((dir) => path.resolve(dir))];

  const byRealpath = new Map<string, Repo>(scan.repos.map((repo) => [repo.realpath, repo]));
  const grouped = new Set(scan.grouped);
  const byUrl = new Map<string, RepoWithRemote[]>();
  for (const repo of scan.repos) {
    if (!hasRemote(repo)) continue;
    const key = normalizeRemoteUrl(repo.remoteUrl);
    if (key === null) continue;
    byUrl.set(key, [...(byUrl.get(key) ?? []), repo]);
  }
  const everyRemoteRead = scan.repos.every((repo) => repo.remoteUrl !== undefined);

  const held = new Set(records.filter((record) => byRealpath.has(record.realpath)).map((record) => record.realpath));
  const isUnreadable = (record: PlaceableRecord): boolean =>
    unreadable.some(
      (dir) =>
        isUnder(record.realpath, dir) || (record.lastKnownPath !== undefined && isUnder(record.lastKnownPath, dir)),
    );
  // The records the mapping below leaves in place. Only the others may move,
  // so only they compete for a repo.
  const staysPut = (record: PlaceableRecord): boolean =>
    held.has(record.realpath) || grouped.has(record.realpath) || isUnreadable(record);
  const target = (record: PlaceableRecord): RepoWithRemote | undefined => {
    if (record.normalizedOriginUrl === null || !everyRemoteRead) return undefined;
    const matches = byUrl.get(record.normalizedOriginUrl) ?? [];
    return matches.length === 1 && !held.has(matches[0]!.realpath) ? matches[0] : undefined;
  };
  const claims = new Map<string, number>();
  for (const record of records) {
    if (staysPut(record)) continue;
    const repo = target(record);
    if (repo) claims.set(repo.realpath, (claims.get(repo.realpath) ?? 0) + 1);
  }

  return records.map((record): Placement => {
    const present = byRealpath.get(record.realpath);
    if (present) return { kind: 'present', repo: present };
    if (grouped.has(record.realpath)) return { kind: 'grouped' };
    if (isUnreadable(record)) return { kind: 'unreadable' };
    const repo = target(record);
    if (repo && claims.get(repo.realpath) === 1) return { kind: 'moved', repo };
    return { kind: 'unmatched' };
  });
}

/**
 * Matches each note to a repo in `scan` with `placeRecords`, and never drops
 * a note:
 *
 * - A note whose realpath the scan found stays, loses any orphaned flag and
 *   takes the repo's current path and remote. A remote the scan could not
 *   read stays as saved.
 * - A note that moves takes the new repo's realpath, path and remote.
 * - A note with no match gets `orphaned: true` and keeps its realpath and
 *   paths.
 * - A note `placeRecords` calls `unreadable` stays exactly as it is. A scan
 *   with no roots orphans every note it cannot match.
 */
export function reconcileNotes(notes: readonly NoteRecord[], scan: ReconcileScan): ReconcileResult {
  const placements = placeRecords(notes, scan);
  const next = notes.map((note, i): NoteRecord => {
    const placement = placements[i]!;
    switch (placement.kind) {
      case 'present':
        return attached(note, {
          lastKnownPath: placement.repo.path,
          ...(placement.repo.remoteUrl === undefined ? {} : remoteFields(placement.repo.remoteUrl)),
        });
      // A linked worktree folded into its main repo still exists; the scan
      // just does not list it, so it has no fresh path or remote to record.
      case 'grouped':
        return attached(note, {});
      case 'unreadable':
        return { ...note };
      case 'moved': {
        const { repo } = placement;
        return attached(note, { realpath: repo.realpath, lastKnownPath: repo.path, ...remoteFields(repo.remoteUrl) });
      }
      case 'unmatched':
        return { ...note, orphaned: true };
    }
  });

  return { notes: next, changed: next.some((note, i) => !sameNote(note, notes[i]!)) };
}
