import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FIXTURE_DIR,
  SCENARIOS,
  recordWorktreeFixtures,
} from '../scripts/record-worktree-fixtures.mts';
import { parseWorktreeList } from '../src/main/git/parseWorktreePorcelain';

// The worktree tests trust the fixtures to be real git output, so an edited
// or hand-written fixture must fail here. The check compares what the parser
// reads, main worktree included, so it passes on a git version that words a
// `prunable` reason differently or adds a field.
const sameWorktrees = (a: string, b: string) => expect(parseWorktreeList(a)).toEqual(parseWorktreeList(b));

describe('worktree fixtures', () => {
  let outDir: string;

  beforeAll(() => {
    outDir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-worktree-fixtures-'));
    recordWorktreeFixtures(outDir);
  });

  afterAll(() => {
    rmSync(outDir, { recursive: true, force: true });
  });

  it('has one recorded scenario per committed fixture', () => {
    expect(readdirSync(FIXTURE_DIR).sort()).toEqual(
      Object.keys(SCENARIOS).map((name) => `${name}.txt`).sort(),
    );
  });

  it.each(Object.keys(SCENARIOS))('%s.txt matches a fresh recording', (name) => {
    const read = (dir: string) => readFileSync(path.join(dir, `${name}.txt`), 'utf8');
    sameWorktrees(read(FIXTURE_DIR), read(outDir));
  });
});

describe('fixture comparison', () => {
  const recorded = readFileSync(path.join(FIXTURE_DIR, 'prunable.txt'), 'utf8');

  it.each([
    ['a reworded prunable reason', recorded.replace(/^prunable .*$/m, 'prunable gitdir file is missing')],
    ['a new field', recorded.replace(/^HEAD /gm, 'some-new-field\nHEAD ')],
    ['another commit id', recorded.replace(/^HEAD .*$/gm, `HEAD ${'2'.repeat(40)}`)],
    ['no trailing blank line', recorded.trimEnd()],
  ])('accepts %s from another git version', (_, other) => {
    sameWorktrees(recorded, other);
  });

  it.each([
    ['branch', recorded.replace('refs/heads/old', 'refs/heads/new')],
    ['main worktree path', recorded.replace('@ROOT@/main', '@ROOT@/other')],
    ['prunable flag', recorded.replace(/^prunable .*\n/m, '')],
  ])('rejects an edited %s', (_, edited) => {
    expect(() => sameWorktrees(recorded, edited)).toThrow();
  });
});
