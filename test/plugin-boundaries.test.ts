import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkFile, collectImports, listFiles } from '../scripts/check-plugin-boundaries.mts';
import { SCRIPT_TEST_TIMEOUT_MS } from './scriptTimeout';

vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

const root = path.resolve(__dirname, '..');
const SCRIPT = path.join(root, 'scripts/check-plugin-boundaries.mts');

// A fake repo root. checkFile only does path arithmetic, so nothing needs to exist.
const REPO = path.join(os.tmpdir(), 'repo-dashboard-plugin-boundaries');
const VALIDATOR = path.join(REPO, 'protocol/validate.mjs');
const SAMPLE = path.join(REPO, 'protocol/examples/sample.mjs');

const specifiers = (file: string, text: string): (string | null)[] =>
  checkFile(file, text, REPO).map((violation) => violation.specifier);

describe('checkFile on protocol/validate.mjs', () => {
  it.each([
    ['a static import', "import Ajv from 'ajv';\n"],
    ['an import() call', "const Ajv = await import('ajv');\n"],
    ['a require() call', "const Ajv = require('ajv');\n"],
  ])('reports ajv loaded through %s', (_form, text) => {
    expect(checkFile(VALIDATOR, text, REPO)).toEqual([
      expect.objectContaining({ file: VALIDATOR, line: 1, specifier: 'ajv', reason: expect.stringContaining('ADR-0046 clause 5') }),
    ]);
  });

  it.each([
    ["export { x } from 'ajv';\n", 'ajv'],
    ["export * from 'ajv/dist/core';\n", 'ajv/dist/core'],
    ["import type { Schema } from 'ajv';\n", 'ajv'],
    ["let s: import('ajv').Schema;\n", 'ajv'],
    ["import Ajv = require('ajv');\n", 'ajv'],
  ])('reports the package in %j', (text, specifier) => {
    const file = path.join(REPO, 'protocol/validate.mts');
    expect(specifiers(file, text)).toEqual([specifier]);
  });

  it.each([
    ['../src/shared/types.ts'],
    ['../package.json'],
    ['./../../outside.mjs'],
    // Shares the `protocol` prefix but is a sibling folder.
    ['../protocol-extra/x.mjs'],
    ['/abs/protocol/x.mjs'],
    ['file:///abs/x.mjs'],
    ['https://example.com/x.mjs'],
    ['node:ajv'],
    ['test'],
  ])('reports %s', (specifier) => {
    expect(specifiers(VALIDATOR, `import x from '${specifier}';\n`)).toEqual([specifier]);
  });

  it.each([
    ['node:path'],
    ['path'],
    ['node:fs'],
    ['fs'],
    ['node:test'],
    ['./schemas/x.json'],
    ['./version.json'],
    ['../protocol/schemas/x.json'],
    ['./lib/helper.mjs'],
    ['./lib/helper.cts'],
    ['./examples/example-plugin/plugin.mjs'],
  ])('allows %s', (specifier) => {
    expect(checkFile(VALIDATOR, `import x from '${specifier}';\n`, REPO)).toEqual([]);
  });

  // The check reads only script files, so a relative import has to name one
  // (or .json data). Otherwise createRequire could run a file the check skips.
  it.each([['./lib/helper'], ['./lib/'], ['./notes.txt'], ['./addon.node'], ['./lib/helper.mjs?v=1']])(
    'reports %s, which names neither a .json file nor a script the check reads',
    (specifier) => {
      expect(checkFile(VALIDATOR, `import x from '${specifier}';\n`, REPO)).toEqual([
        expect.objectContaining({ specifier, reason: expect.stringContaining('names neither a .json file nor a script') }),
      ]);
    },
  );

  it.each([
    ["module.require('ajv');\n", ['ajv']],
    ["obj['require']('ajv');\n", ['ajv']],
    ["module.require('node:path');\n", []],
  ])('checks the module a call to a property named require loads: %j', (text, expected) => {
    expect(specifiers(VALIDATOR, text)).toEqual(expected);
  });

  it.each([
    ['const r = require;\n'],
    ["require.resolve('ajv');\n"],
    ['load({ require });\n'],
    ["const r = globalThis.require;\n"],
    ["const r = globalThis['require'];\n"],
    ["const require = createRequire(import.meta.url);\n"],
  ])('reports require used other than as a direct call in %j', (text) => {
    expect(checkFile(VALIDATOR, text, REPO)).toEqual([
      expect.objectContaining({ specifier: null, reason: expect.stringContaining("can't verify") }),
    ]);
  });

  it('does not report require as an object key or class member name', () => {
    expect(checkFile(VALIDATOR, 'const o = { require: 1 };\nclass A { require() {} }\n', REPO)).toEqual([]);
  });

  it.each([
    ['import()', 'const m = await import(name);\n'],
    ['require()', 'const m = require(name);\n'],
    ['require() with no argument', 'const m = require();\n'],
    ['a template with a substitution', 'const m = await import(`./${name}.mjs`);\n'],
  ])('reports %s whose argument is not a string literal', (_form, text) => {
    expect(checkFile(VALIDATOR, text, REPO)).toEqual([
      expect.objectContaining({ specifier: null, reason: expect.stringContaining("can't verify") }),
    ]);
  });

  it('reads a template literal without substitutions as a module name', () => {
    expect(specifiers(VALIDATOR, 'await import(`ajv`);\n')).toEqual(['ajv']);
  });
});

describe('checkFile under protocol/examples/', () => {
  it.each([['fs'], ['node:fs'], ['fs/promises'], ['node:fs/promises'], ['child_process'], ['node:child_process']])(
    'reports a static import of %s',
    (specifier) => {
      expect(checkFile(SAMPLE, `import * as m from '${specifier}';\n`, REPO)).toEqual([
        expect.objectContaining({ specifier, reason: expect.stringContaining('ADR-0046 clause 9') }),
      ]);
    },
  );

  it.each([
    ["const fs = require('fs');\n", 'fs'],
    ["const fs = await import('node:fs');\n", 'node:fs'],
  ])('reports the banned module in %j', (text, specifier) => {
    expect(specifiers(SAMPLE, text)).toEqual([specifier]);
  });

  it.each([['plugin/lib/read.ts'], ['read.cts'], ['read.jsx'], ['read.tsx'], ['bin/plugin']])(
    'reports a banned module in protocol/examples/%s',
    (name) => {
      const file = path.join(REPO, 'protocol/examples', name);
      expect(specifiers(file, "import { readFile } from 'node:fs/promises';\n")).toEqual(['node:fs/promises']);
    },
  );

  it('parses JSX in .jsx and .tsx files', () => {
    const text = "import fs from 'fs';\nexport const v = <div>{fs ? 'a' : 'b'}</div>;\n";
    for (const name of ['read.jsx', 'read.tsx']) {
      expect(specifiers(path.join(REPO, 'protocol/examples', name), text)).toEqual(['fs']);
    }
  });

  // Every built-in outside the allowlist can reach files, processes or native
  // code, directly or through createRequire, workers or vm.
  it.each([
    ['module'],
    ['node:module'],
    ['worker_threads'],
    ['node:worker_threads'],
    ['vm'],
    ['node:vm'],
    ['os'],
    ['net'],
    ['node:sqlite'],
    ['inspector'],
    ['path/posix'],
  ])('reports %s, which is not on the allowlist', (specifier) => {
    expect(checkFile(SAMPLE, `import * as m from '${specifier}';\n`, REPO)).toEqual([
      expect.objectContaining({ specifier, reason: expect.stringContaining('only the path, process, url and util') }),
    ]);
  });

  it.each([['path'], ['node:path'], ['process'], ['node:process'], ['url'], ['node:url'], ['util'], ['node:util']])(
    'allows %s, which is on the allowlist',
    (specifier) => {
      expect(checkFile(SAMPLE, `import * as m from '${specifier}';\n`, REPO)).toEqual([]);
    },
  );

  it.each([
    ["process.getBuiltinModule('fs');\n", 'getBuiltinModule'],
    ["process.binding('fs');\n", 'binding'],
    ["process._linkedBinding('x');\n", '_linkedBinding'],
    ['process.dlopen(m, file);\n', 'dlopen'],
    ["const p = process;\np.getBuiltinModule('fs');\n", 'getBuiltinModule'],
    ["globalThis.process['binding']('fs');\n", 'binding'],
    ['const { getBuiltinModule } = process;\n', 'getBuiltinModule'],
    ["module.constructor._load('fs');\n", '_load'],
    ["eval('1');\n", 'eval'],
    ["new Function('return 1')();\n", 'Function'],
  ])('reports %j', (text, name) => {
    expect(checkFile(SAMPLE, text, REPO)).toEqual([
      expect.objectContaining({ specifier: name, reason: expect.stringContaining(`uses ${name}`) }),
    ]);
  });

  it.each([
    ["module.require('fs');\n", 'fs'],
    ["obj['require']('child_process');\n", 'child_process'],
  ])('reports the banned module a property named require loads in %j', (text, specifier) => {
    expect(specifiers(SAMPLE, text)).toEqual([specifier]);
  });

  it('allows ordinary code that shares a banned name only as a key or member', () => {
    const text = "const o = { binding: 1, eval: 2 };\nclass A { dlopen() {} }\nprocess.stdout.write(String(o.toString()));\n";
    expect(checkFile(SAMPLE, text, REPO)).toEqual([]);
  });

  it('allows the banned names in protocol/validate.mjs, which is not the example', () => {
    expect(checkFile(VALIDATOR, "process.binding('fs');\neval('1');\n", REPO)).toEqual([]);
  });

  it.each([
    ['./lib/x.mjs', []],
    ['./x.json', []],
    ['../schemas/status.schema.json', []],
    ['../validate.mjs', ['../validate.mjs']],
    ['../lib/helper.mjs', ['../lib/helper.mjs']],
  ])('checks that %s stays in protocol/examples/ unless it is .json data', (specifier, expected) => {
    expect(specifiers(SAMPLE, `import x from '${specifier}';\n`)).toEqual(expected);
  });

  it('applies the clause 5 rule too, under the clause 9 label', () => {
    expect(checkFile(SAMPLE, "import Ajv from 'ajv';\nimport x from '../../src/x.ts';\n", REPO)).toEqual([
      expect.objectContaining({ line: 1, specifier: 'ajv', reason: expect.stringContaining('ADR-0046 clause 9') }),
      expect.objectContaining({ line: 2, specifier: '../../src/x.ts', reason: expect.stringContaining('ADR-0046 clause 9') }),
    ]);
  });

  it('does not report a banned name in a comment or in a string that is not an import', () => {
    const text = "// import fs from 'fs'\n/* require('child_process') */\nconst s = 'child_process';\nconsole.log('fs', s);\n";
    expect(checkFile(SAMPLE, text, REPO)).toEqual([]);
  });

  it('allows the built-ins and protocol files the example may use', () => {
    const text = "import path from 'node:path';\nimport { argv } from 'process';\nimport spec from '../schemas/status.schema.json';\n";
    expect(checkFile(SAMPLE, text, REPO)).toEqual([]);
  });

  it('allows fs in protocol/validate.mjs, which reads the schemas', () => {
    expect(checkFile(VALIDATOR, "import { readFileSync } from 'node:fs';\n", REPO)).toEqual([]);
  });
});

describe('collectImports', () => {
  it('records the line of each import form', () => {
    const text = [
      "import a from 'a';",
      "export { b } from 'b';",
      "const c = require('c');",
      'const d = await import("d");',
      "export const e = 1;",
    ].join('\n');
    expect(collectImports('x.mjs', text)).toEqual([
      { line: 1, specifier: 'a' },
      { line: 2, specifier: 'b' },
      { line: 3, specifier: 'c' },
      { line: 4, specifier: 'd' },
    ]);
  });

  it('ignores an export without a module', () => {
    expect(collectImports('x.mjs', 'const x = 1;\nexport { x };\n')).toEqual([]);
  });

  it('records a call to a property named require at the line of the call', () => {
    expect(collectImports('x.mjs', "\nobj\n  .require('a');\n")).toEqual([{ line: 2, specifier: 'a' }]);
  });
});

const dirs: string[] = [];

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-plugin-boundaries-'));
  dirs.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

function run(repoRoot?: string): { status: number | null; output: string } {
  const args = ['--import', 'tsx', SCRIPT, ...(repoRoot === undefined ? [] : [repoRoot])];
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  return { status: result.status, output: result.stdout + result.stderr };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const relative = (dir: string, file: string): string => path.relative(dir, file).split(path.sep).join('/');

describe('listFiles', () => {
  it('lists every script under protocol/ and each node #! file under protocol/examples/', () => {
    const dir = fixture({
      'protocol/validate.mjs': '',
      'protocol/validate.d.mts': '',
      'protocol/lib/helper.mjs': '',
      'protocol/plugin-check': '#!/usr/bin/env node\n',
      'protocol/schemas/x.json': '',
      'protocol/examples/a/plugin.mjs': '',
      'protocol/examples/a/lib/b.cjs': '',
      'protocol/examples/c.js': '',
      'protocol/examples/d.mts': '',
      'protocol/examples/e.ts': '',
      'protocol/examples/f.cts': '',
      'protocol/examples/g.jsx': '',
      'protocol/examples/h.tsx': '',
      'protocol/examples/bin/run': '#!/usr/bin/env node\nconsole.log(1);\n',
      'protocol/examples/bin/run-flags': '#!/usr/bin/env -S node --no-warnings\n',
      'protocol/examples/LICENSE': 'MIT\n',
      'protocol/examples/a/dashboard-plugin.json': '',
      'protocol/examples/README.md': '',
    });
    const { files, problems } = listFiles(dir);
    expect(files.map((file) => relative(dir, file))).toEqual([
      'protocol/examples/a/lib/b.cjs',
      'protocol/examples/a/plugin.mjs',
      'protocol/examples/bin/run',
      'protocol/examples/bin/run-flags',
      'protocol/examples/c.js',
      'protocol/examples/d.mts',
      'protocol/examples/e.ts',
      'protocol/examples/f.cts',
      'protocol/examples/g.jsx',
      'protocol/examples/h.tsx',
      'protocol/lib/helper.mjs',
      'protocol/validate.d.mts',
      'protocol/validate.mjs',
    ]);
    expect(problems).toEqual([]);
  });

  it('reports each symlink under protocol/ and each #! file under protocol/examples/ that is not node', () => {
    const dir = fixture({
      'protocol/validate.mjs': '',
      'protocol/examples/plugin.mjs': '',
      'protocol/examples/bin/run': '#!/bin/sh\ncat "$1"\n',
      'outside/read.mjs': "import fs from 'node:fs';\n",
    });
    symlinkSync(path.join(dir, 'outside/read.mjs'), path.join(dir, 'protocol/examples/read.mjs'));
    symlinkSync(path.join(dir, 'outside'), path.join(dir, 'protocol/examples/lib'));
    symlinkSync(path.join(dir, 'outside/read.mjs'), path.join(dir, 'protocol/helper.mjs'));
    const { files, problems } = listFiles(dir);
    expect(files.map((file) => relative(dir, file))).toEqual(['protocol/examples/plugin.mjs', 'protocol/validate.mjs']);
    expect(problems.map(({ file, reason }) => [relative(dir, file), reason.split(',')[0]])).toEqual([
      ['protocol/examples/bin/run', 'runs a program other than node'],
      ['protocol/examples/lib', 'is a symlink'],
      ['protocol/examples/read.mjs', 'is a symlink'],
      ['protocol/helper.mjs', 'is a symlink'],
    ]);
  });

  it('returns nothing when protocol/ does not exist', () => {
    expect(listFiles(fixture({ 'README.md': '' }))).toEqual({ files: [], problems: [] });
  });
});

describe('check-plugin-boundaries script', () => {
  it('passes on this repo', () => {
    const { status, output } = run();
    expect(output).toContain('lint:plugins:');
    expect(status).toBe(0);
  });

  it('passes the real validator and example plugin', () => {
    const { files, problems } = listFiles(root);
    for (const file of files) {
      expect(checkFile(file, readFileSync(file, 'utf8'), root)).toEqual([]);
    }
    expect(problems).toEqual([]);
    expect(files).toContain(path.join(root, 'protocol/validate.mjs'));
    expect(files).toContain(path.join(root, 'protocol/examples/example-plugin/plugin.mjs'));
  });

  it('fails on a symlink or a non-node #! file, naming the file', () => {
    const dir = fixture({ 'protocol/examples/bin/run': '#!/bin/sh\n', 'outside/x.mjs': '' });
    symlinkSync(path.join(dir, 'outside/x.mjs'), path.join(dir, 'protocol/examples/x.mjs'));
    const { status, output } = run(dir);
    expect(status).toBe(1);
    expect(output).toContain('protocol/examples/bin/run runs a program other than node');
    expect(output).toContain('protocol/examples/x.mjs is a symlink');
  });

  it('fails on a violation in each covered file, naming file, line and module', () => {
    const dir = fixture({
      'protocol/validate.mjs': "import path from 'node:path';\nimport Ajv from 'ajv';\n",
      'protocol/examples/p/plugin.mjs': "\n\nconst fs = require('fs');\n",
    });
    const { status, output } = run(dir);
    expect(status).toBe(1);
    expect(output).toContain('protocol/validate.mjs:2 ajv not a Node built-in');
    expect(output).toContain('protocol/examples/p/plugin.mjs:3 fs the example plugin may import only the path, process, url and util');
  });

  it('reports a non-literal module name as <non-literal>', () => {
    const dir = fixture({ 'protocol/validate.mjs': 'await import(name);\n' });
    const { status, output } = run(dir);
    expect(status).toBe(1);
    expect(output).toContain("protocol/validate.mjs:1 <non-literal> non-literal module name the check can't verify");
  });

  it('checks a validator helper and a node #! file under protocol/examples/', () => {
    const dir = fixture({
      'protocol/lib/helper.mjs': "import Ajv from 'ajv';\n",
      'protocol/examples/bin/run': "#!/usr/bin/env node\nprocess.getBuiltinModule('fs');\n",
    });
    const { status, output } = run(dir);
    expect(status).toBe(1);
    expect(output).toContain('protocol/lib/helper.mjs:1 ajv not a Node built-in');
    expect(output).toContain('protocol/examples/bin/run:2 getBuiltinModule uses getBuiltinModule');
  });

  it('passes a repo with neither the validator nor the examples', () => {
    const { status, output } = run(fixture({ 'README.md': '' }));
    expect(output).toContain('lint:plugins: 0 file(s)');
    expect(status).toBe(0);
  });
});
