import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectType } from '../../../shared/types';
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
    expect(detectProjectTypes(['README.md', name, 'src'])).toEqual([type]);
  });

  it('returns [] when there is no marker', () => {
    expect(detectProjectTypes(['README.md', 'src', '.git'])).toEqual([]);
    expect(detectProjectTypes([])).toEqual([]);
  });

  it('reports Java and Kotlin for build.gradle with build.gradle.kts', () => {
    expect(detectProjectTypes(['build.gradle.kts', 'build.gradle'])).toEqual(['java', 'kotlin']);
  });

  it('reports every matching type once, in the shared order', () => {
    const names = ['mix.exs', 'App.sln', 'go.mod', 'setup.py', 'requirements.txt', 'package.json', 'Web.csproj'];
    expect(detectProjectTypes(names)).toEqual(['node', 'python', 'go', 'dotnet', 'elixir']);
  });

  it.each(['.csproj', '.sln', '.xcodeproj', '.fsproj'])('ignores the bare name %s', (name) => {
    expect(detectProjectTypes([name])).toEqual([]);
  });

  it.each(['gemfile', 'GEMFILE', 'Package.json', 'cargo.toml', 'App.SLN', 'App.Csproj'])(
    'matches case-sensitively, so %s is no marker',
    (name) => {
      expect(detectProjectTypes([name])).toEqual([]);
    },
  );

  it.each(['Gemfile.lock', 'xGemfile', 'App.sln.bak', 'App.xcodeproj/', 'web/package.json', ' go.mod'])(
    'matches whole names only, so %s is no marker',
    (name) => {
      expect(detectProjectTypes([name])).toEqual([]);
    },
  );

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
