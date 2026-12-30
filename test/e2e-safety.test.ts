import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILD_FIXTURES, checkDir, checkSource, listFiles } from '../scripts/check-e2e-safety.mts';
import { SCRIPT_TEST_TIMEOUT_MS } from './scriptTimeout';

vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

// The package's exports can't be redefined, so vi.spyOn fails on them. Wrap
// createSourceFile instead, so a test can see the check parse each file.
vi.mock('typescript', async (importOriginal) => {
  const real = (await importOriginal<{ default: typeof ts }>()).default;
  return { default: { ...real, createSourceFile: vi.fn(real.createSourceFile) } };
});

const root = path.resolve(__dirname, '..');
const SCRIPT = path.join(root, 'scripts/check-e2e-safety.mts');
const SPEC = 'some.spec.ts';

const dirs: string[] = [];

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-e2e-safety-'));
  dirs.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

function run(dir?: string): { status: number | null; output: string } {
  const args = ['--import', 'tsx', SCRIPT, ...(dir ? [dir] : [])];
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  return { status: result.status, output: result.stdout + result.stderr };
}

const found = (text: string, file = SPEC): { line: number; rule: string }[] =>
  checkSource(file, text).map(({ line, rule }) => ({ line, rule }));

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('checkSource', () => {
  it('parses the file with ts.createSourceFile', () => {
    checkSource(SPEC, 'export {};\n');
    expect(vi.mocked(ts.createSourceFile)).toHaveBeenCalledWith(SPEC, 'export {};\n', ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  });

  it.each([
    ['dotted', 'await page.waitForTimeout(1);'],
    ['bracket', "await page['waitForTimeout'](1);"],
    ['optional', 'await page?.waitForTimeout(1);'],
    ['parenthesized', 'void (page.waitForTimeout)(1);'],
    ['.call', 'await page.waitForTimeout.call(page, 1);'],
    ['bracket .apply', "await page['waitForTimeout'].apply(page, [1]);"],
    ['as cast', 'void (page.waitForTimeout as any)(1);'],
    ['satisfies', 'void (page.waitForTimeout satisfies Function)(1);'],
    ['angle cast', 'void (<any>page.waitForTimeout)(1);'],
    ['non-null', 'await page.waitForTimeout!(1);'],
  ])('reports a %s waitForTimeout call', (_form, call) => {
    expect(found(`const a = 1;\n${call}\n`)).toEqual([{ line: 2, rule: 'no-wall-time-wait' }]);
  });

  it('reports nothing for waitForTimeout in a comment or a string', () => {
    const text = [
      '// page.waitForTimeout(1)',
      '/* page.waitForTimeout(1) */',
      "const name = 'waitForTimeout';",
      'const call = `page.waitForTimeout(1)`;',
      "const quoted = \"page['waitForTimeout'](1)\";",
    ].join('\n');
    expect(found(text)).toEqual([]);
  });

  it('reports nothing for a waitForTimeout that is read but not called', () => {
    expect(found('const wait = page.waitForTimeout;\n')).toEqual([]);
  });

  const spawnForms = (module: string): [string, string][] => [
    ['import', `import cp from '${module}';`],
    ['named import', `import { spawn } from '${module}';`],
    ['side-effect import', `import '${module}';`],
    ['re-export', `export * from '${module}';`],
    ['import equals', `import cp = require('${module}');`],
    ['require', `const cp = require('${module}');`],
    ['dynamic import', `const cp = await import('${module}');`],
    ['module.require', `const cp = module.require('${module}');`],
    ['createRequire', `const cp = createRequire(import.meta.url)('${module}');`],
    ['module.createRequire', `const cp = nodeModule.createRequire(import.meta.url)('${module}');`],
    ['cast require', `const cp = (require as any)('${module}');`],
    ['satisfies require', `const cp = (require satisfies NodeJS.Require)('${module}');`],
    ['angle cast require', `const cp = (<any>require)('${module}');`],
    ['non-null require', `const cp = require!('${module}');`],
    ['type-only member import', `import { type ChildProcess } from '${module}';`],
  ];
  const spawnCases = ['child_process', 'worker_threads', 'cluster'].flatMap((name) =>
    [name, `node:${name}`].flatMap((module) => spawnForms(module).map(([form, line]) => [module, form, line] as const)),
  );

  it.each(spawnCases)('reports %s loaded by %s', (_module, _form, line) => {
    expect(found(`const a = 1;\n${line}\n`)).toEqual([{ line: 2, rule: 'no-process-spawn' }]);
  });

  it('reports nothing for other modules or a spawn module name in a string', () => {
    const text = ["import fs from 'node:fs';", "const name = 'node:child_process';", "// require('cluster')"].join('\n');
    expect(found(text)).toEqual([]);
  });

  it.each([
    "import type { ChildProcess } from 'node:child_process';",
    "import type cluster from 'cluster';",
    "export type { Worker } from 'node:worker_threads';",
    "import type cp = require('child_process');",
    "const cp = other.require('cluster');",
    "const cp = makeRequire(import.meta.url)('cluster');",
  ])('reports nothing for the non-loading form %s', (line) => {
    expect(found(`const a = 1;\n${line}\n`)).toEqual([]);
  });

  it('still reports a type-only import of a flow tool', () => {
    expect(found("import type { Run } from 'flow-engine';\n")).toEqual([{ line: 1, rule: 'no-external-flow-tools' }]);
  });

  it('lets the fixture build import node:child_process and nothing else from the spawn modules', () => {
    expect(BUILD_FIXTURES).toBe('fixtures/buildFixtures.ts');
    const text = [
      "import { execFileSync } from 'node:child_process';",
      "import { Worker } from 'worker_threads';",
      "const cp = require('child_process');",
      "import cluster from 'node:cluster';",
      'await page.waitForTimeout(1);',
      'process.kill(1);',
      "import x from 'flow-engine';",
      'while (Date.now() < 1) {}',
    ].join('\n');
    expect(found(text, BUILD_FIXTURES)).toEqual([
      { line: 2, rule: 'no-process-spawn' },
      { line: 3, rule: 'no-process-spawn' },
      { line: 4, rule: 'no-process-spawn' },
      { line: 5, rule: 'no-wall-time-wait' },
      { line: 6, rule: 'no-process-kill' },
      { line: 7, rule: 'no-external-flow-tools' },
      { line: 8, rule: 'no-busy-wait' },
    ]);
  });

  it('refuses node:child_process in any other file, including one named buildFixtures.ts elsewhere', () => {
    const text = "import { execFileSync } from 'node:child_process';\n";
    expect(found(text, 'buildFixtures.ts')).toEqual([{ line: 1, rule: 'no-process-spawn' }]);
    expect(found(text, 'fixtures/pluginJobsFixture.ts')).toEqual([{ line: 1, rule: 'no-process-spawn' }]);
  });

  it.each([
    ['dotted', 'process.kill(1);'],
    ['bracket', "process['kill'](1);"],
    ['globalThis', 'globalThis.process.kill(1);'],
    ['bracket global', "global['process'].kill(1);"],
    ['.call', 'process.kill.call(process, 1);'],
    ['bracket .apply', "process['kill'].apply(process, [1]);"],
    ['as cast', '(process as any).kill(1);'],
    ['non-null bracket', "process!['kill'](1);"],
    ['satisfies', '(process satisfies NodeJS.Process).kill(1);'],
    ['angle cast', '(<any>process).kill(1);'],
  ])('reports a %s process.kill call', (_form, call) => {
    expect(found(`const a = 1;\n${call}\n`)).toEqual([{ line: 2, rule: 'no-process-kill' }]);
  });

  it('reports nothing for kill on another object', () => {
    expect(found('child.kill();\nprocess.exit(0);\nother.process.kill(1);\nglobalThis.kill(1);\nchild.kill.call(child);\n')).toEqual([]);
  });

  it.each([
    "import { run } from 'flow-engine';",
    "import { run } from '@me/flow-engine/run';",
    "import x from '../../dev-env/start';",
    "const x = require('dev-env');",
    "const x = await import('../flow-engine/x');",
    "export { y } from 'dev-env';",
  ])('reports the flow tool import %s', (line) => {
    expect(found(`const a = 1;\n${line}\n`)).toEqual([{ line: 2, rule: 'no-external-flow-tools' }]);
  });

  it.each([
    ['while', 'Date.now', 'while (Date.now() < end) {}'],
    ['while', 'bracket performance.now', "while (performance['now']() < end) {}"],
    ['do', 'performance.now', 'do {} while (performance.now() < end);'],
    ['do', 'new Date', 'do {} while (new Date() < end);'],
    ['for', 'Date.now', 'for (; Date.now() < end; ) {}'],
    ['for', 'new Date', 'for (let i = 0; +new Date() < end; i++) {}'],
    ['while', 'bracket Date.now', "while (Date['now']() - start < 10) {}"],
    ['while', 'globalThis.Date.now', 'while (globalThis.Date.now() < end) {}'],
    ['while', 'global performance.now', "while (global['performance'].now() < end) {}"],
    ['while', 'new globalThis.Date', 'while (new globalThis.Date() < end) {}'],
    ['while', 'Date.now.call', 'while (Date.now.call(Date) < end) {}'],
    ['while', 'performance.now.apply', 'while (performance.now.apply(performance) < end) {}'],
    ['while', 'cast Date.now', 'while ((Date as any).now() < end) {}'],
    ['while', 'angle cast performance.now', 'while ((<any>performance).now() < end) {}'],
    ['while', 'satisfies Date.now', 'while ((Date satisfies DateConstructor).now() < end) {}'],
    ['while', 'non-null performance.now', 'while (performance!.now() < end) {}'],
    ['while', 'new satisfies Date', 'while (new (Date satisfies DateConstructor)() < end) {}'],
  ])('reports a %s loop whose condition reads %s', (_loop, _clock, loop) => {
    expect(found(`const end = 1;\n${loop}\n`)).toEqual([{ line: 2, rule: 'no-busy-wait' }]);
  });

  it('reports nothing for a clock read outside a loop condition or another call in one', () => {
    const text = [
      'const start = Date.now();',
      'for (;;) { if (Date.now() > start) break; }',
      'while (clock.now() < start) {}',
      "while (Date.parse('2026-01-01') < start) {}",
      'while (new Map().size < start) {}',
      'for (const x of [new Date()]) {}',
      'while (ready) { const t = performance.now(); }',
      'while (other.Date.now() < start) {}',
      'while (globalThis.clock.now() < start) {}',
    ].join('\n');
    expect(found(text)).toEqual([]);
  });
});

describe('listFiles', () => {
  it('lists .ts files at any depth and skips node_modules and .git at any depth', () => {
    const dir = fixture({
      'a.spec.ts': '',
      'nested/b.ts': '',
      'nested/node_modules/c.ts': '',
      'nested/.git/d.ts': '',
      'node_modules/e.ts': '',
      'notes.md': '',
      'f.js': '',
    });
    expect(listFiles(dir).map((file) => path.relative(dir, file).split(path.sep).join('/'))).toEqual(['a.spec.ts', 'nested/b.ts']);
  });

  it('follows no symlink to a file or a folder', (ctx) => {
    const dir = fixture({ 'a.spec.ts': '' });
    const outside = fixture({ 'target.ts': '', 'folder/inner.ts': '' });
    try {
      symlinkSync(path.join(outside, 'target.ts'), path.join(dir, 'link.ts'));
      symlinkSync(path.join(outside, 'folder'), path.join(dir, 'linked'), 'dir');
    } catch {
      ctx.skip();
    }
    expect(listFiles(dir).map((file) => path.relative(dir, file).split(path.sep).join('/'))).toEqual(['a.spec.ts']);
  });
});

describe('check-e2e-safety script', () => {
  it('finds no violation in the repo e2e folder', () => {
    expect(checkDir(path.join(root, 'e2e'))).toEqual([]);
  });

  it('exits 0 on the repo e2e folder by default', () => {
    const result = run();
    expect(result.output).toContain('lint:e2e:');
    expect(result.status).toBe(0);
  });

  it('exits 1 and prints the file, line and rule of each violation', () => {
    const dir = fixture({
      'clean.spec.ts': "import { test } from '@playwright/test';\n",
      'nested/wait.spec.ts': 'const a = 1;\nawait page.waitForTimeout(5);\n',
      'spawn.ts': "import { fork } from 'node:cluster';\n",
    });
    const result = run(dir);
    expect(result.status).toBe(1);
    const shown = path.relative(root, dir).split(path.sep).join('/');
    expect(result.output).toContain(`${shown}/nested/wait.spec.ts:2 no-wall-time-wait`);
    expect(result.output).toContain(`${shown}/spawn.ts:1 no-process-spawn`);
    expect(result.output).not.toContain('clean.spec.ts');
  });
});
