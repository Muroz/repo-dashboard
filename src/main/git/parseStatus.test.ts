import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePorcelainV2, type RepoStatus } from './parseStatus';

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, '__fixtures__', 'status', `${name}.txt`), 'utf8');

// The fixtures hold real git output, so their commit ids change whenever
// someone records them again. The tests read the expected id from the file.
const oidPrefix = (stdout: string): string => {
  const match = /^# branch\.oid ([0-9a-f]{40})$/m.exec(stdout);
  if (!match) throw new Error('fixture has no 40-character branch.oid');
  return match[1]!.slice(0, 7);
};

const CLEAN_MAIN: Omit<RepoStatus, 'shortHash'> = {
  branch: 'main',
  detached: false,
  staged: 0,
  modified: 0,
  untracked: 0,
  clean: true,
  upstream: null,
  ahead: null,
  behind: null,
};

describe('parsePorcelainV2', () => {
  it('reads a branch with an upstream and ahead/behind counts', () => {
    const text = fixture('ahead-behind');
    expect(parsePorcelainV2(text)).toEqual({
      ...CLEAN_MAIN,
      shortHash: oidPrefix(text),
      upstream: 'origin/main',
      ahead: 2,
      behind: 1,
    });
  });

  it('leaves upstream, ahead and behind null when the branch has no upstream', () => {
    const text = fixture('no-upstream');
    expect(parsePorcelainV2(text)).toEqual({
      ...CLEAN_MAIN,
      shortHash: oidPrefix(text),
      branch: 'feature/login',
    });
  });

  it('keeps the upstream but leaves ahead and behind null when the upstream is gone', () => {
    const text = fixture('upstream-gone');
    expect(parsePorcelainV2(text)).toEqual({
      ...CLEAN_MAIN,
      shortHash: oidPrefix(text),
      upstream: 'origin/gone',
    });
  });

  it.each([
    ['no minus count', '+2'],
    ['a count that is not a number', '+x -1'],
    ['the counts swapped', '-1 +2'],
    ['extra text', '+2 -1 extra'],
    ['a negative ahead count', '+-2 -1'],
  ])('leaves ahead and behind null for a branch.ab line with %s', (_name, value) => {
    const status = parsePorcelainV2(
      `# branch.oid (initial)\n# branch.head main\n# branch.upstream origin/main\n# branch.ab ${value}\n`,
    );
    expect(status).toMatchObject({ upstream: 'origin/main', ahead: null, behind: null });
  });

  it('reads a detached HEAD', () => {
    const text = fixture('detached');
    const status = parsePorcelainV2(text);
    expect(status.branch).toBeNull();
    expect(status.detached).toBe(true);
    expect(status.shortHash).toBe(oidPrefix(text));
    expect(status.shortHash!.length).toBeGreaterThanOrEqual(7);
  });

  it('counts a file that is both staged and modified in both', () => {
    expect(parsePorcelainV2(fixture('staged-and-modified'))).toMatchObject({
      staged: 1,
      modified: 1,
      untracked: 0,
      clean: false,
    });
  });

  it('counts a staged rename once, as staged', () => {
    expect(parsePorcelainV2(fixture('renamed'))).toMatchObject({
      staged: 1,
      modified: 0,
      untracked: 0,
      clean: false,
    });
  });

  it('counts an unmerged file as modified, not staged', () => {
    expect(parsePorcelainV2(fixture('unmerged'))).toMatchObject({
      staged: 0,
      modified: 1,
      untracked: 0,
      clean: false,
    });
  });

  it('counts untracked files', () => {
    expect(parsePorcelainV2(fixture('untracked'))).toMatchObject({
      staged: 0,
      modified: 0,
      untracked: 2,
      clean: false,
    });
  });

  it('reports a clean repo as all zero', () => {
    const text = fixture('clean');
    expect(parsePorcelainV2(text)).toEqual({
      ...CLEAN_MAIN,
      shortHash: oidPrefix(text),
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
    });
  });

  it('reads an initial branch with no commits', () => {
    expect(parsePorcelainV2(fixture('initial'))).toEqual({ ...CLEAN_MAIN, shortHash: null });
  });

  it('ignores ignored-file and unknown lines', () => {
    const status = parsePorcelainV2('# branch.oid (initial)\n# branch.head main\n! build/\n# stash 3\nzzz\n');
    expect(status).toMatchObject({ staged: 0, modified: 0, untracked: 0, clean: true });
  });
});
