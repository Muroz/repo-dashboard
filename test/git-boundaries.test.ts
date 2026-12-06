import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type AllowlistEntry,
  findCredentialFillImportViolations,
  findGitBoundaryViolations,
  findGitFileReadViolations,
  findRemoteUrlViolations,
  findWorkerThreadsImportViolations,
  parseAllowlist,
  readSources,
  URL_PARSE_ALLOWLIST,
} from '../scripts/check-git-boundaries.mts';
import { SCRIPT_TEST_TIMEOUT_MS } from './scriptTimeout';

vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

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

  it.each(['src/main/plugins/shellEnv.ts', 'src/main/plugins/runner.ts', 'test/unit/pluginRunner.test.ts'])(
    'allows child_process in %s',
    (file) => {
      const text = "import { spawn } from 'node:child_process';";
      expect(findGitBoundaryViolations({}, [{ file, text }])).toEqual([]);
    },
  );

  it('flags child_process in another file under src/main/plugins/', () => {
    const text = "import { spawn } from 'node:child_process';";
    expect(findGitBoundaryViolations({}, [{ file: 'src/main/plugins/other.ts', text }])).toEqual([
      'src/main/plugins/other.ts: imports child_process; run git through runGit instead',
    ]);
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

describe('findCredentialFillImportViolations (ADR-0044 clause 1)', () => {
  const check = (file: string, text: string) => findCredentialFillImportViolations([{ file, text }]);
  const ORCHESTRATOR = 'src/main/scan/orchestrator.ts';

  it('reports an import from src/main/scan/orchestrator.ts', () => {
    const problems = check(ORCHESTRATOR, "// first\nimport { fillCredential } from '../git/credentialFill';\n");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`${ORCHESTRATOR}:2: imports src/main/git/credentialFill.ts`);
  });

  it('does not report an import from src/main/hosts/hostCounts.ts', () => {
    expect(check('src/main/hosts/hostCounts.ts', "import { fillCredential } from '../git/credentialFill';\n")).toEqual([]);
  });

  it.each([
    ['a .ts extension', "import { fillCredential } from '../git/credentialFill.ts';"],
    ['a .js extension', "import { fillCredential } from '../git/credentialFill.js';"],
    ['a namespace import', "import * as fill from '../git/credentialFill';"],
    ['a type-only import', "import type { Credential } from '../git/credentialFill';"],
    ['a side-effect import', "import '../git/credentialFill';"],
    ['a re-export', "export { fillCredential } from '../git/credentialFill';"],
    ['a star re-export', "export * from '../git/credentialFill';"],
    ['a dynamic import', "const m = await import('../git/credentialFill');"],
    ['a require', "const m = require('../git/credentialFill');"],
    ['an import = require', "import m = require('../git/credentialFill');"],
    ['an import type', "type F = typeof import('../git/credentialFill').fillCredential;"],
    ['a roundabout path', "import { fillCredential } from '../../main/git/../git/credentialFill';"],
    ['other letter case', "import { fillCredential } from '../git/CredentialFill';"],
    ['a unicode escape', "import { fillCredential } from '../git/credential\\u0046ill';"],
    ['an identity escape', "import { fillCredential } from '../git/\\credentialFill';"],
    ['a code point escape', "import { fillCredential } from '../git/credential\\u{46}ill';"],
    ['a hex escape', "import { fillCredential } from '../git/credential\\x46ill';"],
    ['a line continuation (LF)', "import { fillCredential } from '../git/credential\\\nFill';"],
    ['a line continuation (CRLF)', "import { fillCredential } from '../git/credential\\\r\nFill';"],
    ['a line continuation (CR)', "import { fillCredential } from '../git/credential\\\rFill';"],
    ['a line continuation (U+2028)', "import { fillCredential } from '../git/credential\\ Fill';"],
    ['a line continuation (U+2029)', "import { fillCredential } from '../git/credential\\ Fill';"],
    ['a no-substitution template', 'const m = await import(`../git/credentialFill`);'],
  ])('reports %s', (_, text) => {
    expect(check(ORCHESTRATOR, text)).toHaveLength(1);
  });

  it.each([
    ['src/main/git/credentialFill.test.ts'],
    ['src/main/__tests__/x.test.ts'],
    ['test/unit/hostCounts.test.ts'],
    ['src/main/__tests__/helper.ts'],
    ['e2e/x.spec.ts'],
    ['src/main/x.test.tsx'],
    ['src/main/x.test.jsx'],
    ['src/main/x.test.mts'],
    ['src/main/x.test.cts'],
    ['src/main/x.test.js'],
    ['src/main/x.test.mjs'],
    ['src/main/x.test.cjs'],
  ])('does not report the test file %s', (file) => {
    const specifier = path.posix.relative(path.posix.dirname(file), 'src/main/git/credentialFill');
    expect(check(file, `import { fillCredential } from './${specifier}';`)).toEqual([]);
  });

  it.each([
    ['src/main/testing/x.ts'],
    ['src/main/e2eLog.ts'],
    ['src/main/test/x.ts'],
    ['src/main/x.spec.ts'],
    ['src/main/xtest.ts'],
    ['src/main/x.test.helper.ts'],
    ['src/test/x.ts'],
  ])('reports the non-test file %s', (file) => {
    const specifier = path.posix.relative(path.posix.dirname(file), 'src/main/git/credentialFill');
    expect(check(file, `import { fillCredential } from './${specifier}';`)).toHaveLength(1);
  });

  it.each([
    ['another module', "import { runGit } from '../git/runGit';"],
    ['a package of the same name', "import x from 'credentialFill';"],
    ['a similar name', "import x from '../git/credentialFillHelpers';"],
    ['the name in a string', "const s = '../git/credentialFill';"],
    ['the name in a comment', "// import { fillCredential } from '../git/credentialFill';"],
  ])('ignores %s', (_, text) => {
    expect(check(ORCHESTRATOR, text)).toEqual([]);
  });

  it('fails the script on a temporary tree with an import from the orchestrator', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-credential-boundary-'));
    try {
      const files = {
        'package.json': '{}',
        'src/main/git/credentialFill.ts': 'export const fillCredential = 1;\n',
        'src/main/hosts/hostCounts.ts': "import { fillCredential } from '../git/credentialFill';\n",
        'src/main/scan/orchestrator.ts': "import { fillCredential } from '../git/credentialFill';\n",
      };
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
        writeFileSync(path.join(dir, file), text);
      }
      const result = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, '--root', dir], { cwd: root, encoding: 'utf8' });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('src/main/scan/orchestrator.ts:1: imports src/main/git/credentialFill.ts');
      expect(result.stderr).not.toContain('src/main/hosts/hostCounts.ts:');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('findWorkerThreadsImportViolations (ADR-0051 clause 6)', () => {
  const check = (file: string, text: string) => findWorkerThreadsImportViolations([{ file, text }]);
  const SCAN_FILE = 'src/main/scan/sample.ts';

  it.each([
    ['a static import', "import { Worker } from 'node:worker_threads';"],
    ['an export from', "export { Worker } from 'worker_threads';"],
    ['a dynamic import', "const m = await import('node:worker_threads');"],
    ['a require', "const m = require('worker_threads');"],
  ])('reports %s in a file under src/main/scan/', (_, text) => {
    const problems = check(SCAN_FILE, `// first\n${text}\n`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^src\/main\/scan\/sample\.ts:2: imports (node:)?worker_threads;/);
  });

  it('reports a file deeper under src/main/scan/, tests included', () => {
    expect(check('src/main/scan/__tests__/x.test.ts', "import 'node:worker_threads';")).toHaveLength(1);
  });

  it('does not report the same import in src/main/git/sample.ts', () => {
    expect(check('src/main/git/sample.ts', "import { Worker } from 'node:worker_threads';")).toEqual([]);
  });

  it.each([
    ['a line comment', "// import { Worker } from 'node:worker_threads';"],
    ['a block comment', "/* require('worker_threads') */"],
    ['a string literal', "const s = 'worker_threads';"],
    ['a string naming the node: form', "const s = 'node:worker_threads';"],
    ['a similar module', "import x from 'worker_threads_polyfill';"],
  ])('does not report %s under src/main/scan/', (_, text) => {
    expect(check(SCAN_FILE, text)).toEqual([]);
  });

  it('fails the script on a temporary tree with the import under src/main/scan/', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-worker-boundary-'));
    try {
      const files = {
        'package.json': '{}',
        'src/main/scan/walker.ts': "import { Worker } from 'node:worker_threads';\n",
        'src/main/git/pool.ts': "import { Worker } from 'node:worker_threads';\n",
      };
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
        writeFileSync(path.join(dir, file), text);
      }
      const result = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, '--root', dir], { cwd: root, encoding: 'utf8' });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('src/main/scan/walker.ts:1: imports node:worker_threads');
      expect(result.stderr).not.toContain('src/main/git/pool.ts');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('findGitFileReadViolations (ADR-0053 clause 5)', () => {
  const check = (file: string, text: string) => findGitFileReadViolations([{ file, text }]);
  const GIT_FILE = 'src/main/git/x.ts';
  const READ_FILE_IMPORT = "import { readFile } from 'node:fs/promises';";

  it.each([
    ['a named import', READ_FILE_IMPORT, 'readFile'],
    ['an aliased named import', "import { readFile as rf } from 'fs/promises';\nawait rf(p);", 'readFile'],
    ['a namespace access', "import * as fs from 'node:fs';\nfs.readFileSync(p);", 'readFileSync'],
    ['a default-import access', "import fs from 'fs';\nfs.promises.readFile(p);", 'readFile'],
    ['a dynamic import', "const fsp = await import('node:fs/promises');\nawait fsp.readFile(p);", 'readFile'],
  ])('reports %s once, with file and line', (_, text, name) => {
    const problems = check(GIT_FILE, `// first\n${text}\n`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      new RegExp(`^src/main/git/x\\.ts:\\d+: fs read API '${name}' not allowed in src/main/git or src/main/scan`),
    );
  });

  it('gives the line of the use, not of the import', () => {
    expect(check(GIT_FILE, "import * as fs from 'node:fs';\n\n\nfs.readFileSync(p);\n")[0]).toMatch(/^src\/main\/git\/x\.ts:4: /);
  });

  it.each([
    ['readFileSync', "import { readFileSync } from 'node:fs';"],
    ['createReadStream', "import { createReadStream } from 'fs';"],
    ['open', "import { open } from 'node:fs/promises';"],
    ['openSync', "import { openSync } from 'node:fs';"],
    ['read', "import { read } from 'fs';"],
    ['readSync', "import { readSync } from 'node:fs';"],
    ['readv', "import { readv } from 'fs';"],
    ['readvSync', "import { readvSync } from 'node:fs';"],
    ['openAsBlob', "import { openAsBlob } from 'node:fs';"],
  ])('reports a named import of %s', (name, text) => {
    expect(check(GIT_FILE, text)).toEqual([
      `${GIT_FILE}:1: fs read API '${name}' not allowed in src/main/git or src/main/scan (ADR-0053 clause 5)`,
    ]);
  });

  it.each([
    [
      'an inline dynamic import',
      "export async function f(p: string) {\n  return (await import('node:fs/promises')).readFile(p);\n}",
    ],
    ['a require binding', "const fs = require('fs');\nfs.readFileSync(p);"],
    ['an inline require', "require('node:fs').readFileSync(p);"],
    ['an import = require', "import fs = require('fs');\nfs.readFileSync(p);"],
    ['a promises named import', "import { promises as fsp } from 'node:fs';\nfsp.readFile(p);"],
    ['a promises binding', "import fs from 'fs';\nconst fsp = fs.promises;\nfsp.readFile(p);"],
    ['an element access', "import * as fs from 'node:fs';\nfs['readFileSync'](p);"],
    ['a destructured require', "const { readFileSync } = require('fs');"],
    ['a destructured dynamic import', "const { readFile: rf } = await import('node:fs/promises');"],
    ['a destructure through promises', "const { promises: { readFile } } = require('fs');"],
    ['a re-export', "export { readFile } from 'node:fs/promises';"],
    ['a namespace openAsBlob access', "import * as fs from 'node:fs';\nawait fs.openAsBlob(p);"],
    ['an element access to promises', "import * as fs from 'node:fs';\nfs['promises'].readFile(p);"],
    ['an access through as', "import fs from 'fs';\n(fs as typeof fs).readFileSync(p);"],
    ['an access through satisfies', "import fs from 'fs';\n(fs satisfies object).readFileSync(p);"],
    ['an access through a non-null assertion', "import fs from 'fs';\nfs!.readFileSync(p);"],
    // Routes through the module's `default` object.
    ['an inline dynamic import through default', "(await import('fs')).default.readFileSync(p);"],
    ['an element access to default', "(await import('fs'))['default'].readFileSync(p);"],
    ['a destructured default', "const { default: fs } = await import('node:fs');\nfs.readFileSync(p);"],
    ['a default named import', "import { default as fs } from 'fs';\nfs.readFileSync(p);"],
    ['a destructure through default', "const { default: { readFileSync } } = await import('fs');"],
    // Re-exports of a whole fs module or of its `promises` or `default` object.
    ['a default re-export', "export { default } from 'fs';"],
    ['an aliased default re-export', "export { default as fs } from 'node:fs';"],
    ['a promises re-export', "export { promises } from 'fs';"],
    ['an export star', "export * from 'node:fs/promises';"],
    ['an export star as', "export * as fs from 'fs';"],
    // Other loaders: any call whose first argument names an fs module.
    ['process.getBuiltinModule', "process.getBuiltinModule('node:fs').readFileSync(p);"],
    ['module.require', "const fs = module.require('fs');\nfs.readFileSync(p);"],
    ['a createRequire result', "const req = createRequire(import.meta.url);\nreq('fs').readFileSync(p);"],
    // Destructuring outside a variable declaration.
    ['a parameter default', "function f({ readFile } = fsp) {}\nimport * as fsp from 'node:fs/promises';"],
    ['a nested parameter default', "import fs from 'fs';\nfunction f({ promises: { readFile } } = fs) {}"],
    ['an assignment pattern', "import fs from 'fs';\nlet readFileSync;\n({ readFileSync } = fs);"],
    ['an aliased assignment pattern', "import fs from 'fs';\nlet rf;\n({ readFileSync: rf = null } = fs);"],
    ['a nested assignment pattern', "import fs from 'fs';\nlet rf;\n({ promises: { readFile: rf } } = fs);"],
    ['a binding from an assignment pattern', "import fs from 'fs';\nlet p;\n({ promises: p } = fs);\np.readFile(x);"],
  ])('reports %s', (_, text) => {
    expect(check(GIT_FILE, text)).toHaveLength(1);
  });

  it('reports a read in a .tsx file that uses JSX', () => {
    const text = "import fs from 'fs';\nexport const v = <div>{fs.readFileSync(p, 'utf8')}</div>;";
    expect(check('src/main/git/x.tsx', text)).toEqual([
      "src/main/git/x.tsx:2: fs read API 'readFileSync' not allowed in src/main/git or src/main/scan (ADR-0053 clause 5)",
    ]);
  });

  it('names the re-exported object and module', () => {
    expect(check(GIT_FILE, "export * from 'node:fs';")).toEqual([
      `${GIT_FILE}:1: re-export of '*' from 'node:fs' not allowed in src/main/git or src/main/scan (ADR-0053 clause 5)`,
    ]);
  });

  it.each([
    ['src/main/git/repoFilters.ts'],
    ['src/main/git/foo.test.ts'],
    ['src/main/git/foo.spec.ts'],
    ['src/main/git/foo.test.tsx'],
    ['src/main/scan/foo.spec.mts'],
    ['src/main/scan/__tests__/a.ts'],
    ['src/main/git/__fixtures__/a.ts'],
  ])('does not report a readFile import in %s', (file) => {
    expect(check(file, READ_FILE_IMPORT)).toEqual([]);
  });

  it('reports a file whose name only contains repoFilters', () => {
    expect(check('src/main/git/repoFiltersHelper.ts', READ_FILE_IMPORT)).toHaveLength(1);
  });

  it('reports a file under src/main/scan/', () => {
    expect(check('src/main/scan/orchestrator.ts', READ_FILE_IMPORT)).toHaveLength(1);
  });

  it('reports a path written with backslashes', () => {
    expect(check('src\\main\\git\\x.ts', READ_FILE_IMPORT)).toHaveLength(1);
  });

  it.each(['src/main/scan/walker.ts', 'src/main/git/worktrees.ts'])(
    'does not report lstat, stat, readdir, realpath or existsSync in %s',
    (file) => {
      const text = [
        "import { lstat, stat, readdir, realpath } from 'node:fs/promises';",
        "import { lstat as l, stat as s, readdir as r, realpath as rp, existsSync } from 'node:fs';",
        "import * as fs from 'node:fs';",
        'fs.lstatSync(p); fs.statSync(p); fs.readdirSync(p); fs.realpathSync(p); fs.existsSync(p);',
      ].join('\n');
      expect(check(file, text)).toEqual([]);
    },
  );

  it('does not report a readFile import under src/main/plugins/', () => {
    expect(check('src/main/plugins/x.ts', READ_FILE_IMPORT)).toEqual([]);
  });

  it.each([
    ['a readFile from another module', "import { readFile } from './files';\nreadFile(p);"],
    ['a method on an unrelated object', 'stream.read(); handle.readFile(p);'],
    ['the name in a comment', "// import { readFile } from 'node:fs/promises';"],
    ['the name in a string', "const s = 'fs.readFileSync';"],
    ['a writeFile import', "import { writeFile } from 'node:fs/promises';"],
    ['a call naming another module', "load('./fs').readFile(p); require('fs-extra').readFileSync(p);"],
    ['default on an unrelated object', "import other from './other';\nother.default.readFileSync(p);"],
    ['a re-export from another module', "export * from './fs';\nexport { default } from './files';"],
    ['a named export of writeFile', "export { writeFile } from 'node:fs/promises';"],
    ['a parameter default from another object', 'function f({ readFile } = helpers) {}'],
    ['an assignment pattern from another object', 'let readFile;\n({ readFile } = helpers);'],
    ['an assignment pattern taking stat from fs', "import fs from 'fs';\nlet stat;\n({ stat } = fs);"],
  ])('ignores %s', (_, text) => {
    expect(check(GIT_FILE, text)).toEqual([]);
  });

  it('fails the script on a temporary tree with a read under src/main/scan/', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-git-read-boundary-'));
    try {
      const files = {
        'package.json': '{}',
        'src/main/scan/heads.ts': "import { readFile } from 'node:fs/promises';\n",
        'src/main/git/repoFilters.ts': "import { readFile } from 'node:fs/promises';\n",
      };
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
        writeFileSync(path.join(dir, file), text);
      }
      const result = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, '--root', dir], { cwd: root, encoding: 'utf8' });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("src/main/scan/heads.ts:1: fs read API 'readFile'");
      expect(result.stderr).not.toContain('src/main/git/repoFilters.ts');
    } finally {
      rmSync(dir, { recursive: true, force: true });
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

  it('fails on child_process in an unlisted file under src/main/plugins/', () => {
    const spawnImport = "import { spawn } from 'node:child_process';\n";
    const result = run({ 'src/main/plugins/shellEnv.ts': spawnImport, 'src/main/plugins/other.ts': spawnImport }, []);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('src/main/plugins/other.ts: imports child_process');
    expect(result.stderr).not.toContain('src/main/plugins/shellEnv.ts');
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
