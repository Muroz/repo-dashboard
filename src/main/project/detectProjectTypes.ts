import { lstat } from 'node:fs/promises';
import path from 'node:path';

export type ProjectType = 'Node' | 'Rust' | 'Python' | 'Go';

// In the order the entry card shows them.
const MARKERS: readonly (readonly [ProjectType, readonly string[]])[] = [
  ['Node', ['package.json']],
  ['Rust', ['Cargo.toml']],
  ['Python', ['pyproject.toml', 'setup.py', 'requirements.txt']],
  ['Go', ['go.mod']],
];

// lstat, so a marker symlink the scanned repo planted is never followed
// (ADR-0006 clause 1). Only a regular file counts.
async function isRegularFile(file: string): Promise<boolean> {
  try {
    return (await lstat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * Returns the project types whose marker files sit at the repo root. It only
 * stats the markers, so it never opens a scanned repo's files or changes them.
 */
export async function detectProjectTypes(repoPath: string): Promise<ProjectType[]> {
  const found = await Promise.all(
    MARKERS.map(async ([type, files]) => {
      const hits = await Promise.all(files.map((file) => isRegularFile(path.join(repoPath, file))));
      return hits.includes(true) ? type : null;
    }),
  );
  return found.filter((type): type is ProjectType => type !== null);
}
