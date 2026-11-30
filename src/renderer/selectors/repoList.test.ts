import { describe, expect, it } from 'vitest';
import type { ProjectType, RepoDetails, RepoEntry } from '../../shared/types';
import {
  compareByLastCommit,
  compareByName,
  isDirty,
  matchesSearch,
  matchesTypes,
  selectVisibleEntries,
  type ListView,
} from './repoList';

function repo(
  name: string,
  options: {
    date?: string | null;
    dirty?: boolean;
    status?: RepoEntry['status'];
    path?: string;
    types?: ProjectType[];
  } = {},
): RepoEntry {
  const path = options.path ?? `/Users/bob/Coding/${name}`;
  const base = { id: path, name, path, displayPath: path.replace('/Users/bob', '~') };
  const status = options.status ?? 'loaded';
  if (status !== 'loaded') return { ...base, status };
  const details: RepoDetails = {
    head: { kind: 'branch', name: 'main' },
    changes: options.dirty ? { staged: 0, modified: 1, untracked: 0 } : { staged: 0, modified: 0, untracked: 0 },
    upstream: null,
    lastCommit:
      options.date === null
        ? null
        : { subject: 's', author: 'a', date: options.date ?? '2026-01-01T00:00:00Z' },
    remoteUrl: null,
    worktrees: [],
    projectTypes: options.types ?? [],
  };
  return { ...base, status, details };
}

const names = (entries: readonly RepoEntry[]) => entries.map((entry) => entry.name);
const view: ListView = { query: '', dirtyOnly: false, typeFilter: [], sort: 'name' };

describe('matchesSearch', () => {
  it('matches on the name and on the path', () => {
    const entry = repo('api', { path: '/srv/work/api' });
    expect(matchesSearch(entry, 'ap')).toBe(true);
    expect(matchesSearch(entry, 'work')).toBe(true);
    expect(matchesSearch(entry, 'nope')).toBe(false);
  });

  it('matches the path as shown with ~', () => {
    expect(matchesSearch(repo('api'), '~/Coding')).toBe(true);
  });

  it('ignores case', () => {
    const entry = repo('MyRepo', { path: '/Users/bob/Coding/MyRepo' });
    expect(matchesSearch(entry, 'myrepo')).toBe(true);
    expect(matchesSearch(entry, 'CODING')).toBe(true);
  });

  it('matches everything for an empty or blank query', () => {
    expect(matchesSearch(repo('a'), '')).toBe(true);
    expect(matchesSearch(repo('a'), '   ')).toBe(true);
  });
});

describe('isDirty', () => {
  it('counts staged, modified and untracked files', () => {
    const counts = [
      { staged: 1, modified: 0, untracked: 0 },
      { staged: 0, modified: 1, untracked: 0 },
      { staged: 0, modified: 0, untracked: 1 },
    ];
    for (const changes of counts) {
      const entry = repo('a');
      expect(isDirty({ ...entry, details: { ...entry.details!, changes } })).toBe(true);
    }
    expect(isDirty(repo('a'))).toBe(false);
  });

  it('treats an entry without details as clean', () => {
    expect(isDirty(repo('a', { status: 'loading' }))).toBe(false);
    expect(isDirty(repo('a', { status: 'error' }))).toBe(false);
  });
});

describe('selectVisibleEntries', () => {
  const entries = [repo('beta', { dirty: true }), repo('alpha'), repo('Alpine', { dirty: true }), repo('gamma')];

  it('filters by search and restores every entry once the query is cleared', () => {
    expect(names(selectVisibleEntries(entries, { ...view, query: 'AL' }).visible)).toEqual(['alpha', 'Alpine']);
    const cleared = selectVisibleEntries(entries, { ...view, query: '' });
    expect(names(cleared.visible)).toEqual(['alpha', 'Alpine', 'beta', 'gamma']);
    expect(cleared.total).toBe(4);
  });

  it('combines the dirty filter with search using AND', () => {
    expect(names(selectVisibleEntries(entries, { ...view, dirtyOnly: true }).visible)).toEqual(['Alpine', 'beta']);
    const both = selectVisibleEntries(entries, { ...view, dirtyOnly: true, query: 'al' });
    expect(names(both.visible)).toEqual(['Alpine']);
    expect(both.total).toBe(4);
  });

  it('sorts by name A to Z and by last commit newest first', () => {
    const dated = [
      repo('old', { date: '2025-01-01T00:00:00Z' }),
      repo('new', { date: '2026-06-01T00:00:00Z' }),
      repo('mid', { date: '2025-06-01T00:00:00Z' }),
      repo('also-new', { date: '2026-06-01T00:00:00Z' }),
    ];
    expect(names(selectVisibleEntries(dated, view).visible)).toEqual(['also-new', 'mid', 'new', 'old']);
    expect(names(selectVisibleEntries(dated, { ...view, sort: 'lastCommit' }).visible)).toEqual([
      'also-new',
      'new',
      'mid',
      'old',
    ]);
  });

  it('puts entries with no commits, loading details or an error last in both orders, by name', () => {
    const mixed = [
      repo('zeta', { status: 'loading' }),
      repo('empty', { date: null }),
      repo('yak', { date: '2025-01-01T00:00:00Z' }),
      repo('broken', { status: 'error' }),
      repo('xray', { date: '2026-01-01T00:00:00Z' }),
      repo('bad-date', { date: 'not a date' }),
    ];
    expect(names(selectVisibleEntries(mixed, view).visible)).toEqual([
      'xray',
      'yak',
      'bad-date',
      'broken',
      'empty',
      'zeta',
    ]);
    expect(names(selectVisibleEntries(mixed, { ...view, sort: 'lastCommit' }).visible)).toEqual([
      'xray',
      'yak',
      'bad-date',
      'broken',
      'empty',
      'zeta',
    ]);
  });

  it('does not reorder the input array', () => {
    const input = [repo('b'), repo('a')];
    selectVisibleEntries(input, view);
    expect(names(input)).toEqual(['b', 'a']);
  });
});

describe('type filter', () => {
  const entries = [
    repo('web', { types: ['node'] }),
    repo('engine', { types: ['rust'] }),
    repo('tools', { types: ['python', 'go'] }),
    repo('full', { types: ['node', 'rust'], dirty: true }),
    repo('docs'),
    repo('pending', { status: 'loading' }),
    repo('broken', { status: 'error' }),
  ];

  it('shows every repo, including untyped and loading ones, when no type is selected', () => {
    const result = selectVisibleEntries(entries, view);
    expect(names(result.visible)).toEqual(['docs', 'engine', 'full', 'tools', 'web', 'broken', 'pending']);
    expect(result.total).toBe(7);
  });

  it('keeps only repos with the one selected type', () => {
    expect(names(selectVisibleEntries(entries, { ...view, typeFilter: ['rust'] }).visible)).toEqual([
      'engine',
      'full',
    ]);
    expect(names(selectVisibleEntries(entries, { ...view, typeFilter: ['go'] }).visible)).toEqual(['tools']);
  });

  it('keeps repos with any of two selected types', () => {
    expect(names(selectVisibleEntries(entries, { ...view, typeFilter: ['node', 'python'] }).visible)).toEqual([
      'full',
      'tools',
      'web',
    ]);
  });

  it('hides repos with no type, with details still loading or with an error while a type is selected', () => {
    const all: ProjectType[] = ['node', 'rust', 'python', 'go'];
    expect(names(selectVisibleEntries(entries, { ...view, typeFilter: all }).visible)).toEqual([
      'engine',
      'full',
      'tools',
      'web',
    ]);
    expect(matchesTypes(repo('pending', { status: 'loading' }), ['node'])).toBe(false);
    expect(matchesTypes(repo('docs'), ['node'])).toBe(false);
    expect(matchesTypes(repo('docs'), [])).toBe(true);
  });

  it('combines the type filter with search and Has changes using AND, and counts every repo in total', () => {
    const many = [
      ...entries,
      repo('web-admin', { types: ['node'], dirty: true }),
      repo('web-api', { types: ['go'], dirty: true }),
      repo('web-site', { types: ['node'] }),
    ];
    const result = selectVisibleEntries(many, { ...view, query: 'web', dirtyOnly: true, typeFilter: ['node'] });
    expect(names(result.visible)).toEqual(['web-admin']);
    expect(result.total).toBe(10);

    // Each of the three filters, dropped alone, lets more repos through.
    expect(names(selectVisibleEntries(many, { ...view, dirtyOnly: true, typeFilter: ['node'] }).visible)).toEqual([
      'full',
      'web-admin',
    ]);
    expect(names(selectVisibleEntries(many, { ...view, query: 'web', typeFilter: ['node'] }).visible)).toEqual([
      'web',
      'web-admin',
      'web-site',
    ]);
    expect(names(selectVisibleEntries(many, { ...view, query: 'web', dirtyOnly: true }).visible)).toEqual([
      'web-admin',
      'web-api',
    ]);
  });
});

describe('comparators', () => {
  it('compareByName breaks a name tie by path', () => {
    const a = repo('app', { path: '/a/app' });
    const b = repo('app', { path: '/b/app' });
    expect(compareByName(a, b)).toBeLessThan(0);
    expect(compareByName(b, a)).toBeGreaterThan(0);
  });

  it('compareByLastCommit puts the newer commit first', () => {
    const older = repo('o', { date: '2025-01-01T00:00:00Z' });
    const newer = repo('n', { date: '2026-01-01T00:00:00Z' });
    expect(compareByLastCommit(newer, older)).toBeLessThan(0);
    expect(compareByLastCommit(older, repo('e', { date: null }))).toBe(0);
  });
});
