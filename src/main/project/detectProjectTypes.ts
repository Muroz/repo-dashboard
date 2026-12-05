// The marker table for project types (ADR-0041 clause 1). Scanned repos are
// hostile (ADR-0006 clause 1), so detection only compares the names the
// scanner's `readdir` of the repo's top folder already returned. It never
// reads, stats or follows an entry, which is why this file imports no fs.

import { ALL_PROJECT_TYPES, type ProjectType } from '../../shared/types';

/** Exact, case-sensitive entry names. */
const EXACT_MARKERS: ReadonlyMap<string, ProjectType> = new Map([
  ['package.json', 'node'],
  ['Cargo.toml', 'rust'],
  ['pyproject.toml', 'python'],
  ['setup.py', 'python'],
  ['requirements.txt', 'python'],
  ['go.mod', 'go'],
  ['Package.swift', 'swift'],
  ['pom.xml', 'java'],
  ['build.gradle', 'java'],
  ['build.gradle.kts', 'kotlin'],
  ['Gemfile', 'ruby'],
  ['composer.json', 'php'],
  ['mix.exs', 'elixir'],
]);

/**
 * `*.<suffix>` markers. A name needs at least one character before the
 * suffix, so a bare `.sln` matches nothing.
 */
const SUFFIX_MARKERS: readonly (readonly [suffix: string, type: ProjectType])[] = [
  ['.xcodeproj', 'swift'],
  ['.csproj', 'dotnet'],
  ['.fsproj', 'dotnet'],
  ['.sln', 'dotnet'],
];

function markerType(name: string): ProjectType | undefined {
  const exact = EXACT_MARKERS.get(name);
  if (exact !== undefined) return exact;
  return SUFFIX_MARKERS.find(([suffix]) => name.length > suffix.length && name.endsWith(suffix))?.[1];
}

export interface DetectedProject {
  /** Every type with a marker, once each and in `ALL_PROJECT_TYPES` order. No marker gives `[]`. */
  types: ProjectType[];
  /**
   * A copy of `entryNames`, in the same order. Plugin `when` rules match
   * against these, so they need no second `readdir` (ADR-0049 clause 13).
   */
  topLevelNames: string[];
}

/**
 * Detects project types from `entryNames`, the names the scanner's `readdir`
 * returned for a repo's top folder, and hands those names back with them.
 */
export function detectProjectTypes(entryNames: readonly string[]): DetectedProject {
  const found = new Set<ProjectType>();
  for (const name of entryNames) {
    const type = markerType(name);
    if (type !== undefined) found.add(type);
  }
  return { types: ALL_PROJECT_TYPES.filter((type) => found.has(type)), topLevelNames: [...entryNames] };
}
