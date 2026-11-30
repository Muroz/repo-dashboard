import { describe, expect, it } from 'vitest';
import type { NoteRecord } from '../../shared/types';
import type { ScannedRepo } from '../scan/orchestrator';
import { reconcileNotes, type ReconcileScan } from './reconcile';

const URL = 'git@github.com:acme/app.git';
const KEY = 'github.com/acme/app';

function note(overrides: Partial<NoteRecord> = {}): NoteRecord {
  return {
    id: 'n1',
    realpath: '/code/app',
    normalizedOriginUrl: KEY,
    lastKnownPath: '/code/app',
    lastKnownRemote: URL,
    text: 'hello',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

function repo(realpath: string, remoteUrl: string | null | undefined = URL, repoPath = realpath): ScannedRepo {
  return { id: realpath, name: realpath.split('/').pop()!, path: repoPath, realpath, remoteUrl };
}

function scan(overrides: Partial<ReconcileScan> = {}): ReconcileScan {
  return { roots: ['/code'], repos: [], grouped: [], rootErrors: [], dirErrors: [], ...overrides };
}

describe('reconcileNotes: realpath still present', () => {
  it('keeps the note and refreshes its path and remote', () => {
    const before = note({ orphaned: true });
    const { notes, changed } = reconcileNotes(
      [before],
      scan({ repos: [repo('/code/app', 'https://github.com/acme/app.git', '/link/app')] }),
    );
    expect(notes).toEqual([
      {
        ...note(),
        lastKnownPath: '/link/app',
        lastKnownRemote: 'https://github.com/acme/app.git',
        normalizedOriginUrl: KEY,
      },
    ]);
    expect(notes[0]).not.toHaveProperty('orphaned');
    expect(changed).toBe(true);
  });

  it('strips credentials from the refreshed remote', () => {
    const { notes } = reconcileNotes(
      [note()],
      scan({ repos: [repo('/code/app', 'https://user:s3cret@github.com/acme/app.git?token=abc')] }),
    );
    expect(notes[0]).toMatchObject({ lastKnownRemote: 'https://github.com/acme/app.git', normalizedOriginUrl: KEY });
    expect(JSON.stringify(notes)).not.toMatch(/s3cret|token/);
  });

  it('records a removed remote as null', () => {
    const { notes } = reconcileNotes([note()], scan({ repos: [repo('/code/app', null)] }));
    expect(notes[0]).toMatchObject({ lastKnownRemote: null, normalizedOriginUrl: null });
  });

  it('keeps the saved remote when the scan could not read it', () => {
    const { notes, changed } = reconcileNotes([note()], scan({ repos: [repo('/code/app', undefined)] }));
    expect(notes).toEqual([note()]);
    expect(changed).toBe(false);
  });

  it('reports no change when the note already matches the scan', () => {
    const { notes, changed } = reconcileNotes([note()], scan({ repos: [repo('/code/app')] }));
    expect(notes).toEqual([note()]);
    expect(changed).toBe(false);
  });

  it('keeps a note on a linked worktree the scan grouped under its main repo', () => {
    const { notes } = reconcileNotes(
      [note({ realpath: '/code/wt', lastKnownPath: '/code/wt', orphaned: true })],
      scan({ repos: [repo('/code/app')], grouped: ['/code/wt'] }),
    );
    expect(notes).toEqual([note({ realpath: '/code/wt', lastKnownPath: '/code/wt' })]);
  });
});

describe('reconcileNotes: realpath gone', () => {
  it('moves the note to the one repo with the same normalized URL', () => {
    const { notes, changed } = reconcileNotes(
      [note({ orphaned: true })],
      scan({ repos: [repo('/code/moved', 'https://github.com/acme/app', '/link/moved'), repo('/code/other', 'git@x:o.git')] }),
    );
    expect(notes).toEqual([
      note({ realpath: '/code/moved', lastKnownPath: '/link/moved', lastKnownRemote: 'https://github.com/acme/app' }),
    ]);
    expect(changed).toBe(true);
  });

  it('orphans the note and leaves its paths alone when no repo has the URL', () => {
    const { notes, changed } = reconcileNotes([note()], scan({ repos: [repo('/code/other', 'git@x:o.git')] }));
    expect(notes).toEqual([note({ orphaned: true })]);
    expect(changed).toBe(true);
  });

  it('orphans the note and leaves its paths alone when two repos have the URL', () => {
    const { notes } = reconcileNotes([note()], scan({ repos: [repo('/code/a'), repo('/code/b')] }));
    expect(notes).toEqual([note({ orphaned: true })]);
  });

  it('orphans a note that has no URL', () => {
    const { notes } = reconcileNotes([note({ normalizedOriginUrl: null })], scan({ repos: [repo('/code/a')] }));
    expect(notes).toEqual([note({ normalizedOriginUrl: null, orphaned: true })]);
  });

  it('reports no change for a note that is already orphaned', () => {
    const { changed } = reconcileNotes([note({ orphaned: true })], scan());
    expect(changed).toBe(false);
  });

  it('does not move a note when another repo could not report its remote', () => {
    const { notes } = reconcileNotes([note()], scan({ repos: [repo('/code/moved'), repo('/code/unread', undefined)] }));
    expect(notes).toEqual([note({ orphaned: true })]);
  });

  it('does not move a note onto a repo another note already holds', () => {
    const holder = note({ id: 'n2', realpath: '/code/moved', lastKnownPath: '/code/moved' });
    const { notes } = reconcileNotes([note(), holder], scan({ repos: [repo('/code/moved')] }));
    expect(notes).toEqual([note({ orphaned: true }), holder]);
  });

  it('moves neither of two notes that both match the same repo', () => {
    const second = note({ id: 'n2', realpath: '/code/old2', lastKnownPath: '/code/old2' });
    const { notes } = reconcileNotes([note(), second], scan({ repos: [repo('/code/moved')] }));
    expect(notes).toEqual([note({ orphaned: true }), { ...second, orphaned: true }]);
  });

  it.each([
    {
      kind: 'a note on a grouped worktree',
      stays: note({ id: 'n2', realpath: '/code/wt', lastKnownPath: '/code/wt' }),
      where: { grouped: ['/code/wt'] },
    },
    {
      kind: 'a note under an errored root',
      stays: note({ id: 'n2', realpath: '/vol/app', lastKnownPath: '/vol/app' }),
      where: { roots: ['/code', '/vol'], rootErrors: ['/vol'] },
    },
    {
      kind: 'a note under a folder the walk could not read',
      stays: note({ id: 'n2', realpath: '/code/locked/app', lastKnownPath: '/code/locked/app' }),
      where: { dirErrors: ['/code/locked'] },
    },
  ])('moves a note even when $kind has the same URL', ({ stays, where }) => {
    const { notes } = reconcileNotes([note(), stays], scan({ repos: [repo('/code/moved')], ...where }));
    expect(notes[0]).toEqual(note({ realpath: '/code/moved', lastKnownPath: '/code/moved' }));
    expect(notes[1]).toEqual(stays);
  });

  it('never drops a note: an empty scan keeps the count and orphans each one', () => {
    const input = [note(), note({ id: 'n2', realpath: '/x', lastKnownPath: '/x' })];
    for (const empty of [scan(), scan({ roots: [] })]) {
      const { notes } = reconcileNotes(input, empty);
      expect(notes).toHaveLength(input.length);
      expect(notes.map((n) => [n.id, n.orphaned])).toEqual([
        ['n1', true],
        ['n2', true],
      ]);
    }
  });

  it('keeps the input order and does not change the input', () => {
    const input = [note({ id: 'a', realpath: '/gone' }), note({ id: 'b' })];
    const copy = structuredClone(input);
    const { notes } = reconcileNotes(input, scan({ repos: [repo('/code/app')] }));
    expect(notes.map((n) => n.id)).toEqual(['a', 'b']);
    expect(input).toEqual(copy);
  });
});

describe('reconcileNotes: roots the scan could not read', () => {
  it('changes nothing when every root ended with a root error', () => {
    const input = [note(), note({ id: 'n2', realpath: '/vol/x', lastKnownPath: '/vol/x' })];
    const { notes, changed } = reconcileNotes(
      input,
      // `/code/` and `/code` name the same root.
      scan({ roots: ['/code/', '/vol'], rootErrors: ['/code', '/vol'] }),
    );
    expect(notes).toEqual(input);
    expect(changed).toBe(false);
  });

  it('keeps notes under the errored root of two, and reconciles the rest', () => {
    const onVolume = note({ id: 'n2', realpath: '/vol/app', lastKnownPath: '/vol/app' });
    const sibling = note({ id: 'n3', realpath: '/volume/app', lastKnownPath: '/volume/app' });
    const { notes } = reconcileNotes(
      [note(), onVolume, sibling],
      scan({ roots: ['/code', '/vol'], rootErrors: ['/vol'] }),
    );
    expect(notes).toEqual([note({ orphaned: true }), onVolume, { ...sibling, orphaned: true }]);
  });

  it('keeps a note whose realpath lies under an errored root, even if it was reached through a link', () => {
    const linked = note({ realpath: '/vol/app', lastKnownPath: '/link/app' });
    const { notes } = reconcileNotes([linked], scan({ roots: ['/code', '/vol'], rootErrors: ['/vol'] }));
    expect(notes).toEqual([linked]);
  });

  it('keeps a note whose last known path lies under a folder the walk could not read', () => {
    const locked = note({ realpath: '/real/locked/app', lastKnownPath: '/code/locked/app' });
    const { notes } = reconcileNotes([locked], scan({ dirErrors: ['/code/locked'] }));
    expect(notes).toEqual([locked]);
  });

  it('keeps a note on a repo folder the walk itself could not read', () => {
    const { notes } = reconcileNotes([note()], scan({ dirErrors: ['/code/app'] }));
    expect(notes).toEqual([note()]);
  });

  it('keeps every note when the filesystem root is the root that failed', () => {
    const { notes } = reconcileNotes([note()], scan({ roots: ['/', '/elsewhere'], rootErrors: ['/'] }));
    expect(notes).toEqual([note()]);
  });

  it('keeps an orphaned note under an errored root orphaned', () => {
    const orphan = note({ realpath: '/vol/app', lastKnownPath: '/vol/app', orphaned: true });
    const { notes } = reconcileNotes([orphan], scan({ roots: ['/code', '/vol'], rootErrors: ['/vol'] }));
    expect(notes).toEqual([orphan]);
  });
});
