import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkSource, isExempt } from '../scripts/check-network-boundaries.mts';
import { SCRIPT_TEST_TIMEOUT_MS } from './scriptTimeout';

vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

const root = path.resolve(__dirname, '..');
const SCRIPT = path.join(root, 'scripts/check-network-boundaries.mts');

const lines = (text: string, file = 'src/main/x.ts'): number[] => checkSource(file, text).map((f) => f.line);

describe('checkSource: reported forms', () => {
  it.each([
    ['a bare fetch call', "fetch('x')"],
    ['globalThis.fetch', 'globalThis.fetch(u)'],
    ['window.fetch', 'window.fetch(u)'],
    ["window['fetch']", "window['fetch'](u)"],
    ['an optional fetch call', 'fetch?.(u)'],
    ['net.request on a named import', "import { net } from 'electron'; net.request(o)"],
    ['net.fetch under an alias', "import { net as n } from 'electron'; n.fetch(u)"],
    ['net.fetch passed on without a call', "import { net } from 'electron'; const f = net.fetch;"],
    ['net.request on a namespace import', "import * as electron from 'electron'; electron.net.request(o)"],
    ['net.fetch on a default import', "import electron from 'electron'; electron.net.fetch(u)"],
    ['a default import of node:https', "import https from 'node:https'"],
    ['a named import from http', "import { request } from 'http'"],
    ['a side-effect import of https', "import 'https'"],
    ['an import of node:http', "import * as h from 'node:http'"],
    ['an import of undici', "import { request } from 'undici'"],
    ['an import of node-fetch', "import f from 'node-fetch'"],
    ['an import of axios', "import axios from 'axios'"],
    ['a re-export from https', "export { request } from 'https'"],
    ['import = require', "import http = require('http')"],
    ['a require call', "const h = require('node:https')"],
    ['a dynamic import', "const h = await import('axios')"],
  ])('reports %s', (_name, text) => {
    expect(lines(text)).toEqual([1]);
  });

  it('reports a use of net that comes before its import', () => {
    expect(lines("net.request(o);\nimport { net } from 'electron';")).toEqual([1]);
  });

  it('reports each finding at its own line, in a .tsx and an .mts file', () => {
    const text = "const a = 1;\nfetch('x');\n\nimport 'axios';\n";
    expect(lines(text, 'src/renderer/App.tsx')).toEqual([2, 4]);
    expect(lines(text, 'src/main/tool.mts')).toEqual([2, 4]);
  });

  it('names the file, the form and the ADR in each message', () => {
    expect(checkSource('src/main/x.ts', "fetch('x')")).toEqual([
      {
        file: 'src/main/x.ts',
        line: 1,
        message: 'calls fetch; only src/main/hosts/hostCounts.ts makes network requests (ADR-0043)',
      },
    ]);
  });
});

describe('checkSource: forms it leaves alone', () => {
  it.each([
    ['fetch in a line comment', '// fetch(x)'],
    ['fetch in a block comment', '/* window.fetch(u); net.request(o) */'],
    ['a string naming net.request', "const s = 'net.request';"],
    ['a template naming fetch', 'const s = `fetch(${u})`;'],
    ['a method called fetch on another object', 'store.fetch(u); api.request(o)'],
    ['net imported from a module other than electron', "import { net } from './net'; net.request(o)"],
    ['an electron import without net', "import { shell } from 'electron'; shell.request(o)"],
    ['a property of net other than request or fetch', "import { net } from 'electron'; net.isOnline()"],
    ['a .net property of something other than electron', 'other.net.request(o)'],
    ['a module whose name only starts like http', "import x from 'http-errors'; import y from './https'"],
    ['a require of a computed name', 'require(name)'],
    ['a fetch property that is not called', 'const f = window.fetch;'],
  ])('ignores %s', (_name, text) => {
    expect(lines(text)).toEqual([]);
  });
});

describe('checkSource: exempt files', () => {
  it.each([
    'src/main/hosts/hostCounts.ts',
    './src/main/hosts/hostCounts.ts',
    'src\\main\\hosts\\hostCounts.ts',
    'src/main/x.test.ts',
    'src/renderer/App.test.tsx',
    'src/main/__tests__/x.ts',
  ])('reports nothing in %s', (file) => {
    expect(checkSource(file, 'fetch(u)')).toEqual([]);
  });

  it.each([
    'src/main/hosts/hostCounts.tsx',
    'src/main/hosts/other/hostCounts.ts',
    'lib/src/main/hosts/hostCounts.ts',
    'src/main/x.testing.ts',
    'src/main/__tests__helpers/x.ts',
  ])('still checks %s', (file) => {
    expect(isExempt(file)).toBe(false);
    expect(checkSource(file, 'fetch(u)')).toHaveLength(1);
  });
});

const dirs: string[] = [];

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-network-boundaries-'));
  dirs.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

function check(args: string[], script = SCRIPT): { status: number | null; output: string; stderr: string } {
  const run = spawnSync(process.execPath, ['--import', 'tsx', script, ...args], { cwd: root, encoding: 'utf8' });
  return { status: run.status, output: run.stdout + run.stderr, stderr: run.stderr };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('check-network-boundaries script', () => {
  it('prints path:line: message for each finding under src/ and exits non-zero', () => {
    const dir = fixture({
      'src/main/a.ts': "const x = 1;\nfetch('x');\n",
      'src/renderer/b.tsx': "import axios from 'axios';\n",
      'src/main/c.mts': "import { net } from 'electron';\n\nnet.request(o);\n",
    });
    const { status, stderr } = check(['--root', dir]);
    expect(status).toBe(1);
    expect(stderr.split('\n').filter((line) => line.startsWith('src/'))).toEqual([
      'src/main/a.ts:2: calls fetch; only src/main/hosts/hostCounts.ts makes network requests (ADR-0043)',
      'src/main/c.mts:3: uses Electron net.request; only src/main/hosts/hostCounts.ts makes network requests (ADR-0043)',
      "src/renderer/b.tsx:1: imports 'axios'; only src/main/hosts/hostCounts.ts makes network requests (ADR-0043)",
    ]);
  });

  it('skips hostCounts.ts, tests, __tests__ folders, other extensions and files outside src/', () => {
    const dir = fixture({
      'src/main/hosts/hostCounts.ts': 'fetch(u);\n',
      'src/main/x.test.ts': 'fetch(u);\n',
      'src/renderer/X.test.tsx': 'fetch(u);\n',
      'src/main/__tests__/helper.ts': 'fetch(u);\n',
      'src/main/notes.md': 'fetch(u);\n',
      'src/main/old.js': 'fetch(u);\n',
      'scripts/tool.mts': 'fetch(u);\n',
      'src/main/clean.ts': '// fetch(u)\nexport const s = "net.request";\n',
    });
    const { status, output } = check(['--root', dir]);
    expect(output).toContain('lint:net');
    expect(status).toBe(0);
  });

  it('reads a symlinked file, skips a broken symlink and does not walk a symlinked folder', () => {
    const outside = fixture({ 'net.ts': 'fetch(u);\n', 'folder/inner.ts': 'fetch(u);\n' });
    const dir = fixture({ 'src/main/keep.ts': 'export {};\n' });
    symlinkSync(path.join(outside, 'net.ts'), path.join(dir, 'src/main/linked.ts'));
    symlinkSync(path.join(outside, 'missing.ts'), path.join(dir, 'src/main/broken.ts'));
    symlinkSync(path.join(outside, 'folder'), path.join(dir, 'src/main/folder'));
    const { status, output } = check(['--root', dir]);
    expect(output).toContain('src/main/linked.ts:1: calls fetch');
    expect(output).not.toContain('broken.ts');
    expect(output).not.toContain('inner.ts');
    expect(status).toBe(1);
  });

  it('runs when started through a symlink to the script', () => {
    const dir = fixture({ 'src/a.ts': 'fetch(u);\n' });
    const link = path.join(dir, 'link.mts');
    symlinkSync(SCRIPT, link);
    const { status, output } = check(['--root', dir], link);
    expect(output).toContain('src/a.ts:1: calls fetch');
    expect(status).toBe(1);
  });

  it("passes on this repo's own src/", () => {
    const { status, output } = check([]);
    expect(output).not.toContain('violations');
    expect(output).toContain('lint:net: no network calls');
    expect(status).toBe(0);
  });

  it('fails when the root has no src folder', () => {
    expect(check(['--root', fixture({})]).status).not.toBe(0);
  });
});

describe('package.json wiring', () => {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  it('runs the script as lint:net', () => {
    expect(pkg.scripts['lint:net']).toBe('tsx scripts/check-network-boundaries.mts');
  });

  it('runs lint:net from test, right after lint:git', () => {
    expect(pkg.scripts.test).toContain('pnpm run lint:git && pnpm run lint:net &&');
  });

  it('lists every package the script imports as a direct dependency', () => {
    const { importedFiles } = ts.preProcessFile(readFileSync(SCRIPT, 'utf8'));
    const packages = importedFiles.map((f) => f.fileName).filter((name) => !name.startsWith('node:'));
    expect(packages).toEqual(['typescript']);
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).toHaveProperty('typescript');
  });
});
