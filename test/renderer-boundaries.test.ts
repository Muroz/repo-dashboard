import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findViolations } from '../scripts/check-renderer-boundaries.mts';

const root = path.resolve(__dirname, '..');
const SCRIPT = path.join(root, 'scripts/check-renderer-boundaries.mts');

const dirs: string[] = [];

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'repo-dashboard-renderer-boundaries-'));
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

describe('check-renderer-boundaries script', () => {
  it('fails on matchMedia with prefers-color-scheme in a .ts file, naming file and line', () => {
    const dir = fixture({ 'lib/theme.ts': "const x = 1;\nconst dark = window.matchMedia('(prefers-color-scheme: dark)');\n" });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/lib\/theme\.ts:2: matchMedia/);
  });

  it('fails on nativeTheme in a .tsx file, naming file and line', () => {
    const dir = fixture({ 'App.tsx': 'export function App() {\n  return null;\n}\n// reads nativeTheme\n' });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/App\.tsx:4: nativeTheme/);
  });

  it('passes a .css file holding only a prefers-color-scheme media block', () => {
    const dir = fixture({ 'styles/tokens.css': '@media (prefers-color-scheme: dark) { :root { --x: 0; } }\n' });
    const { status, output } = check(dir);
    expect(output).toContain('lint:renderer');
    expect(status).toBe(0);
  });

  it('scans files of any extension, in nested folders', () => {
    const dir = fixture({ 'a/b/notes.md': 'Use nativeTheme here.\n' });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/a\/b\/notes\.md:1: nativeTheme/);
  });

  it('fails on @font-face in a styles/ stylesheet, naming file and line', () => {
    const dir = fixture({ 'styles/x.css': '.a {}\n@font-face { font-family: "X"; src: url("./x.woff2"); }\n' });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/styles\/x\.css:2: @font-face/);
  });

  it('fails on @font-face inside a string in a .tsx file', () => {
    const dir = fixture({ 'App.tsx': 'const css = `\n  @font-face { font-family: "X"; }\n`;\n' });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/App\.tsx:2: @font-face/);
  });

  it('passes @font-face in assets/fonts/fonts.css', () => {
    const dir = fixture({ 'assets/fonts/fonts.css': '@font-face { font-family: "X"; src: url("./x.woff2"); }\n' });
    const { status, output } = check(dir);
    expect(output).toContain('lint:renderer');
    expect(status).toBe(0);
  });

  it.each(['lib/assets/fonts/fonts.css', 'assets/fonts-old/fonts.css', 'assets/fonts.css'])(
    'fails on @font-face in %s, which is not the scanned folder’s assets/fonts/',
    (file) => {
      const dir = fixture({ [file]: '@font-face {}\n' });
      const { status, output } = check(dir);
      expect(status).not.toBe(0);
      expect(output).toContain(`${file}:1: @font-face`);
    },
  );

  it('checks src/renderer when given no folder, and passes on this repo', () => {
    const run = spawnSync(process.execPath, ['--import', 'tsx', SCRIPT], { cwd: root, encoding: 'utf8' });
    expect(run.stdout + run.stderr).toContain('under src/renderer');
    expect(run.status).toBe(0);
  });

  it('runs when started through a symlink to the script', () => {
    const dir = fixture({ 'src/App.tsx': '// nativeTheme\n' });
    const link = path.join(dir, 'link.mts');
    symlinkSync(SCRIPT, link);
    const run = spawnSync(process.execPath, ['--import', 'tsx', link, path.join(dir, 'src')], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(run.stdout + run.stderr).toMatch(/App\.tsx:1: nativeTheme/);
    expect(run.status).not.toBe(0);
  });

  it('reads a symlinked file and skips a broken symlink', () => {
    const outside = fixture({ 'theme.ts': '// nativeTheme\n' });
    const dir = fixture({});
    symlinkSync(path.join(outside, 'theme.ts'), path.join(dir, 'linked.ts'));
    symlinkSync(path.join(outside, 'missing.ts'), path.join(dir, 'broken.ts'));
    const { status, output } = check(dir);
    expect(output).toMatch(/linked\.ts:1: nativeTheme/);
    expect(output).not.toContain('broken.ts');
    expect(status).toBe(1);
  });

  it('fails when the folder does not exist', () => {
    expect(check(path.join(os.tmpdir(), 'repo-dashboard-renderer-boundaries-missing')).status).not.toBe(0);
  });
});

describe('findViolations', () => {
  const lines = (text: string, file = 'a.ts'): number[] => findViolations([{ file, text }]).map((v) => v.line);

  it('reports a matchMedia call whose argument spans lines at the line matchMedia starts', () => {
    expect(lines('x;\nwindow.matchMedia(\n  "(prefers-color-scheme: light)"\n);\n')).toEqual([2]);
  });

  it('allows a space before the parenthesis', () => {
    expect(lines("matchMedia ('(prefers-color-scheme: dark)')")).toEqual([1]);
  });

  it('ignores matchMedia calls about other features', () => {
    expect(lines("matchMedia('(prefers-reduced-motion: reduce)');\nmatchMedia('(min-width: 600px)');")).toEqual([]);
  });

  it.each([
    ['a compound query', "matchMedia('(min-width: 1px) and (prefers-color-scheme: dark)')", [1]],
    ['optional call', "window.matchMedia?.('(prefers-color-scheme: dark)')", [1]],
    ['optional call with spaces', "matchMedia ?. ('(prefers-color-scheme: dark)')", [1]],
    ['single-quoted bracket access', "window['matchMedia']('(prefers-color-scheme: dark)')", [1]],
    ['double-quoted bracket access, optional call', 'window["matchMedia"]?.("(prefers-color-scheme: dark)")', [1]],
    ['template bracket access', 'window[`matchMedia`](`(min-width: 1px) and (prefers-color-scheme: dark)`)', [1]],
    ['a nested call before the query', "matchMedia(join(')', '('), '(prefers-color-scheme: dark)')", [1]],
    ['an escaped quote before the query', "matchMedia('it\\'s )', '(prefers-color-scheme: dark)')", [1]],
    ['text after the closing parenthesis', "matchMedia('(min-width: 1px)'); const s = 'prefers-color-scheme';", []],
    ['text after a nested call', "matchMedia(q(1)); const s = 'prefers-color-scheme';", []],
    ['text after a parenthesis in a string', "matchMedia(')'); const s = 'prefers-color-scheme';", []],
    ['a query held in a variable', "const q = '(prefers-color-scheme: dark)';\nmatchMedia(q);", []],
  ])('matchMedia call form: %s', (_name, text, expected) => {
    expect(lines(text)).toEqual(expected);
  });

  it('reports an unclosed matchMedia call that names prefers-color-scheme', () => {
    expect(lines("matchMedia('(prefers-color-scheme: dark")).toEqual([1]);
  });

  it('reports nativeTheme in comments and strings, but not inside longer words', () => {
    expect(lines('// nativeTheme\nconst s = "nativeTheme";\nconst nativeThemeSource = 1;\nmyNativeTheme();')).toEqual([1, 2]);
  });

  it('never reports a CSS media query', () => {
    const css = ':root { --x: 0; }\n@media (prefers-color-scheme: dark) {\n  :root { --x: 1; }\n}\n';
    expect(lines(css, 'tokens.css')).toEqual([]);
  });

  it('reports @font-face in any case outside assets/fonts/', () => {
    expect(lines('@font-face {}\n@FONT-FACE {}\n', 'src/renderer/a.css')).toEqual([1, 2]);
  });

  it('judges the assets/fonts/ folder relative to the scanned folder', () => {
    const faces = (file: string, folder: string): number =>
      findViolations([{ file, text: '@font-face {}' }], folder).length;
    expect(faces('src/renderer/assets/fonts/fonts.css', 'src/renderer')).toBe(0);
    expect(faces('src/renderer/assets/fonts/fonts.css', 'src')).toBe(1);
    expect(faces('assets/fonts/fonts.css', '.')).toBe(0);
  });

  it('lists violations from every rule in line order', () => {
    const text = "// nativeTheme\n// @font-face\nmatchMedia('(prefers-color-scheme: dark)');\n// nativeTheme\n";
    expect(findViolations([{ file: 'a.ts', text }]).map((v) => [v.line, v.message.split(' ')[0]])).toEqual([
      [1, 'nativeTheme'],
      [2, '@font-face'],
      [3, 'matchMedia'],
      [4, 'nativeTheme'],
    ]);
  });
});

describe('package.json wiring', () => {
  const scripts = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> })
    .scripts;

  it('runs the script as lint:renderer', () => {
    expect(scripts['lint:renderer']).toBe('tsx scripts/check-renderer-boundaries.mts');
  });

  it('runs lint:renderer from test, right after lint:git', () => {
    expect(scripts.test).toContain('pnpm run lint:git && pnpm run lint:renderer');
  });
});
