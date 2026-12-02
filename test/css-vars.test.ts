import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findUndeclared, stringLiterals } from '../scripts/check-css-vars.mts';
import { SCRIPT_TEST_TIMEOUT_MS } from './scriptTimeout';

vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

const root = path.resolve(__dirname, '..');
const SCRIPT = path.join(root, 'scripts/check-css-vars.mts');
const TOKENS = ':root {\n  --space-2: 8px;\n  --color-text: #111;\n}\n';

const dirs: string[] = [];

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-css-vars-'));
  dirs.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

function check(dir: string): { status: number | null; output: string } {
  const run = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT, dir], { cwd: root, encoding: 'utf8' });
  return { status: run.status, output: run.stdout + run.stderr };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('check-css-vars script', () => {
  it('exits 0 when every name is declared', () => {
    const dir = fixture({
      'styles/tokens.css': TOKENS,
      'styles/base.css': 'body { color: var(--color-text); }\n',
      'App.tsx': 'const s = { gap: `calc(var(--space-2) * 2)`, color: "var(--color-text)" };\n',
    });
    const { status, output } = check(dir);
    expect(output).toContain('lint:vars');
    expect(status).toBe(0);
  });

  it('reports an undeclared name in a .css file with its file and line', () => {
    const dir = fixture({
      'styles/tokens.css': TOKENS,
      'styles/base.css': 'body {\n  transition-duration: var(--motion-duration-normal);\n}\n',
    });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/styles\/base\.css:2 {2}--motion-duration-normal/);
  });

  it('reports an undeclared name inside a .tsx template literal', () => {
    const dir = fixture({
      'styles/tokens.css': TOKENS,
      'View.tsx': 'export const s = {\n  gap: `var(--space-nope)`,\n};\n',
    });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/View\.tsx:2 {2}--space-nope/);
  });

  it('reports an undeclared name that has a fallback', () => {
    const dir = fixture({
      'styles/tokens.css': TOKENS,
      'styles/base.css': 'a { margin: var(--missing, 4px); }\n',
    });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/base\.css:1 {2}--missing/);
  });

  it('does not count a name set only by setProperty as declared', () => {
    const dir = fixture({
      'styles/tokens.css': TOKENS,
      'styles/base.css': 'a { width: var(--x); }\n',
      'resize.ts': "el.style.setProperty('--x', `${w}px`);\n",
    });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/resize\.ts:1 {2}--x/);
    expect(output).toMatch(/base\.css:1 {2}--x/);
  });

  it('checks src/renderer when given no folder, and passes on this repo', () => {
    const run = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT], { cwd: root, encoding: 'utf8' });
    expect(run.stdout + run.stderr).toContain('under src/renderer');
    expect(run.status).toBe(0);
  });

  it('fails when the folder does not exist', () => {
    expect(check(path.join(os.tmpdir(), 'repo-dashboard-css-vars-missing')).status).not.toBe(0);
  });
});

describe('findUndeclared', () => {
  it('counts declarations from every .css file, not only tokens.css', () => {
    const reports = findUndeclared([
      { file: 'a.css', text: '.a { --local: 1px; }' },
      { file: 'b.css', text: '.b { width: var(--local); }' },
    ]);
    expect(reports).toEqual([]);
  });

  it('ignores declarations and references inside CSS comments', () => {
    const reports = findUndeclared([
      { file: 'a.css', text: '/* --ghost: 1px; */\n/* var(--old) */\n.a { width: var(--ghost); }' },
    ]);
    expect(reports).toEqual([{ file: 'a.css', line: 3, name: '--ghost' }]);
  });

  it('does not take declarations from .tsx or .ts files', () => {
    const reports = findUndeclared([
      { file: 'a.tsx', text: "const s = { '--x: 1px': 'var(--x)' };" },
      { file: 'b.ts', text: "const t = '--y: 1px';" },
      { file: 'c.css', text: 'a { width: var(--y); }' },
    ]);
    expect(reports.map((r) => r.name)).toEqual(['--x', '--y']);
  });

  it('reports setProperty with double quotes and backticks, in .tsx too', () => {
    const reports = findUndeclared([
      { file: 'a.tsx', text: 'el.style.setProperty("--a", v);\nel.style.setProperty(`--b`, v);' },
    ]);
    expect(reports).toEqual([
      { file: 'a.tsx', line: 1, name: '--a' },
      { file: 'a.tsx', line: 2, name: '--b' },
    ]);
  });

  it.each([
    ['a line comment', "// el.style.setProperty('--old', v);\n"],
    ['a line comment after code', "f(); // el.style.setProperty('--old', v);\n"],
    ['a block comment', "/* el.style.setProperty('--old', v); */\n"],
    ['a multi-line block comment', "/*\n * el.style.setProperty(\"--old\", v);\n */\n"],
    ['a JSDoc example', "/** @example el.style.setProperty(`--old`, v) */\n"],
  ])('ignores setProperty inside %s, in .ts and .tsx', (_case, comment) => {
    const text = `${comment}el.style.setProperty('--live', v);\n`;
    const line = text.split('\n').length - 1;
    for (const file of ['a.ts', 'a.tsx']) {
      expect(findUndeclared([{ file, text }])).toEqual([{ file, line, name: '--live' }]);
    }
  });

  it.each([
    ["a string holding '//'", "const u = 'http://x'; "],
    ['a double-quoted string holding //', 'const u = "http://x"; '],
    ['a template holding //', 'const u = `http://x`; '],
    ["a string holding '/*'", "const c = '/*'; "],
    ['a double-quoted string holding /*', 'const c = "/*"; '],
    ['a template holding /*', 'const c = `/*`; '],
  ])('reports setProperty after %s on the same line, in .ts and .tsx', (_case, before) => {
    const text = `${before}el.style.setProperty('--live', v);\n`;
    for (const file of ['a.ts', 'a.tsx']) {
      expect(findUndeclared([{ file, text }])).toEqual([{ file, line: 1, name: '--live' }]);
    }
  });

  it.each([
    ['between strings holding /* and */', '.a { content: "/*"; width: var(--missing); quotes: "*/"; }', 1],
    ["between strings holding '/*' and '*/'", ".a { content: '/*'; width: var(--missing); quotes: '*/'; }", 1],
    ['after a comment holding an apostrophe', "/* don't */ .a { width: var(--missing); }", 1],
    ['after a comment holding a double quote', '.a { /* "x */ width: var(--missing); }', 1],
    ['inside a double-quoted string', '.a { content: "var(--missing)"; }', 0],
    ['inside a single-quoted string', ".a { content: 'var(--missing)'; }", 0],
  ])('counts a .css var() %s as a reference: %s', (_case, css, count) => {
    const reports = findUndeclared([{ file: 'a.css', text: css }]);
    expect(reports).toEqual(count ? [{ file: 'a.css', line: 1, name: '--missing' }] : []);
  });

  it.each([
    ['a plain declaration', '.a { --x: 1px; }', true],
    ['a declaration after another', '.a { color: red; --x: 1px; }', true],
    ['a declaration on its own line', '.a {\n  --x : 1px;\n}', true],
    ['a declaration after a nested rule', '.a { .b { color: red; } --x: 1px; }', true],
    ['a declaration after a string holding /*', '.a { content: "/*"; --x: 1px; }', true],
    ["a declaration after a string holding '/*'", ".a { content: '/*'; --x: 1px; }", true],
    ['a declaration after a comment holding an apostrophe', "/* don't */ .a { --x: 1px; }", true],
    ['a declaration after a comment holding a double quote', '.a { /* "x */ --x: 1px; }', true],
    ['a declaration after a comment holding a quote, on a later line', "/* it's */\n.a {\n  --x: 1px;\n}", true],
    ['a name in a double-quoted string', '.a { content: "--x: 1px"; }', false],
    ['a name in a single-quoted string', ".a { content: '; --x: 1px'; }", false],
    ['a name in an attribute selector', '.a[data-k="--x:"] { color: red; }', false],
    ['a name in a selector', '.a:not(--x:y) { color: red; }', false],
    ['an @property rule', "@property --x { syntax: '<length>'; inherits: false; initial-value: 0px; }", false],
  ])('treats %s as declaring --x: %s', (_case, css, declares) => {
    const reports = findUndeclared([
      { file: 'a.css', text: css },
      { file: 'b.css', text: '.b { width: var(--x); }' },
    ]);
    expect(reports).toEqual(declares ? [] : [{ file: 'b.css', line: 1, name: '--x' }]);
  });

  it('accepts setProperty for a declared name', () => {
    const reports = findUndeclared([
      { file: 'tokens.css', text: ':root { --x: 0px; }' },
      { file: 'a.ts', text: "el.style.setProperty('--x', v);" },
    ]);
    expect(reports).toEqual([]);
  });

  it('ignores var() in .tsx code and comments outside literals', () => {
    const reports = findUndeclared([
      { file: 'a.tsx', text: '// var(--gone)\n/* var(--gone) */\nconst x = 1;' },
    ]);
    expect(reports).toEqual([]);
  });

  it('skips files that are neither .css, .ts nor .tsx', () => {
    expect(findUndeclared([{ file: 'a.html', text: '<div style="width: var(--nope)"></div>' }])).toEqual([]);
  });
});

describe('stringLiterals', () => {
  const texts = (source: string): string[] => stringLiterals(source).map((literal) => literal.text);

  it('returns single, double and template literal contents', () => {
    expect(texts(`a('one'); b("two"); c(\`three\`);`)).toEqual(['one', 'two', 'three']);
  });

  it('keeps escaped quotes inside a literal', () => {
    expect(texts(String.raw`x = 'it\'s'; y = "say \"hi\"";`)).toEqual([String.raw`it\'s`, String.raw`say \"hi\"`]);
  });

  it('splits a template at ${} and scans the expression as code', () => {
    expect(texts('`a ${ f({ k: "b" }) } c ${d} e`')).toEqual(['a ', 'b', ' c ', ' e']);
  });

  it('handles a template nested inside a template expression', () => {
    expect(texts('`outer ${`inner ${x}`} end`')).toEqual(['outer ', 'inner ', '', ' end']);
  });

  it('skips line and block comments', () => {
    expect(texts("// 'no'\n/* \"no\" */ 'yes'")).toEqual(['yes']);
  });

  it('stops an unclosed quote at the end of the line', () => {
    expect(texts("<p>don't</p>\n'next'")).toEqual(['t</p>', 'next']);
  });

  it('gives each literal the offset its contents start at', () => {
    const source = "x = 'abc';";
    const [literal] = stringLiterals(source);
    expect(source.slice(literal!.start, literal!.start + literal!.text.length)).toBe('abc');
  });
});

describe('package.json wiring', () => {
  const scripts = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> })
    .scripts;

  it('runs the script as lint:vars', () => {
    expect(scripts['lint:vars']).toBe('tsx scripts/check-css-vars.mts');
  });

  it('runs lint:vars from test, after lint:git', () => {
    const steps = scripts.test!.split(' && ');
    expect(steps).toContain('pnpm run lint:git');
    expect(steps).toContain('pnpm run lint:vars');
    expect(steps.indexOf('pnpm run lint:vars')).toBeGreaterThan(steps.indexOf('pnpm run lint:git'));
  });
});
