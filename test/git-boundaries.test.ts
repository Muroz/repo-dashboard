import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findGitBoundaryViolations, readSources } from '../scripts/check-git-boundaries.mts';

const root = path.resolve(__dirname, '..');

describe('findGitBoundaryViolations', () => {
  it.each(['nodegit', 'isomorphic-git', 'simple-git', 'libgit2', '@foo/libgit2-bindings', 'dugite'])(
    'flags %s in package.json',
    (name) => {
      expect(findGitBoundaryViolations({ dependencies: { [name]: '1' } }, [])).toHaveLength(1);
    },
  );

  it('checks devDependencies and optionalDependencies', () => {
    const problems = findGitBoundaryViolations(
      { devDependencies: { 'simple-git': '1' }, optionalDependencies: { nodegit: '1' } },
      [],
    );
    expect(problems).toHaveLength(2);
  });

  it.each([
    "import { spawn } from 'node:child_process';",
    'const cp = require("child_process");',
    "const { execFile } = await import('child_process');",
  ])('flags child_process outside runGit: %s', (text) => {
    const problems = findGitBoundaryViolations({}, [{ file: 'src/main/scanner.ts', text }]);
    expect(problems).toHaveLength(1);
  });

  it.each(['test/scanner.test.ts', 'scripts/release.mts', 'tools/x.js'])(
    'flags child_process in %s, outside src/',
    (file) => {
      const text = "import { execFile } from 'node:child_process';";
      expect(findGitBoundaryViolations({}, [{ file, text }])).toHaveLength(1);
    },
  );

  it('allows child_process in runGit.ts', () => {
    const text = "import { execFile } from 'node:child_process';";
    expect(findGitBoundaryViolations({}, [{ file: 'src/main/git/runGit.ts', text }])).toEqual([]);
  });

  it('passes on this repo', () => {
    const output = execFileSync(
      process.execPath,
      ['--import', 'tsx', path.join(root, 'scripts/check-git-boundaries.mts')],
      { cwd: root, encoding: 'utf8' },
    );
    expect(output).toContain('lint:git');
  });
});

describe('readSources', () => {
  let dir = '';

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-walk-'));
    const files = [
      'index.ts',
      'src/a.ts',
      'src/main/out/b.mts',
      'src/view.tsx',
      'scripts/dist/c.js',
      'scripts/check-git-boundaries.mts',
      'notes.md',
      'node_modules/pkg/index.js',
      'dist/main.js',
      'out/main.js',
      'coverage/x.js',
      '.git/hooks/h.js',
      'packages/app/node_modules/pkg/index.js',
      'vendor/sub/.git/hooks/h.js',
    ];
    for (const file of files) {
      mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(dir, file), `// ${file}\n`);
    }
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('skips node_modules and .git at any depth and build dirs only at the root', async () => {
    const sources = await readSources(dir);
    expect(sources.map((s) => s.file).sort()).toEqual([
      'index.ts',
      'scripts/dist/c.js',
      'src/a.ts',
      'src/main/out/b.mts',
      'src/view.tsx',
    ]);
    expect(sources.find((s) => s.file === 'src/a.ts')?.text).toBe('// src/a.ts\n');
  });
});
