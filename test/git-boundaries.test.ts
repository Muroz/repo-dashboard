import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type AllowlistEntry,
  findGitBoundaryViolations,
  findRemoteUrlViolations,
  parseAllowlist,
  readSources,
  URL_PARSE_ALLOWLIST,
} from '../scripts/check-git-boundaries.mts';

const root = path.resolve(__dirname, '..');
const SCRIPT = path.join(root, 'scripts/check-git-boundaries.mts');
const SCP_REGEX = '/^([^@]+)@([^:]+):(.*)$/';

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

describe('findRemoteUrlViolations', () => {
  const check = (file: string, text: string, allowlist: AllowlistEntry[] = []): string[] =>
    findRemoteUrlViolations([{ file, text }], allowlist);
  const allow = (file: string): AllowlistEntry[] => [{ file, reason: 'Never sees a remote.' }];

  it.each([
    ['const u = new URL(remote);', 'new URL('],
    ['const u = new URL (remote);', 'new URL('],
    ["import url from 'node:url';\nconst u = url.parse(remote);", 'url.parse('],
  ])('reports %s with file and line', (text, what) => {
    const problems = check('src/main/a.ts', `// first line\n${text}`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`src/main/a.ts:${text.split('\n').length + 1}: ${what}`);
  });

  it.each(['const u = URL.canParse(x);', 'const u = new URLSearchParams(x);', 'path.parse(x);', 'const s = "new URL(";'])(
    'ignores %s',
    (text) => {
      expect(check('src/main/a.ts', text)).toEqual([]);
    },
  );

  it('exempts new URL( and url.parse( in an allowlisted file', () => {
    const text = 'new URL(x);\nurl.parse(x);';
    expect(check('src/main/a.ts', text, allow('main/a.ts'))).toEqual([]);
  });

  it('exempts everything in remoteUrl.ts', () => {
    expect(check('src/main/git/remoteUrl.ts', `new URL(x);\nconst r = ${SCP_REGEX};`)).toEqual([]);
  });

  it('ignores files outside src/', () => {
    expect(check('test/a.test.ts', `new URL(x);\nconst r = ${SCP_REGEX};`)).toEqual([]);
  });

  it.each([
    ['a regex literal', `const r = ${SCP_REGEX};`],
    ['a string passed to new RegExp(', "const r = new RegExp('^([^@]+)@([^:]+):(.*)$');"],
    ['a template passed to new RegExp(', 'const r = new RegExp(`^[^@]+@${HOST}:(.*)$`);'],
    ['a String.raw template passed to new RegExp(', 'const r = new RegExp(String.raw`^[^@]+@\\w+:(.*)$`);'],
  ])('reports %s matching scp-style remotes, even when allowlisted', (_, text) => {
    const problems = check('src/renderer/a.tsx', text, allow('renderer/a.tsx'));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^src\/renderer\/a\.tsx:1: .*scp-style/);
  });

  it.each([
    ['no @', 'const r = /^([^:]+):(.*)$/;'],
    ['a : only before the @', 'const r = /^mailto:(.+)@(.+)$/;'],
    ['@ and : only in a string, not a regex', "const r = /^x$/; const s = '@a:b';"],
    ['a RegExp built from a variable', 'const r = new RegExp(source);'],
  ])('ignores a regex with %s', (_, text) => {
    expect(check('src/main/a.ts', text)).toEqual([]);
  });

  it.each(['', '   '])('reports an allowlist entry with reason %j', (reason) => {
    const problems = check('src/main/a.ts', 'new URL(x);', [{ file: 'main/a.ts', reason }]);
    expect(problems).toEqual(['URL_PARSE_ALLOWLIST entry main/a.ts: reason is empty']);
  });

  it('reports an allowlist entry for a file that is not under src/', () => {
    const problems = check('src/main/a.ts', '', allow('main/gone.ts'));
    expect(problems).toEqual(['URL_PARSE_ALLOWLIST entry main/gone.ts: no such code file under src/']);
  });

  it('gives every real allowlist entry a one-line reason', () => {
    for (const { reason } of URL_PARSE_ALLOWLIST) {
      expect(reason.trim()).not.toBe('');
      expect(reason).not.toContain('\n');
    }
  });
});

describe('parseAllowlist', () => {
  it('reads an array of entries', () => {
    expect(parseAllowlist('[{"file":"a.ts","reason":"r"}]')).toEqual([{ file: 'a.ts', reason: 'r' }]);
  });

  it.each(['{}', '[{"file":"a.ts"}]', '[{"reason":"r"}]', '[null]'])('rejects %s', (json) => {
    expect(() => parseAllowlist(json)).toThrow(/JSON array/);
  });
});

describe('check-git-boundaries.mts on a temporary tree', () => {
  let dir = '';

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  function run(files: Record<string, string>, allowlist: AllowlistEntry[]) {
    dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-remote-url-'));
    for (const [file, text] of Object.entries({ 'package.json': '{}', ...files })) {
      mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    const allowlistPath = path.join(dir, 'allowlist.json');
    writeFileSync(allowlistPath, JSON.stringify(allowlist));
    return spawnSync(
      process.execPath,
      ['--import', 'tsx', SCRIPT, '--root', dir, '--allowlist', allowlistPath],
      { cwd: root, encoding: 'utf8' },
    );
  }

  const allowed = { file: 'main/links.ts', reason: 'Opens note links, never a remote.' };

  it('fails on new URL( in a file not on the allowlist', () => {
    const result = run({ 'src/main/links.ts': '\nnew URL(x);\n' }, []);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('src/main/links.ts:2: new URL(');
  });

  it('passes on new URL( in an allowlisted file', () => {
    const result = run({ 'src/main/links.ts': 'new URL(x);\n' }, [allowed]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('fails on an scp-style regex in an allowlisted file', () => {
    const result = run({ 'src/main/links.ts': `const r = ${SCP_REGEX};\n` }, [allowed]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('src/main/links.ts:1: regex literal');
  });

  it('passes on the same regex in main/git/remoteUrl.ts', () => {
    const result = run({ 'src/main/git/remoteUrl.ts': `const r = ${SCP_REGEX};\nnew URL(x);\n` }, []);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it('fails on an allowlist entry for a missing file and prints it', () => {
    const result = run({ 'src/main/links.ts': '' }, [{ file: 'main/gone.ts', reason: 'Gone.' }]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('main/gone.ts');
  });

  it('fails on an allowlist entry with an empty reason', () => {
    const result = run({ 'src/main/links.ts': 'new URL(x);\n' }, [{ file: 'main/links.ts', reason: '' }]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('main/links.ts: reason is empty');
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
