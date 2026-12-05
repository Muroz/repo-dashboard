import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectType } from '../../../shared/types';
import { walkRoots, type FoundRepo } from '../../scan/walker';
import { detectProjectTypes } from '../detectProjectTypes';

// One row per marker in ADR-0041 clause 1.
const MARKERS: readonly (readonly [name: string, type: ProjectType])[] = [
  ['package.json', 'node'],
  ['Cargo.toml', 'rust'],
  ['pyproject.toml', 'python'],
  ['setup.py', 'python'],
  ['requirements.txt', 'python'],
  ['go.mod', 'go'],
  ['Package.swift', 'swift'],
  ['App.xcodeproj', 'swift'],
  ['pom.xml', 'java'],
  ['build.gradle', 'java'],
  ['build.gradle.kts', 'kotlin'],
  ['Gemfile', 'ruby'],
  ['composer.json', 'php'],
  ['App.csproj', 'dotnet'],
  ['App.fsproj', 'dotnet'],
  ['App.sln', 'dotnet'],
  ['mix.exs', 'elixir'],
];

describe('detectProjectTypes', () => {
  it.each(MARKERS)('detects %s as %s', (name, type) => {
    expect(detectProjectTypes(['README.md', name, 'src']).types).toEqual([type]);
  });

  it('returns [] when there is no marker', () => {
    expect(detectProjectTypes(['README.md', 'src', '.git']).types).toEqual([]);
    expect(detectProjectTypes([]).types).toEqual([]);
  });

  it('reports Java and Kotlin for build.gradle with build.gradle.kts', () => {
    expect(detectProjectTypes(['build.gradle.kts', 'build.gradle']).types).toEqual(['java', 'kotlin']);
  });

  it('reports every matching type once, in the shared order', () => {
    const names = ['mix.exs', 'App.sln', 'go.mod', 'setup.py', 'requirements.txt', 'package.json', 'Web.csproj'];
    expect(detectProjectTypes(names).types).toEqual(['node', 'python', 'go', 'dotnet', 'elixir']);
  });

  it.each(['.csproj', '.sln', '.xcodeproj', '.fsproj'])('ignores the bare name %s', (name) => {
    expect(detectProjectTypes([name]).types).toEqual([]);
  });

  it.each(['gemfile', 'GEMFILE', 'Package.json', 'cargo.toml', 'App.SLN', 'App.Csproj'])(
    'matches case-sensitively, so %s is no marker',
    (name) => {
      expect(detectProjectTypes([name]).types).toEqual([]);
    },
  );

  it.each(['Gemfile.lock', 'xGemfile', 'App.sln.bak', 'App.xcodeproj/', 'web/package.json', ' go.mod'])(
    'matches whole names only, so %s is no marker',
    (name) => {
      expect(detectProjectTypes([name]).types).toEqual([]);
    },
  );

  it('returns the names it was given, unchanged and in order, as topLevelNames', () => {
    const names = ['zeta', 'package.json', '.flows.yaml', 'Alpha'];
    const detected = detectProjectTypes(names);
    expect(detected.topLevelNames).toEqual(names);
    // A copy, so a later change to one list can't change the other.
    expect(detected.topLevelNames).not.toBe(names);
  });

  it("returns the scanner's readdir names for a fixture repo as topLevelNames", async () => {
    const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'detect-')));
    try {
      const repo = path.join(base, 'proj');
      await mkdir(path.join(repo, '.git'), { recursive: true });
      await mkdir(path.join(repo, 'src'));
      await writeFile(path.join(repo, 'package.json'), '{}');
      await writeFile(path.join(repo, '.flows.yaml'), 'steps: []\n');
      await writeFile(path.join(repo, 'README.md'), '# proj\n');
      // A dangling link shows the name is passed on without following it.
      await symlink(path.join(base, 'missing'), path.join(repo, 'Cargo.toml'));

      const found: FoundRepo[] = [];
      await walkRoots([base], { skipList: [], ignorePatterns: [] }, (repoFound) => found.push(repoFound), () => {});
      expect(found.map((repoFound) => repoFound.realpath)).toEqual([repo]);

      const detected = detectProjectTypes(found[0]!.entryNames);
      const expected = ['.flows.yaml', '.git', 'Cargo.toml', 'README.md', 'package.json', 'src'];
      expect([...detected.topLevelNames].sort()).toEqual(expected);
      expect([...(await readdir(repo))].sort()).toEqual(expected);
      expect(detected.types).toEqual(['node', 'rust']);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  // Its only import is the shared types file, so it can't reach fs or start a
  // process. Listing the allowed import, not the banned ones, also catches a
  // new fs wrapper or a dynamic import.
  it('imports nothing that can touch the file system or run a program (ADR-0041 clause 8)', () => {
    const source = readFileSync(path.join(__dirname, '../detectProjectTypes.ts'), 'utf8');
    const imported = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/g)].map(
      (match) => match[1] ?? match[2] ?? match[3],
    );
    expect(imported).toEqual(['../../shared/types']);
    expect(source).not.toMatch(/\bprocess\b|\brequire\b/);
  });
});
