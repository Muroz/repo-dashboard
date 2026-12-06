import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkFile,
  checkJobCallImports,
  checkKillCalls,
  checkPluginTimers,
  checkRunnerImports,
  checkSourceFile,
  checkTransitivePluginImports,
  collectImports,
  listCodeFiles,
  listFiles,
  listSourceFiles,
} from '../scripts/check-plugin-boundaries.mts';
import { SCRIPT_TEST_TIMEOUT_MS } from './scriptTimeout';

vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

const root = path.resolve(__dirname, '..');
const SCRIPT = path.join(root, 'scripts/check-plugin-boundaries.mts');

// A fake repo root. checkFile only does path arithmetic, so nothing needs to exist.
const REPO = path.join(os.tmpdir(), 'repo-dashboard-plugin-boundaries');
const VALIDATOR = path.join(REPO, 'protocol/validate.mjs');
const PLUGIN_CHECK = path.join(REPO, 'protocol/plugin-check');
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

  // The allowlist holds only what the example needs. Some built-ins outside it,
  // such as module, worker_threads and vm, can reach files, processes or native
  // code; others, such as path/posix, are refused only because they aren't listed.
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

  describe('the example plugin job-state file', () => {
    const JOB_STATE = path.join(REPO, 'protocol/examples/example-plugin/jobState.mjs');
    const PLUGIN = path.join(REPO, 'protocol/examples/example-plugin/plugin.mjs');

    it.each([['fs'], ['node:fs'], ['os'], ['node:os'], ['path'], ['node:process']])('allows %s in jobState.mjs', (specifier) => {
      expect(checkFile(JOB_STATE, `import * as m from '${specifier}';\n`, REPO)).toEqual([]);
    });

    it.each([['fs'], ['node:fs'], ['os'], ['node:os']])('still reports %s in plugin.mjs', (specifier) => {
      expect(checkFile(PLUGIN, `import * as m from '${specifier}';\n`, REPO)).toEqual([
        expect.objectContaining({ specifier, reason: expect.stringContaining('only the path, process, url and util built-ins') }),
      ]);
    });

    it.each([['child_process'], ['node:child_process'], ['fs/promises'], ['net']])('still reports %s in jobState.mjs', (specifier) => {
      expect(checkFile(JOB_STATE, `import * as m from '${specifier}';\n`, REPO)).toEqual([
        expect.objectContaining({
          specifier,
          reason: 'the example plugin may import only the path, process, url, util, fs and os built-ins in this file (ADR-0046 clause 9)',
        }),
      ]);
    });

    it('still reports child_process loaded by require and the banned names in jobState.mjs', () => {
      expect(specifiers(JOB_STATE, "const cp = require('child_process');\nprocess.getBuiltinModule('fs');\n")).toEqual([
        'child_process',
        'getBuiltinModule',
      ]);
    });

    it('allows fs only in that exact file, not in another jobState.mjs', () => {
      const other = path.join(REPO, 'protocol/examples/other-plugin/jobState.mjs');
      expect(specifiers(other, "import fs from 'node:fs';\n")).toEqual(['node:fs']);
    });
  });
});

describe('checkFile on protocol/plugin-check', () => {
  it.each([
    ['a require() call', "const Ajv = require('ajv');\n", 'ajv'],
    ['an import() call', "const Ajv = await import('ajv');\n", 'ajv'],
    ['a require() of a file outside protocol/', "require('../src/shared/types.js');\n", '../src/shared/types.js'],
  ])('reports %s', (_form, text, specifier) => {
    expect(checkFile(PLUGIN_CHECK, text, REPO)).toEqual([
      expect.objectContaining({ specifier, reason: expect.stringContaining('ADR-0046 clause 5') }),
    ]);
  });

  it('allows built-ins and the validator next to it', () => {
    const text = "const cp = require('node:child_process');\nconst fs = require('fs');\nimport('./validate.mjs');\n";
    expect(checkFile(PLUGIN_CHECK, text, REPO)).toEqual([]);
  });
});

describe('checkSourceFile', () => {
  const TS = path.join(REPO, 'src/x.ts');

  it.each([
    ['a plain key', "const s = { $schema: 'https://json-schema.org/draft/2020-12/schema' };\n"],
    ['a quoted key', "export default { '$schema': 'x' };\n"],
    ['a shorthand key', 'const $schema = 1;\nconst s = { a: 1, $schema };\n'],
    ['a computed string key', "const s = { ['$schema']: 'x' };\n"],
    ['a nested literal', "const s = { a: { b: [{ $schema: 'x' }] } };\n"],
  ])('reports %s', (_form, text) => {
    expect(checkSourceFile(TS, text)).toEqual([
      expect.objectContaining({ file: TS, specifier: '$schema', reason: expect.stringContaining('ADR-0046 clause 6') }),
    ]);
  });

  it('reports the line of each $schema key in a .tsx file', () => {
    const file = path.join(REPO, 'src/renderer/View.tsx');
    const text = "const a = <div />;\nconst s = {\n  $schema: 'x',\n};\n";
    expect(checkSourceFile(file, text).map((violation) => violation.line)).toEqual([3]);
  });

  it.each([
    ['a type member', 'interface S { $schema: string }\ntype T = { $schema?: string };\n'],
    ['a property read', 'const v = schema.$schema;\n'],
    ['a string', "const s = '$schema';\n"],
    ['a comment', '// { $schema: 1 }\n'],
  ])('allows $schema in %s', (_form, text) => {
    expect(checkSourceFile(TS, text)).toEqual([]);
  });

  it('reports a top-level $schema key in a .json file, but not a nested one', () => {
    const file = path.join(REPO, 'src/data.json');
    expect(checkSourceFile(file, '{\n  "title": "T",\n  "$schema": "x"\n}\n')).toEqual([
      expect.objectContaining({ file, line: 3, specifier: '$schema' }),
    ]);
    expect(checkSourceFile(file, '{ "a": { "$schema": "x" } }\n')).toEqual([]);
    expect(checkSourceFile(file, '[{ "$schema": "x" }]\n')).toEqual([]);
  });
});

describe('checkRunnerImports', () => {
  const ROOT = '/repo';
  const reasons = (file: string, text: string): string[] =>
    checkRunnerImports(file, text, ROOT).map((violation) => `${violation.line} ${violation.specifier} ${violation.reason}`);

  it.each([
    ['src/main/other.ts', "import { createPluginRunner } from './plugins/runner';\n"],
    ['src/main/other.ts', "import { createPluginRunner } from './plugins/runner.ts';\n"],
    ['src/main/other.ts', "export * from './plugins/runner.js';\n"],
    ['src/main/other.ts', "import type { PluginRunner } from './plugins/Runner';\n"],
    ['src/main/other.ts', "const m = await import('./plugins/runner');\n"],
    ['src/main/other.ts', "import x from '/repo/src/main/plugins/runner.ts';\n"],
    ['src/main/scan/pool.ts', "import { createPluginRunner } from '../plugins/runner';\n"],
    ['test/unit/other.test.ts', "import { describeForReview } from '../../src/main/plugins/runner';\n"],
    ['e2e/fixtures/plugin.ts', "import { describeForReview } from '../../src/main/plugins/runner';\n"],
  ])('reports %s importing the runner with %j', (file, text) => {
    expect(reasons(file, text)).toEqual([
      expect.stringMatching(/^1 .* imports src\/main\/plugins\/runner\.ts, which only .* may import \(ADR-0047 clause 9\)$/),
    ]);
  });

  it.each([
    'src/main/scan/orchestrator.ts',
    'src/main/plugins/registry.ts',
    'src/main/plugins/pluginIpc.ts',
    'test/unit/pluginRunner.test.ts',
    'src/main/plugins/jobPool.ts',
    'test/unit/jobPool.test.ts',
  ])('allows %s to import the runner', (file) => {
    const specifier = path.posix.relative(path.posix.dirname(file), 'src/main/plugins/runner');
    const text = `import { createPluginRunner } from '${specifier.startsWith('.') ? specifier : `./${specifier}`}';\n`;
    expect(checkRunnerImports(file, text, ROOT)).toEqual([]);
  });

  it.each([
    ['src/renderer/views/Plugins.tsx', "import { runPlugin } from '../../main/plugins/runner';\n"],
    ['src/renderer/views/Plugins.tsx', "import { hashPluginFiles } from '../../main/plugins/pluginHash';\n"],
    ['src/renderer/views/Plugins.tsx', "import type { ShellEnv } from '../../main/plugins/shellEnv';\n"],
    ['src/renderer/x.ts', "import * as plugins from '../main/plugins';\n"],
    ['src/preload/preload.ts', "import { PROTOCOL_SCHEMAS } from '../main/plugins/protocolSchemas';\n"],
    ['src/preload/preload.ts', "const r = require('../main/plugins/runner');\n"],
  ])('reports %s importing from src/main/plugins/ with %j', (file, text) => {
    expect(reasons(file, text)).toEqual([
      expect.stringMatching(/^1 .* a renderer or preload file imports from src\/main\/plugins\/ \(ADR-0047 clause 9\)$/),
    ]);
  });

  it.each([
    ['src/renderer/x.ts', "import type { PluginRunResult } from '../shared/types';\n"],
    ['src/renderer/x.ts', "import { x } from '../main/pluginsList';\n"],
    ['src/main/plugins/registry.ts', "import { hashPluginFiles } from './pluginHash';\n"],
    ['e2e/fixtures/plugin.ts', "import { hashPluginFiles } from '../../src/main/plugins/pluginHash';\n"],
    ['src/main/other.ts', "import runner from 'runner';\n"],
    ['src/main/other.ts', "import x from '/elsewhere/src/main/plugins/runner.ts';\n"],
  ])('allows %s with %j', (file, text) => {
    expect(checkRunnerImports(file, text, ROOT)).toEqual([]);
  });
});

describe('checkJobCallImports', () => {
  const ROOT = '/repo';
  const IPC = 'src/main/plugins/pluginIpc.ts';
  const found = (file: string, text: string): string[] =>
    checkJobCallImports(file, text, ROOT).map((violation) => `${violation.line} ${violation.specifier}`);

  it('reports runJobCall imported by name into pluginIpc.ts', () => {
    expect(checkJobCallImports(IPC, "import { runJobCall } from './runner';\n", ROOT)).toEqual([
      {
        file: IPC,
        line: 1,
        specifier: './runner',
        reason:
          'imports runJobCall from src/main/plugins/runner.ts, which only src/main/plugins/jobPool.ts, test/unit/jobPool.test.ts or test/unit/pluginRunner.test.ts may do (ADR-0057 clause 2)',
      },
    ]);
  });

  it.each([
    ["import { createPluginRunner, runJobCall as run } from './runner.ts';\n"],
    ["import type { runJobCall } from './runner.js';\n"],
    ["import { type runJobCall } from './Runner';\n"],
    ["import def, { runJobCall } from './runner';\n"],
    ["import { runJobCall } from '/repo/src/main/plugins/runner';\n"],
    ["import { runJobCall } from './runner/index';\n"],
    ["export { runJobCall } from './runner';\n"],
    ["export { runJobCall as call } from './runner';\n"],
  ])('reports the named import or re-export in %j', (text) => {
    expect(found(IPC, text)).toEqual([expect.stringMatching(/^1 /)]);
    expect(checkJobCallImports(IPC, text, ROOT)[0]?.reason).toMatch(/^imports runJobCall from/);
  });

  it.each([
    ["import * as runner from './runner';\n"],
    ["import type * as runner from './runner';\n"],
    ["export * from './runner';\n"],
    ["export * as runner from './runner';\n"],
    ["const runner = require('./runner');\n"],
    ["const runner = module.require('./runner.ts');\n"],
    ["import runner = require('./runner');\n"],
    ["const runner = await import('./runner');\n"],
  ])('reports loading the whole runner with %j', (text) => {
    expect(found(IPC, text)).toEqual(['1 ' + /'([^']+)'/.exec(text)![1]]);
    expect(checkJobCallImports(IPC, text, ROOT)[0]?.reason).toMatch(/^loads all of src\/main\/plugins\/runner\.ts, runJobCall included/);
  });

  it.each([
    ['src/main/plugins/registry.ts', "\nimport * as runner from './runner';\n", ['2 ./runner']],
    ['src/main/scan/orchestrator.ts', "import { runJobCall } from '../plugins/runner';\n", ['1 ../plugins/runner']],
    ['test/unit/other.test.ts', "require('../../src/main/plugins/runner');\n", ['1 ../../src/main/plugins/runner']],
  ])('reports %s too', (file, text, expected) => {
    expect(found(file, text)).toEqual(expected);
  });

  it.each([
    ['src/main/plugins/jobPool.ts', "import { runJobCall } from './runner';\nimport * as runner from './runner';\n"],
    ['test/unit/jobPool.test.ts', "import { runJobCall } from '../../src/main/plugins/runner';\n"],
    ['test/unit/pluginRunner.test.ts', "import * as runner from '../../src/main/plugins/runner';\nrequire('../../src/main/plugins/runner');\n"],
  ])('allows %s to import runJobCall', (file, text) => {
    expect(checkJobCallImports(file, text, ROOT)).toEqual([]);
  });

  it.each([
    ["import { createPluginRunner, describeForReview } from './runner';\n"],
    ["import { runJobCall } from './jobPool';\n"],
    ["import * as other from './registry';\n"],
    ["export * from './runnerUtils';\n"],
    ["import { runJobCall } from 'runner';\n"],
    ["import { runJobCall } from '/elsewhere/src/main/plugins/runner';\n"],
    ["import def from './runner';\n"],
    ["import './runner';\n"],
    ["let t: typeof import('./runner').runJobCall;\n"],
    ["// import { runJobCall } from './runner'\nconst s = \"require('./runner')\";\n"],
    ["load('./runner');\n"],
  ])('allows %j in pluginIpc.ts', (text) => {
    expect(checkJobCallImports(IPC, text, ROOT)).toEqual([]);
  });
});

describe('checkPluginTimers', () => {
  const IPC = 'src/main/plugins/pluginIpc.ts';
  const found = (file: string, text: string): string[] =>
    checkPluginTimers(file, text).map((violation) => `${violation.line} ${violation.specifier}`);

  it('reports setTimeout in pluginIpc.ts', () => {
    expect(checkPluginTimers(IPC, '\nsetTimeout(() => refresh(), 1000);\n')).toEqual([
      {
        file: IPC,
        line: 2,
        specifier: 'setTimeout',
        reason:
          'uses setTimeout; under src/main/plugins/ only src/main/plugins/jobPoller.ts, src/main/plugins/runner.ts or src/main/plugins/shellEnv.ts may use timers (ADR-0057 clause 8, ADR-0047 clause 13)',
      },
    ]);
  });

  it.each([
    ['setInterval(tick, 1000);\n', ['1 setInterval']],
    ['globalThis.setInterval(tick, 1000);\n', ['1 globalThis.setInterval']],
    ["globalThis['setTimeout'](tick, 1);\n", ['1 globalThis.setTimeout']],
    ['global.setTimeout(tick, 1);\n', ['1 global.setTimeout']],
    ['(globalThis as any).setTimeout(tick, 1);\n', ['1 globalThis.setTimeout']],
    ['setTimeout?.(tick, 1);\n', ['1 setTimeout']],
    ['const later = setTimeout;\nlater(tick, 1);\n', ['1 setTimeout']],
    ['queue.forEach(() => void 0, setInterval);\n', ['1 setInterval']],
    ['const o = { setTimeout };\n', ['1 setTimeout']],
    ["import { setTimeout } from 'node:timers';\n", ['1 node:timers']],
    ["import { setInterval as every } from 'timers';\n", ['1 timers']],
    ["import { setTimeout as sleep } from 'node:timers/promises';\n", ['1 node:timers/promises']],
    ["import * as t from 'timers/promises';\n", ['1 timers/promises']],
    ["const t = require('timers');\n", ['1 timers']],
    ["const t = await import('node:timers');\n", ['1 node:timers']],
    ["export { setTimeout } from 'timers';\n", ['1 timers']],
  ])('reports %j', (text, expected) => {
    expect(found(IPC, text)).toEqual(expected);
  });

  it('does not report setTimeout in a comment, a string, a type or a member name', () => {
    const text = [
      '// setTimeout(() => refresh(), 1000);',
      "/* globalThis.setInterval(tick) */",
      "const s = 'setTimeout(tick, 1)';",
      'const t = `setInterval`;',
      'let handle: ReturnType<typeof setTimeout> | undefined;',
      'const o = { setTimeout: 1 };',
      'clock.setTimeout(tick, 1);',
      'class A { setInterval() {} }',
      "import { x } from './timers';",
    ].join('\n');
    expect(checkPluginTimers(IPC, text)).toEqual([]);
  });

  it.each([
    ['src/main/plugins/jobPoller.ts'],
    ['src/main/plugins/runner.ts'],
    ['src/main/plugins/shellEnv.ts'],
    ['src/main/plugins/pluginIpc.test.ts'],
    ['src/main/plugins/__tests__/statusCache.test.ts'],
    ['src/main/plugins/__tests__/helper.ts'],
    ['src/main/scan/orchestrator.ts'],
    ['test/unit/pluginIpc.test.ts'],
    ['src/main/plugins/notes.md'],
  ])('skips %s', (file) => {
    expect(checkPluginTimers(file, "import { setTimeout } from 'node:timers';\nsetTimeout(tick, 1);\nsetInterval(tick, 1);\n")).toEqual([]);
  });

  it.each([['src/main/plugins/jobs/poll.ts'], ['src/main/plugins/View.tsx'], ['src/main/plugins/x.mts']])(
    'checks %s, a non-test file under src/main/plugins/',
    (file) => {
      expect(found(file, 'setTimeout(tick, 1);\n')).toEqual(['1 setTimeout']);
    },
  );
});

describe('checkKillCalls', () => {
  const RUNNER_FILE = 'src/main/plugins/runner.ts';
  const SHELL_ENV = 'src/main/plugins/shellEnv.ts';
  const found = (file: string, text: string): string[] =>
    checkKillCalls(file, text).map((violation) => `${violation.line} ${violation.specifier}`);

  it('reports process.kill(pid) in runner.ts', () => {
    expect(found(RUNNER_FILE, "\nprocess.kill(pid, 'SIGKILL');\n")).toEqual(['2 process.kill']);
  });

  it('reports globalThis.process.kill(1)', () => {
    expect(found(SHELL_ENV, 'globalThis.process.kill(1);\n')).toEqual(['1 process.kill']);
  });

  it('reports const { kill } = process', () => {
    expect(found(SHELL_ENV, 'const { kill } = process;\nkill(1);\n')).toEqual(['1 process.kill']);
  });

  it('reports child.kill() in shellEnv.ts', () => {
    expect(found(SHELL_ENV, "const child = spawn('sh');\nchild.kill();\n")).toEqual(['2 .kill(']);
  });

  it('does not report process.kill in a comment or a string', () => {
    expect(found(SHELL_ENV, "// process.kill(-pid)\nconst s = 'process.kill(1)';\nconst t = `process['kill']`;\n")).toEqual([]);
  });

  it.each([
    ["process['kill'](1);\n"],
    ['global.process.kill(1);\n'],
    ["globalThis['process'].kill(1);\n"],
    ['(process as NodeJS.Process).kill(1);\n'],
    ['const k = process?.kill;\n'],
    ["const { kill: k } = globalThis.process;\n"],
    ["const { 'kill': k } = process;\n"],
    ["import { kill } from 'node:process';\n"],
    ["import { kill as k } from 'process';\n"],
    ["import proc from 'node:process';\nproc.kill(1);\n"],
    ["import * as proc from 'process';\nproc.kill(1);\n"],
    ["import proc = require('node:process');\nproc.kill(1);\n"],
    ['p.kill(1);\nconst p = process;\n'],
    ["require('process').kill(1);\n"],
    ["const { kill } = require('node:process');\n"],
    ["const p = require('process');\np.kill(1);\n"],
    ["(await import('node:process')).kill(1);\n"],
    ["const { kill } = await import('process');\n"],
    ["const p = await import('node:process');\np.kill(1);\n"],
    ["(await import('process')).default.kill(1);\n"],
    ['let p;\np = process;\np.kill(1);\n'],
    ['let p;\np = globalThis.process;\np.kill(1);\n'],
    ['let kill;\n({ kill } = process);\n'],
    ["let k;\n({ kill: k } = require('process'));\n"],
  ])('reports process.kill in %j, once, even in runner.ts', (text) => {
    expect(found(RUNNER_FILE, text)).toEqual([expect.stringMatching(/^\d+ process\.kill$/)]);
    expect(found(SHELL_ENV, text)).toEqual([expect.stringMatching(/^\d+ process\.kill$/)]);
  });

  it.each([
    ["child['kill']('SIGKILL');\n"],
    ['child?.kill();\n'],
    ['(child.kill)();\n'],
    ['child!.kill();\n'],
    ["child.kill.call(child, 'SIGKILL');\n"],
    ['child.kill.apply(child, []);\n'],
    ["child['kill'].bind(child);\n"],
    ["child.kill['call'](child);\n"],
  ])(
    'reports the .kill( call %j outside runner.ts only',
    (text) => {
      expect(found(SHELL_ENV, text)).toEqual(['1 .kill(']);
      expect(found(RUNNER_FILE, text)).toEqual([]);
    },
  );

  it.each([
    ['const kill = () => undefined;\nkill();\n'],
    ['const { kill } = child;\n'],
    ["import { kill } from './helpers';\n"],
    ['const o = { kill: 1 };\n'],
    ['const signal = controller.signal;\ncontroller.abort();\n'],
    // How src/main/git/runGit.ts stops its own git child.
    ["const kill = child?.kill;\nif (typeof kill === 'function') kill.call(child, 'SIGTERM');\n"],
    ["const p = require('child_process');\nconst k = p.kill;\n"],
    ["const { kill } = await import('./helpers');\n"],
    ["const m = await import('node:os');\nconst k = m.default.kill;\n"],
    ['let p;\np = other;\np.kill;\n'],
    ['let p;\np += process;\np.kill;\n'],
    ['({ kill } = child);\n'],
    ['process.exit.call(process, 1);\nprocess.on.bind(process);\n'],
  ])('allows %j outside runner.ts', (text) => {
    expect(found(SHELL_ENV, text)).toEqual([]);
  });

  it('names ADR-0057 clause 4 in each reason', () => {
    const reasons = checkKillCalls(SHELL_ENV, 'process.kill(1);\nchild.kill();\n').map((violation) => violation.reason);
    expect(reasons).toEqual([
      'no file under src/ may call process.kill (ADR-0057 clause 4)',
      `only ${RUNNER_FILE} may call .kill( on a child process (ADR-0057 clause 4)`,
    ]);
  });

});

describe('checkTransitivePluginImports', () => {
  const ROOT = '/repo';
  const RUNNER_FILE = 'src/main/plugins/runner.ts';
  const check = (files: Record<string, string>) => checkTransitivePluginImports(new Map(Object.entries(files)), ROOT);
  const lines = (files: Record<string, string>): string[] =>
    check(files).map((violation) => `${violation.file}:${violation.line} ${violation.specifier} ${violation.reason}`);

  it('reports a renderer file that reaches the runner through a shared file', () => {
    expect(
      lines({
        'src/renderer/a.ts': "import { x } from '../shared/b';\n",
        'src/shared/b.ts': "export { x } from '../main/plugins/runner';\n",
        [RUNNER_FILE]: 'export const x = 1;\n',
      }),
    ).toEqual([
      'src/renderer/a.ts:1 ../shared/b reaches src/main/plugins/ through src/renderer/a.ts -> src/shared/b.ts -> src/main/plugins/runner.ts (ADR-0047 clause 9)',
    ]);
  });

  it('reports a two-hop chain from src/preload/preload.ts, naming every file', () => {
    expect(
      lines({
        'src/preload/preload.ts': "\nconst m = require('../shared/bridge.js');\n",
        'src/shared/bridge.ts': "import('./ipc/index');\n",
        'src/shared/ipc/index.ts': "import { hashPluginFiles } from '/repo/src/main/plugins/pluginHash';\n",
        'src/main/plugins/pluginHash.ts': '',
      }),
    ).toEqual([
      'src/preload/preload.ts:2 ../shared/bridge.js reaches src/main/plugins/ through src/preload/preload.ts -> src/shared/bridge.ts -> src/shared/ipc/index.ts -> src/main/plugins/pluginHash.ts (ADR-0047 clause 9)',
    ]);
  });

  it('reports a chain made only of type imports', () => {
    expect(
      check({
        'src/renderer/View.tsx': "import type { T } from '../shared/types';\n",
        'src/shared/types.ts': "export type T = import('../main/plugins/runner').PluginRunner;\n",
        [RUNNER_FILE]: '',
      }),
    ).toEqual([expect.objectContaining({ file: 'src/renderer/View.tsx', line: 1, specifier: '../shared/types' })]);
  });

  it('resolves a folder import to its index file', () => {
    expect(
      check({
        'src/renderer/a.ts': "import '../shared';\n",
        'src/shared/index.ts': "import '../main/plugins/registry';\n",
        'src/main/plugins/registry.ts': '',
      }),
    ).toHaveLength(1);
  });

  it('reports a chain to a src/main/plugins/ path with no file behind it', () => {
    expect(
      check({
        'src/renderer/a.ts': "import '../shared/b';\n",
        'src/shared/b.ts': "import '../main/plugins/gone';\n",
      }),
    ).toEqual([expect.objectContaining({ reason: expect.stringContaining('src/shared/b.ts -> src/main/plugins/gone') })]);
  });

  it('leaves a direct import of src/main/plugins/ to the direct rule', () => {
    expect(check({ 'src/renderer/a.ts': "import '../main/plugins/runner';\n", [RUNNER_FILE]: '' })).toEqual([]);
  });

  it('passes a chain from src/renderer/ that ends at src/main/other.ts', () => {
    expect(
      check({
        'src/renderer/a.ts': "import { x } from '../shared/b';\n",
        'src/shared/b.ts': "export { x } from '../main/other';\n",
        'src/main/other.ts': "export const x = 1;\nimport 'electron';\n",
        [RUNNER_FILE]: '',
      }),
    ).toEqual([]);
  });

  it('passes, and ends, on an import cycle with no src/main/plugins/ file', () => {
    expect(
      check({
        'src/renderer/a.ts': "import './b';\n",
        'src/renderer/b.ts': "import '../shared/c';\n",
        'src/shared/c.ts': "import '../renderer/a';\nimport './c';\n",
      }),
    ).toEqual([]);
  });

  it('reports a chain that passes through a cycle', () => {
    expect(
      lines({
        'src/renderer/a.ts': "import '../shared/b';\n",
        'src/shared/b.ts': "import './c';\n",
        'src/shared/c.ts': "import './b';\nimport '../main/plugins/runner';\n",
        [RUNNER_FILE]: '',
      }),
    ).toEqual([expect.stringContaining('through src/renderer/a.ts -> src/shared/b.ts -> src/shared/c.ts -> src/main/plugins/runner.ts')]);
  });

  it('does not start a chain from a file outside src/renderer/ and src/preload/', () => {
    expect(
      check({
        'src/main/a.ts': "import '../shared/b';\n",
        'src/shared/b.ts': "import '../main/plugins/runner';\n",
        [RUNNER_FILE]: '',
      }),
    ).toEqual([]);
  });

  it('skips package imports and absolute paths outside the repo', () => {
    expect(
      check({
        'src/renderer/a.ts': "import 'src/shared/b';\nimport '/elsewhere/src/shared/b';\n",
        'src/shared/b.ts': "import '../main/plugins/runner';\n",
        [RUNNER_FILE]: '',
      }),
    ).toEqual([]);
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
      'protocol/plugin-check',
      'protocol/validate.d.mts',
      'protocol/validate.mjs',
    ]);
    expect(problems).toEqual([]);
  });

  it('lists protocol/plugin-check without a #! line, and node #! files anywhere under protocol/', () => {
    const dir = fixture({
      'protocol/plugin-check': "require('ajv');\n",
      'protocol/bin/tool': '#!/usr/bin/env node\n',
      'protocol/tool.sh': '#!/usr/bin/env node\n',
      'protocol/notes': 'no shebang\n',
      'protocol/data.json': '#!/usr/bin/env node\n',
    });
    const { files, problems } = listFiles(dir);
    expect(files.map((file) => relative(dir, file))).toEqual(['protocol/bin/tool', 'protocol/plugin-check', 'protocol/tool.sh']);
    expect(problems).toEqual([]);
  });

  it('reports a #! file outside protocol/examples/ that is not node, under clause 5', () => {
    const dir = fixture({ 'protocol/bin/tool': '#!/bin/sh\n', 'protocol/run.sh': '#!/bin/bash\n' });
    expect(listFiles(dir).problems.map(({ file, reason }) => [relative(dir, file), reason])).toEqual([
      ['protocol/bin/tool', "runs a program other than node, which the check can't read (ADR-0046 clause 5)"],
      ['protocol/run.sh', "runs a program other than node, which the check can't read (ADR-0046 clause 5)"],
    ]);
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

describe('listSourceFiles', () => {
  it('lists .json and TypeScript files under src/, skipping node_modules and symlinks', () => {
    const dir = fixture({
      'src/a.ts': '',
      'src/b/c.tsx': '',
      'src/b/d.mts': '',
      'src/b/e.cts': '',
      'src/f.json': '',
      'src/g.js': '',
      'src/h.css': '',
      'src/node_modules/x/i.ts': '',
      'src/b/node_modules/j.json': '',
      'outside/k.ts': '',
    });
    symlinkSync(path.join(dir, 'outside'), path.join(dir, 'src/linked'));
    symlinkSync(path.join(dir, 'outside/k.ts'), path.join(dir, 'src/k.ts'));
    expect(listSourceFiles(dir).map((file) => relative(dir, file))).toEqual([
      'src/a.ts',
      'src/b/c.tsx',
      'src/b/d.mts',
      'src/b/e.cts',
      'src/f.json',
    ]);
  });

  it('returns nothing when src/ does not exist', () => {
    expect(listSourceFiles(fixture({ 'README.md': '' }))).toEqual([]);
  });
});

describe('listCodeFiles', () => {
  it('lists every script, skipping node_modules and .git at any depth, dist, out and coverage at the root, and symlinks', () => {
    const dir = fixture({
      'src/main/a.ts': '',
      'src/renderer/b.tsx': '',
      'src/main/out/c.ts': '',
      'test/d.test.ts': '',
      'e2e/e.mjs': '',
      'README.md': '',
      'node_modules/x/f.js': '',
      'src/node_modules/g.ts': '',
      'sub/.git/h.js': '',
      'dist/i.js': '',
      'out/j.js': '',
      'coverage/k.js': '',
    });
    symlinkSync(path.join(dir, 'src/main/a.ts'), path.join(dir, 'src/linked.ts'));
    expect(listCodeFiles(dir).map((file) => relative(dir, file))).toEqual([
      'e2e/e.mjs',
      'src/main/a.ts',
      'src/main/out/c.ts',
      'src/renderer/b.tsx',
      'test/d.test.ts',
    ]);
  });
});

describe('check-plugin-boundaries script', () => {
  it('fails on each case of the runner import rule, naming file, line and module', () => {
    const dir = fixture({
      'src/main/plugins/runner.ts': 'export const x = 1;\n',
      'src/main/scan/orchestrator.ts': "import { x } from '../plugins/runner';\n",
      'src/main/scan/pool.ts': "\nimport { x } from '../plugins/runner';\n",
      'src/renderer/App.tsx': "import { hashPluginFiles } from '../main/plugins/pluginHash';\n",
      'src/preload/preload.ts': "\n\nimport type { ShellEnv } from '../main/plugins/shellEnv';\n",
    });
    const { status, output } = run(dir);
    expect(status).toBe(1);
    expect(output).toContain('src/main/scan/pool.ts:2 ../plugins/runner imports src/main/plugins/runner.ts');
    expect(output).toContain('src/renderer/App.tsx:1 ../main/plugins/pluginHash a renderer or preload file imports from src/main/plugins/');
    expect(output).toContain('src/preload/preload.ts:3 ../main/plugins/shellEnv a renderer or preload file imports from src/main/plugins/');
    expect(output).not.toContain('src/main/scan/orchestrator.ts:');
  });

  it('fails on a renderer file that reaches src/main/plugins/ through other files, naming the chain', () => {
    const dir = fixture({
      'src/main/plugins/runner.ts': 'export const x = 1;\n',
      'src/main/other.ts': 'export const y = 1;\n',
      'src/shared/b.ts': "export { x } from '../main/plugins/runner';\n",
      'src/renderer/a.ts': "\nimport { x } from '../shared/b';\n",
      'src/renderer/ok.ts': "import { y } from '../main/other';\n",
    });
    const { status, output } = run(dir);
    expect(status).toBe(1);
    expect(output).toContain(
      'src/renderer/a.ts:2 ../shared/b reaches src/main/plugins/ through src/renderer/a.ts -> src/shared/b.ts -> src/main/plugins/runner.ts (ADR-0047 clause 9)',
    );
    expect(output).not.toContain('src/renderer/ok.ts');
  });


  it('fails on process.kill and .kill( in every src/ file, test files included, naming file and line', () => {
    const dir = fixture({
      'src/main/plugins/runner.ts': "child.kill('SIGKILL');\n\nprocess.kill(-1);\n",
      'src/main/plugins/shellEnv.ts': '\nchild.kill();\n',
      'src/main/plugins/shellEnv.test.ts': 'process.kill(1);\nchild.kill();\n',
      'src/main/scan/__tests__/helper.ts': '\nprocess.kill(1);\n',
      'src/main/ok.test.ts': 'expect(child.kill).toHaveBeenCalled();\n',
      'scripts/tool.ts': 'process.kill(1);\nchild.kill();\n',
    });
    const { status, output } = run(dir);
    expect(status).toBe(1);
    expect(output).toContain('src/main/plugins/runner.ts:3 process.kill no file under src/ may call process.kill (ADR-0057 clause 4)');
    expect(output).toContain('src/main/plugins/shellEnv.ts:2 .kill( only src/main/plugins/runner.ts may call .kill(');
    expect(output).toContain('src/main/plugins/shellEnv.test.ts:1 process.kill');
    expect(output).toContain('src/main/plugins/shellEnv.test.ts:2 .kill(');
    expect(output).toContain('src/main/scan/__tests__/helper.ts:2 process.kill');
    expect(output).not.toContain('src/main/plugins/runner.ts:1');
    expect(output).not.toContain('src/main/ok.test.ts');
    expect(output).not.toContain('scripts/tool.ts');
  });

  it('fails on a job-call import outside the job pool and a timer under src/main/plugins/, naming file and line', () => {
    const dir = fixture({
      'src/main/plugins/runner.ts': 'export const runJobCall = 1;\nsetTimeout(() => undefined, 1);\n',
      'src/main/plugins/pluginIpc.ts': "import { runJobCall } from './runner';\n\nsetTimeout(() => undefined, 1);\n",
      'src/main/plugins/registry.ts': "import * as runner from './runner';\n",
      'src/main/plugins/jobPool.ts': "import { runJobCall } from './runner';\n",
      'src/main/plugins/jobPoller.ts': 'setInterval(() => undefined, 1000);\n',
      'src/main/plugins/shellEnv.ts': 'setTimeout(() => undefined, 1);\n',
      'src/main/plugins/pluginIpc.test.ts': 'setTimeout(() => undefined, 1);\n',
      'src/main/other.ts': 'setTimeout(() => undefined, 1);\n',
    });
    const { status, output } = run(dir);
    expect(status).toBe(1);
    expect(output).toContain('src/main/plugins/pluginIpc.ts:1 ./runner imports runJobCall from src/main/plugins/runner.ts');
    expect(output).toContain('src/main/plugins/registry.ts:1 ./runner loads all of src/main/plugins/runner.ts, runJobCall included');
    expect(output).toContain('src/main/plugins/pluginIpc.ts:3 setTimeout uses setTimeout; under src/main/plugins/ only');
    for (const file of ['jobPool.ts', 'jobPoller.ts', 'runner.ts', 'shellEnv.ts', 'pluginIpc.test.ts']) {
      expect(output).not.toContain(`src/main/plugins/${file}:`);
    }
    expect(output).not.toContain('src/main/other.ts');
  });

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
    expect(files).toContain(path.join(root, 'protocol/plugin-check'));
  });

  it('runs as lint:plugins from the test script, right after lint:net', () => {
    const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['lint:plugins']).toBe('tsx scripts/check-plugin-boundaries.mts');
    expect(scripts.test).toContain('pnpm run lint:net && pnpm run lint:plugins &&');
  });

  it('finds no schema copy in the real src/', () => {
    const files = listSourceFiles(root);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) expect(checkSourceFile(file, readFileSync(file, 'utf8'))).toEqual([]);
  });

  it.each([
    ['a require() of ajv', "#!/usr/bin/env node\n'use strict';\nconst Ajv = require('ajv');\n"],
    ['an import() of ajv', "#!/usr/bin/env node\n'use strict';\nconst Ajv = import('ajv');\n"],
  ])('fails on %s in protocol/plugin-check, naming file, line and module', (_form, text) => {
    const { status, output } = run(fixture({ 'protocol/plugin-check': text }));
    expect(status).toBe(1);
    expect(output).toContain('protocol/plugin-check:3 ajv not a Node built-in or a file under protocol/ (ADR-0046 clause 5)');
  });

  it('fails on a src/ object literal or .json file with $schema, naming file and line', () => {
    const dir = fixture({
      'src/main/schema.ts': "export const s = {\n  type: 'object',\n  $schema: 'https://json-schema.org/draft/2020-12/schema',\n};\n",
      'src/data/status.json': '{ "$schema": "x", "type": "object" }\n',
    });
    const { status, output } = run(dir);
    expect(status).toBe(1);
    expect(output).toContain('src/main/schema.ts:3 $schema copies a schema; load it from protocol/schemas/ instead (ADR-0046 clause 6)');
    expect(output).toContain('src/data/status.json:1 $schema copies a schema');
  });

  it('passes a src/ that only reads $schema or names it in a type', () => {
    const dir = fixture({ 'src/x.ts': 'type S = { $schema?: string };\nexport const v = (s: S) => s.$schema;\n' });
    const { status, output } = run(dir);
    expect(output).toContain('1 file(s) under src/ hold no schema copy');
    expect(status).toBe(0);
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
