import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_STYLESHEETS,
  findStrayStylesheets,
  findViolations,
  strayStylesheets,
} from '../scripts/check-renderer-boundaries.mts';
import { SCRIPT_TEST_TIMEOUT_MS } from './scriptTimeout';

vi.setConfig({ testTimeout: SCRIPT_TEST_TIMEOUT_MS });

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

  it('prints spacing, heading and button violations as warnings and still passes', () => {
    const dir = fixture({
      'views/View.tsx': [
        "const styles = stylex.create({ box: { gap: '12px' }, title: { fontSize: '40px' } });",
        'export const V = () => <h2 {...stylex.props(styles.title)}>T</h2>;',
        'export const B = () => <button {...stylex.props(styles.box)}>Save</button>;',
        '',
      ].join('\n'),
    });
    const { status, output } = check(dir);
    expect(output).toMatch(/^warning \S*views\/View\.tsx:1 spacing: /m);
    expect(output).toMatch(/^warning \S*views\/View\.tsx:1 heading: /m);
    expect(output).toMatch(/^warning \S*views\/View\.tsx:3 button: /m);
    expect(output).toContain('lint:renderer');
    expect(status).toBe(0);
  });

  it('fails on controlStyles in the card slot buttons file, naming file, line and rule', () => {
    const dir = fixture({
      'components/repoCard/CardSlotButtons.tsx': "const a = 1;\nimport { controlStyles } from '../controlStyles';\n",
    });
    const { status, output } = check(dir);
    expect(output).toMatch(/^error \S*components\/repoCard\/CardSlotButtons\.tsx:2 card-slot-control-styles: /m);
    expect(status).not.toBe(0);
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

// ADR-0034 clauses 2 and 4, and ADR-0035 clause 3. Paths are relative to the
// scanned folder, which stands in for src/renderer.
describe('check-renderer-boundaries script: icons and theme preview tokens', () => {
  it('fails on <img> and a url( string in an icon component, naming file and line', () => {
    const dir = fixture({
      'components/icons/Bad.tsx': [
        'export function Bad() {',
        '  return (',
        '    <span>',
        '      <img src="x.png" alt="" />',
        "      <svg style={{ background: 'url(x.png)' }} />",
        '    </span>',
        '  );',
        '}',
        '',
      ].join('\n'),
    });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/components\/icons\/Bad\.tsx:4: <img>/);
    expect(output).toMatch(/components\/icons\/Bad\.tsx:5: url\(/);
  });

  it.each([
    'components/icons/sprite.svg',
    'components/icons/icons.css',
    'components/icons/Icons.woff2',
    'components/icons/nested/logo.png',
    'components/icons/README.md',
  ])('fails on %s, which is not a .ts/.tsx component or LICENSE.txt', (file) => {
    const dir = fixture({ [file]: 'x\n' });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toContain(`${file}:1: only .ts/.tsx components`);
  });

  it('fails on fill={color} and stroke="red" in an icon component, naming file and line', () => {
    const dir = fixture({
      'components/icons/Dot.tsx': [
        'export function Dot({ color }: { color: string }) {',
        '  return (',
        '    <svg>',
        '      <circle fill={color}',
        '        stroke="red" />',
        '    </svg>',
        '  );',
        '}',
        '',
      ].join('\n'),
    });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/components\/icons\/Dot\.tsx:4: fill in an icon component/);
    expect(output).toMatch(/components\/icons\/Dot\.tsx:5: stroke in an icon component/);
  });

  it('fails on a --theme-preview- token in a .tsx file and a .css declaration outside the picker', () => {
    const dir = fixture({
      'views/Other.tsx': "export const x = 1;\nexport const swatch = 'var(--theme-preview-light-surface)';\n",
      'styles/card.css': '.card {\n  color: red;\n  background: var(--theme-preview-dark-surface);\n}\n',
    });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/views\/Other\.tsx:2: --theme-preview-\* token/);
    expect(output).toMatch(/styles\/card\.css:3: --theme-preview-\* token/);
  });

  it('passes inline currentColor icons, the licence, the picker files and comments that name banned text', () => {
    const dir = fixture({
      'components/icons/LICENSE.txt': 'ISC License\n',
      'components/icons/Gear.tsx': [
        '// Drawn inline, never as <img src="gear.svg" /> or url(gear.svg).',
        '// Never fill="red"; never var(--theme-preview-light-surface).',
        'export function Gear() {',
        '  return (',
        '    <svg viewBox="0 0 24 24" stroke="currentColor" fill="none">',
        '      {/* <img src="gear.png" /> */}',
        '      <path d="M12 2v4" />',
        '    </svg>',
        '  );',
        '}',
        '',
      ].join('\n'),
      'components/icons/index.ts': "export { Gear } from './Gear';\n",
      'views/Settings.tsx': "export const light = 'var(--theme-preview-light-surface)';\n",
      'views/Settings.test.tsx': "const token = '--theme-preview-light-surface';\n",
      'components/ThemePicker.tsx': 'export const dark = `var(--theme-preview-dark-surface)`;\n',
      'components/ThemePicker.test.ts': "const token = '--theme-preview-dark-surface';\n",
      'styles/tokens.css': ':root {\n  --theme-preview-light-surface: #fff;\n  --x: var(--theme-preview-light-surface);\n}\n',
      'styles/base.css': '/* not var(--theme-preview-light-surface) */\n.card { color: red; }\n',
      'App.tsx': '// var(--theme-preview-light-surface)\n/* <img> */\nexport const App = () => <img src="logo.png" alt="" />;\n',
    });
    const { status, output } = check(dir);
    expect(output).toContain('lint:renderer');
    expect(status).toBe(0);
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

describe('findViolations: icons', () => {
  const report = (text: string, file = 'components/icons/Icon.tsx'): string[] =>
    findViolations([{ file, text }]).map((v) => `${v.line}: ${v.message.split(' ')[0]}`);

  it.each([
    ['a string literal', "const s = 'url(x.svg)';", ['1: url(']],
    ['a template literal', 'const s = `url(x.svg)`;', ['1: url(']],
    ['template text around a substitution', 'const s = `a ${x} url(${y}) b`;', ['1: url(']],
    ['template text after the last substitution', 'const s = `${x}url(`;', ['1: url(']],
    ['JSX text', 'const e = <p>url(x)</p>;', ['1: url(']],
    ['a JSX attribute string', '<svg data-x="url(x)" />;', ['1: url(']],
    ['an opening img element', '<img src="x.png"></img>;', ['1: <img>']],
    ['an HTML string', "const s = '<img src=\"x.png\">';", ['1: <img']],
    ['an HTML template', 'const s = `<span><img src="${x}"></span>`;', ['1: <img']],
  ])('reports url( or <img in %s', (_name, text, expected) => {
    expect(report(text)).toEqual(expected);
  });

  it('reports @font-face in an icon string from both the font and icon rules', () => {
    expect(findViolations([{ file: 'components/icons/I.ts', text: 'const s = "@font-face";' }]).map((v) => v.message)).toEqual([
      '@font-face in an icon component; icons are inline <svg> (ADR-0034)',
      '@font-face belongs in assets/fonts/ (ADR-0024)',
    ]);
  });

  it.each([
    ['fill="red"', ['1: fill']],
    ['stroke={color}', ['1: stroke']],
    ["fill={'none'}", ['1: fill']],
    ['fill', ['1: fill']],
    ['fill="currentColor" stroke="none"', []],
    ['stroke="currentColor" fill="none" strokeWidth={2}', []],
  ])('checks the paint attributes in <path %s />', (attributes, expected) => {
    expect(report(`<path ${attributes} />;`)).toEqual(expected);
  });

  it('parses .ts icon files as TypeScript, so a type assertion is not read as JSX', () => {
    expect(report("const s = <string>'url(x)';", 'components/icons/style.ts')).toEqual(['1: url(']);
  });

  it('applies icon rules only inside the scanned folder’s components/icons/', () => {
    const text = '<img src="x" fill="red" />;';
    expect(report(text, 'components/Other.tsx')).toEqual([]);
    expect(report(text, 'lib/components/icons/I.tsx')).toEqual([]);
    expect(report(text, 'components/icons/nested/I.tsx')).toEqual(['1: <img>', '1: fill']);
  });

  it('accepts LICENSE.txt only at the top of components/icons/', () => {
    expect(report('MIT', 'components/icons/LICENSE.txt')).toEqual([]);
    expect(report('MIT', 'components/icons/nested/LICENSE.txt')).toEqual(['1: only']);
  });
});

describe('findViolations: theme preview tokens', () => {
  const lines = (text: string, file: string): number[] => findViolations([{ file, text }]).map((v) => v.line);
  const token = "'var(--theme-preview-light-surface)'";

  it.each(['views/Settings.tsx', 'components/ThemePicker.tsx', 'a.test.ts', 'views/Settings.test.tsx'])(
    'allows a token in %s',
    (file) => {
      expect(lines(`const s = ${token};`, file)).toEqual([]);
    },
  );

  it.each(['views/Other.tsx', 'components/ThemePickerCard.tsx', 'lib/views/Settings.tsx', 'a.ts', 'a.testing.ts'])(
    'reports a token in %s',
    (file) => {
      expect(lines(`x;\nconst s = ${token};`, file)).toEqual([2]);
    },
  );

  it('reports a token in template text and JSX text', () => {
    expect(lines('const s = `${a}--theme-preview-x`;\nconst e = <p>--theme-preview-x</p>;', 'a.tsx')).toEqual([1, 2]);
  });

  it('reports a .css declaration value by its line, but not a selector, comment or tokens.css', () => {
    const css = '/* --theme-preview-x */\n.--theme-preview-x {}\n.a {\n  color: red;\n  background: var(--theme-preview-x);\n}\n';
    expect(lines(css, 'styles/card.css')).toEqual([5]);
    expect(lines(css, 'styles/tokens.css')).toEqual([]);
    expect(lines(css, 'lib/styles/tokens.css')).toEqual([5]);
  });

  it.each([
    ['a declaration value', '.a {\n  color: var(--theme-preview-x);\n}\n'],
    ['a custom property name', ':root {\n  --theme-preview-x: #fff;\n}\n'],
    ['an at-rule parameter', '.a {}\n@container style(--theme-preview-x: 1) {}\n'],
  ])('reports a token in %s outside tokens.css, at its line', (_name, css) => {
    expect(lines(css, 'styles/card.css')).toEqual([2]);
    expect(lines(css, 'styles/tokens.css')).toEqual([]);
  });

  it('reports a .css file it cannot parse, at the line of the error', () => {
    const found = findViolations([{ file: 'styles/bad.css', text: '.a {}\n.b { color: red;\n' }]);
    expect(found.map((v) => [v.line, v.message.split(':')[0]])).toEqual([[2, 'CSS parse error']]);
  });

  it('ignores files that are neither .ts/.tsx nor .css', () => {
    expect(lines('--theme-preview-x', 'index.html')).toEqual([]);
  });
});

// ADR-0042 clause 5. Paths are relative to the scanned folder, which stands in
// for src/renderer.
describe('findViolations: opening pages and files', () => {
  const report = (text: string, file = 'components/Card.tsx'): string[] =>
    findViolations([{ file, text }]).map((v) => `${v.line}: ${v.message.split(' in the renderer')[0]}`);

  it.each([
    ['window.open', 'window.open(u);', ['1: window.open']],
    ['globalThis.open', 'globalThis.open(u);', ['1: globalThis.open']],
    ["window['open']", "window['open'](u);", ['1: window.open']],
    ['a named shell import', "import { shell } from 'electron';", ["1: shell imported from 'electron'"]],
    ['an aliased shell import', "import { shell as s } from 'electron';", ["1: shell imported from 'electron'"]],
    ['shell.openExternal', 'shell.openExternal(u);', ['1: shell.openExternal']],
    ['shell.openPath', 'shell.openPath(p);', ['1: shell.openPath']],
    ['.shell on a namespace import', "import * as electron from 'electron';\nelectron.shell;", ['2: electron.shell']],
    ['.shell on a default import', "import e from 'electron';\ne['shell'];", ['2: e.shell']],
  ])('reports %s', (_name, text, expected) => {
    expect(report(text)).toEqual(expected);
  });

  it('reports a shell import and its use at their own lines, with the ADR', () => {
    const text = "import { shell } from 'electron';\n\nshell.openExternal(u);\n";
    expect(report(text)).toEqual(["1: shell imported from 'electron'", '3: shell.openExternal']);
    expect(findViolations([{ file: 'a.ts', text }])[1]?.message).toBe(
      'shell.openExternal in the renderer; ask the main process to open it through IPC (ADR-0042)',
    );
  });

  it.each([
    ['window.open in a comment', '// window.open(u)\n/* shell.openExternal(u) */'],
    ['strings that name the calls', "const s = 'window.open(u)';\nconst t = `shell.openPath(${p})`;"],
    ['open on another object', 'dialog.open(); doc.open(u);'],
    ['other properties of window and shell', 'window.close(); shell.beep();'],
    ['an electron import without shell', "import { ipcRenderer } from 'electron';\nipcRenderer.shell;"],
    ['shell imported from another module', "import { shell } from './shell';"],
    ['.shell on an object that is not electron', 'other.shell;'],
  ])('ignores %s', (_name, text) => {
    expect(report(text)).toEqual([]);
  });

  it.each(['Card.test.tsx', 'a.test.ts', 'notes.md', 'index.html'])('does not apply to %s', (file) => {
    expect(report('window.open(u);', file)).toEqual([]);
  });

  it('fails the script on window.open in a .tsx file, naming file and line', () => {
    const dir = fixture({ 'views/Repo.tsx': 'export const x = 1;\nwindow.open(u);\n' });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/views\/Repo\.tsx:2: window\.open in the renderer/);
  });
});

// ADR-0038 clause 4. Paths are relative to the scanned folder.
describe('findViolations: Fetch on refresh help', () => {
  const report = (text: string, file = 'components/FetchHelpDialog.tsx'): string[] =>
    findViolations([{ file, text }]).map((v) => `${v.line}: ${v.message.split(' in the ')[0]}`);

  it.each([
    ['openExternal on any object', 'api.openExternal(u);', ['1: openExternal']],
    ["openPath by element access", "api['openPath'](p);", ['1: openPath']],
    ['a bare openPath call', 'openPath(p);', ['1: openPath']],
    ['an https string', "const u = 'https://example.com/README.md';", ['1: a web address']],
    ['an http template', 'const u = `http://${host}/readme`;', ['1: a web address']],
    ['a web address in JSX text', 'const x = <p>see https://example.com</p>;', ['1: a web address']],
  ])('reports %s in the dialog', (_name, text, expected) => {
    expect(report(text)).toEqual(expected);
  });

  it('applies to the link too', () => {
    expect(report("const u = 'https://x';", 'components/FetchHelpLink.tsx')).toEqual(['1: a web address']);
  });

  it('ignores other files, comments and plain text', () => {
    expect(report("api.openExternal('https://x');", 'components/Card.tsx')).toEqual([]);
    expect(report("// https://x and openPath(p)\nconst s = 'http';")).toEqual([]);
  });

  it('fails the script on a web address in the help dialog, naming file and line', () => {
    const dir = fixture({ 'components/FetchHelpDialog.tsx': "export const x = 1;\nconst u = 'https://x';\n" });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/components\/FetchHelpDialog\.tsx:2: a web address in the Fetch on refresh help/);
  });
});

// ADR-0041 clause 5. These paths sit under the repo root, so the scanned folder
// is src/renderer, as in `pnpm run lint:renderer`.
describe('findViolations: the full list of project types', () => {
  const IMPORT = "import { ALL_PROJECT_TYPES } from '../../shared/types';\n";
  const report = (text: string, file: string): string[] =>
    findViolations([{ file, text }], 'src/renderer').map((v) => `${v.line}: ${v.message.split(' outside ')[0]}`);

  it('reports the import in src/renderer/components/TypeFilter.tsx, with the ADR', () => {
    const found = findViolations([{ file: 'src/renderer/components/TypeFilter.tsx', text: IMPORT }], 'src/renderer');
    expect(found).toEqual([
      {
        file: 'src/renderer/components/TypeFilter.tsx',
        line: 1,
        message:
          'import of ALL_PROJECT_TYPES outside selectors/repoList.ts; take project type lists from its selectors (ADR-0041 clause 5)',
      },
    ]);
  });

  it('does not report the same import in src/renderer/selectors/repoList.ts', () => {
    expect(report(IMPORT, 'src/renderer/selectors/repoList.ts')).toEqual([]);
  });

  it.each([
    ['an aliased import', "x;\nimport { ALL_PROJECT_TYPES as all } from '../shared/types';", ['2: import of ALL_PROJECT_TYPES']],
    ['an import beside other names', "import { PROJECT_TYPE_LABELS, ALL_PROJECT_TYPES } from './t';", ['1: import of ALL_PROJECT_TYPES']],
    ['a re-export', "export { ALL_PROJECT_TYPES } from '../shared/types';", ['1: import of ALL_PROJECT_TYPES']],
    ['an aliased re-export', "export { ALL_PROJECT_TYPES as types } from './t';", ['1: import of ALL_PROJECT_TYPES']],
    ['a namespace read', "import * as shared from './t';\nshared.ALL_PROJECT_TYPES.map(f);", ['2: shared.ALL_PROJECT_TYPES']],
    ['a namespace element read', "import * as shared from './t';\nshared['ALL_PROJECT_TYPES'];", ['2: shared.ALL_PROJECT_TYPES']],
  ])('reports %s', (_name, text, expected) => {
    expect(report(text, 'src/renderer/components/Other.tsx')).toEqual(expected);
  });

  it.each([
    ['the name in a comment or string', "// ALL_PROJECT_TYPES\nconst s = 'ALL_PROJECT_TYPES';"],
    ['other names from the same module', "import { PROJECT_TYPE_LABELS, type ProjectType } from './t';"],
    ['a property of a non-namespace object', 'other.ALL_PROJECT_TYPES;'],
  ])('ignores %s', (_name, text) => {
    expect(report(text, 'src/renderer/components/Other.tsx')).toEqual([]);
  });

  it.each(['src/renderer/components/TypeFilter.test.tsx', 'src/renderer/notes.md', 'src/renderer/lib/selectors/repoList.ts'])(
    'applies to %s only when it is a non-test script outside selectors/repoList.ts',
    (file) => {
      const expected = file.endsWith('lib/selectors/repoList.ts') ? ['1: import of ALL_PROJECT_TYPES'] : [];
      expect(report(IMPORT, file)).toEqual(expected);
    },
  );

  it('fails the script on the import in a component, naming file and line', () => {
    const dir = fixture({ 'components/TypeFilter.tsx': `export const x = 1;\n${IMPORT}` });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/components\/TypeFilter\.tsx:2: import of ALL_PROJECT_TYPES outside selectors\/repoList\.ts/);
  });
});

// ADR-0045 clause 2. The scanned folder is src/renderer, as in `pnpm run lint:renderer`.
describe('findViolations: Radix Select imports', () => {
  const IMPORT = "import * as RadixSelect from '@radix-ui/react-select';\n";
  const report = (text: string, file = 'src/renderer/components/Other.tsx'): string[] =>
    findViolations([{ file, text }], 'src/renderer').map((v) => `${v.line}: ${v.message}`);
  const hit = (line: number): string =>
    `${line}: import of @radix-ui/react-select outside components/Select.tsx; use its Select component (ADR-0045 clause 2)`;

  it.each([
    ['a static import', `x;\n${IMPORT}`],
    ['a side-effect import', "x;\nimport '@radix-ui/react-select';"],
    ['a type import', "x;\nimport type { SelectProps } from '@radix-ui/react-select';"],
    ['an import type', "x;\ntype P = import('@radix-ui/react-select').SelectProps;"],
    ['a named re-export', "x;\nexport { Root } from '@radix-ui/react-select';"],
    ['a star re-export', "x;\nexport * from '@radix-ui/react-select';"],
    ['a dynamic import', "x;\nconst load = () => import('@radix-ui/react-select');"],
    ['a dynamic import of a plain template', 'x;\nconst load = () => import(`@radix-ui/react-select`);'],
  ])('reports %s', (_name, text) => {
    expect(report(text)).toEqual([hit(2)]);
  });

  it.each([
    ['the name in a comment', "// import '@radix-ui/react-select'\n/* import('@radix-ui/react-select') */"],
    ['the name in an ordinary string', "const s = '@radix-ui/react-select';\nload('@radix-ui/react-select');"],
    ['imports of other modules', "import * as Dialog from '@radix-ui/react-dialog';\nexport { Select } from './Select';"],
    ['an export and a type that name no module', 'const a = 1;\nexport { a };\ntype T = import(U);\nimport(name);'],
  ])('ignores %s', (_name, text) => {
    expect(report(text)).toEqual([]);
  });

  it('allows the import only in src/renderer/components/Select.tsx', () => {
    expect(report(IMPORT, 'src/renderer/components/Select.tsx')).toEqual([]);
    expect(report(IMPORT, 'src/renderer/lib/components/Select.tsx')).toEqual([hit(1)]);
  });

  it.each(['components/Select.test.tsx', 'views/a.test.ts', 'a.ts'])('applies to %s', (file) => {
    expect(report(IMPORT, `src/renderer/${file}`)).toEqual([hit(1)]);
  });

  it('ignores files that are not .ts or .tsx', () => {
    expect(report(IMPORT, 'src/renderer/notes.md')).toEqual([]);
  });

  it('fails the script on the import in a test, naming file and line', () => {
    const dir = fixture({ 'views/Repo.test.tsx': `export const x = 1;\n${IMPORT}` });
    const { status, output } = check(dir);
    expect(status).not.toBe(0);
    expect(output).toMatch(/views\/Repo\.test\.tsx:2: import of @radix-ui\/react-select/);
  });
});

// ADR-0045 clause 1. The scanned folder is src/renderer, as in `pnpm run lint:renderer`.
describe('findViolations: native select elements', () => {
  const NATIVE = 'const e = <select />;\n';
  const report = (text: string, file = 'src/renderer/views/Other.tsx'): string[] =>
    findViolations([{ file, text }], 'src/renderer').map((v) => `${v.file}:${v.line}: ${v.message}`);
  const hit = (line: number, file = 'src/renderer/views/Other.tsx'): string =>
    `${file}:${line}: native <select> outside components/Select.tsx; use its Select component (ADR-0045 clause 1)`;

  it.each([
    ['<select></select>', 'const e = (\n  <select></select>\n);', [2]],
    ['<select />', 'const e = (\n  <select />\n);', [2]],
    ['each one in a file', 'const e = (\n  <p>\n    <select />\n    <select><option /></select>\n  </p>\n);', [3, 4]],
  ])('reports %s at its line', (_name, text, expected) => {
    expect(report(text)).toEqual(expected.map((line) => hit(line)));
  });

  it.each([
    ['<Select />', 'const e = <Select />;'],
    ['<select> in a comment', '// <select>\n/* <select></select> */\nconst e = <p>{/* <select /> */}</p>;'],
    ['<select> in a string', "const s = '<select></select>';\nconst t = `<select />`;\nconst e = <p title=\"<select>\" />;"],
  ])('ignores %s', (_name, text) => {
    expect(report(text)).toEqual([]);
  });

  it('allows the element only in src/renderer/components/Select.tsx', () => {
    expect(report(NATIVE, 'src/renderer/components/Select.tsx')).toEqual([]);
    for (const file of ['src/renderer/lib/components/Select.tsx', 'src/renderer/components/Select.test.tsx']) {
      expect(report(NATIVE, file)).toEqual([hit(1, file)]);
    }
  });

  it('reads only .tsx files, so a type assertion in a .ts file is not an element', () => {
    expect(report('const s = <select>value;', 'src/renderer/a.ts')).toEqual([]);
    expect(report(NATIVE, 'src/renderer/notes.md')).toEqual([]);
  });

  it('fails the script on each form, tests included, naming file and line', () => {
    const dir = fixture({
      'views/Open.tsx': 'export const x = 1;\nexport const e = <select></select>;\n',
      'views/Closed.test.tsx': 'export const e = <select />;\n',
    });
    const { status, output } = check(dir);
    expect(status).toBe(1);
    expect(output).toMatch(/views\/Open\.tsx:2: native <select>/);
    expect(output).toMatch(/views\/Closed\.test\.tsx:1: native <select>/);
  });
});

// ADR-0049 clause 2. The scanned folder is src/renderer, as in `pnpm run lint:renderer`.
describe('findViolations: markup in plugin views', () => {
  const report = (text: string, file = 'src/renderer/plugins/Table.tsx'): string[] =>
    findViolations([{ file, text }], 'src/renderer').map((v) => `${v.line}: ${v.message}`);
  const hit = (line: number, what: string): string =>
    `${line}: ${what} in a plugin view; render plugin values as text (ADR-0049 clause 2)`;

  it.each([
    ['a dangerouslySetInnerHTML attribute', 'x;\nconst e = <div dangerouslySetInnerHTML={{ __html: s }} />;', 'dangerouslySetInnerHTML'],
    ['dangerouslySetInnerHTML in spread props', 'x;\nconst e = <div {...{ dangerouslySetInnerHTML: h }} />;', 'dangerouslySetInnerHTML'],
    ['a shorthand dangerouslySetInnerHTML prop', "x;\ncreateElement('div', { dangerouslySetInnerHTML });", 'dangerouslySetInnerHTML'],
    ['a quoted dangerouslySetInnerHTML key', "x;\nconst p = { 'dangerouslySetInnerHTML': h };", 'dangerouslySetInnerHTML'],
    ['a computed dangerouslySetInnerHTML key', "x;\nconst p = { ['dangerouslySetInnerHTML']: h };", 'dangerouslySetInnerHTML'],
    ['an innerHTML assignment', 'x;\nel.innerHTML = s;', 'assignment to innerHTML'],
    ['an outerHTML assignment', 'x;\nel.outerHTML = s;', 'assignment to outerHTML'],
    ['an innerHTML += assignment', 'x;\nel.innerHTML += s;', 'assignment to innerHTML'],
    ['an innerHTML ??= assignment in parentheses', 'x;\n(el.innerHTML) ??= s;', 'assignment to innerHTML'],
    ["an el['innerHTML'] assignment", "x;\nel['innerHTML'] = s;", 'assignment to innerHTML'],
    ["an el['outerHTML'] assignment", "x;\nel['outerHTML'] = s;", 'assignment to outerHTML'],
    ['an insertAdjacentHTML call', "x;\nel.insertAdjacentHTML('beforeend', s);", 'insertAdjacentHTML'],
    ["an el['insertAdjacentHTML'] call", "x;\nel['insertAdjacentHTML']('beforeend', s);", 'insertAdjacentHTML'],
    ['an insertAdjacentHTML read', 'x;\nconst f = el.insertAdjacentHTML;', 'insertAdjacentHTML'],
  ])('reports %s', (_name, text, what) => {
    expect(report(text)).toEqual([hit(2, what)]);
  });

  it.each([
    ['reads of innerHTML and outerHTML', "const a = el.innerHTML;\nconst b = el['outerHTML'];\nif (el.innerHTML === s) f();"],
    ['the names in comments and strings', "// el.innerHTML = s\nconst s = 'dangerouslySetInnerHTML insertAdjacentHTML';"],
    ['other properties', "el.textContent = s;\nel['innerText'] = s;\nel.insertAdjacentText('beforeend', s);"],
    ['an element access with a variable key', 'el[key] = s;'],
  ])('ignores %s', (_name, text) => {
    expect(report(text)).toEqual([]);
  });

  it('allows dangerouslySetInnerHTML only in src/renderer/plugins/MermaidBlock.tsx', () => {
    const text = 'const e = <div dangerouslySetInnerHTML={{ __html: svg }} />;';
    expect(report(text, 'src/renderer/plugins/MermaidBlock.tsx')).toEqual([]);
    for (const file of [
      'src/renderer/plugins/nested/MermaidBlock.tsx',
      'src/renderer/plugins/MermaidBlock.test.tsx',
      'src/renderer/plugins/Document.tsx',
    ]) {
      expect(report(text, file)).toEqual([hit(1, 'dangerouslySetInnerHTML')]);
    }
  });

  it('reports innerHTML and insertAdjacentHTML in MermaidBlock.tsx too', () => {
    const text = "el.innerHTML = svg;\nel.insertAdjacentHTML('beforeend', svg);";
    expect(report(text, 'src/renderer/plugins/MermaidBlock.tsx')).toEqual([
      hit(1, 'assignment to innerHTML'),
      hit(2, 'insertAdjacentHTML'),
    ]);
  });

  it.each([
    ['a file outside plugins/', 'src/renderer/components/Card.tsx'],
    ['a plugins/ folder deeper down', 'src/renderer/views/plugins/Card.tsx'],
    ['a file that is not .ts or .tsx', 'src/renderer/plugins/notes.md'],
  ])('does not apply to %s', (_name, file) => {
    expect(report('el.innerHTML = s;', file)).toEqual([]);
  });

  it('reads a .ts file under plugins/ too', () => {
    expect(report('el.outerHTML = s;', 'src/renderer/plugins/documentBlocks.ts')).toEqual([hit(1, 'assignment to outerHTML')]);
  });

  it.each([
    ['dangerouslySetInnerHTML', 'export const e = <div dangerouslySetInnerHTML={{ __html: s }} />;', 'dangerouslySetInnerHTML'],
    ['an innerHTML assignment', 'el.innerHTML = s;', 'assignment to innerHTML'],
    ['an outerHTML assignment', 'el.outerHTML = s;', 'assignment to outerHTML'],
    ['an insertAdjacentHTML call', "el.insertAdjacentHTML('beforeend', s);", 'insertAdjacentHTML'],
    ["an el['innerHTML'] assignment", "el['innerHTML'] = s;", 'assignment to innerHTML'],
    ["an el['outerHTML'] assignment", "el['outerHTML'] = s;", 'assignment to outerHTML'],
    ["an el['insertAdjacentHTML'] call", "el['insertAdjacentHTML']('beforeend', s);", 'insertAdjacentHTML'],
  ])('fails the script on %s in a plugin view, naming file and line', (_name, line, what) => {
    const dir = fixture({ 'plugins/Table.tsx': `export const x = 1;\n${line}\n` });
    const { status, output } = check(dir);
    expect(status).toBe(1);
    expect(output).toContain(`plugins/Table.tsx:2: ${what} in a plugin view`);
  });

  it('passes the script on dangerouslySetInnerHTML and a mermaid import in plugins/MermaidBlock.tsx', () => {
    const dir = fixture({
      'plugins/MermaidBlock.tsx': [
        "import mermaid from 'mermaid';",
        "const load = () => import('mermaid');",
        'export const e = <div dangerouslySetInnerHTML={{ __html: svg }} />;',
        '',
      ].join('\n'),
    });
    const { status, output } = check(dir);
    expect(output).toContain('lint:renderer');
    expect(status).toBe(0);
  });

  it('fails the script on window.open and shell in a plugin view, naming file and line', () => {
    const dir = fixture({
      'plugins/Link.tsx': "import { shell } from 'electron';\nwindow.open(u);\nshell.openExternal(u);\n",
    });
    const { status, output } = check(dir);
    expect(status).toBe(1);
    expect(output).toMatch(/plugins\/Link\.tsx:1: shell imported from 'electron' in the renderer/);
    expect(output).toMatch(/plugins\/Link\.tsx:2: window\.open in the renderer/);
    expect(output).toMatch(/plugins\/Link\.tsx:3: shell\.openExternal in the renderer/);
  });
});

// ADR-0049 clause 7. The scanned folder is src/renderer, as in `pnpm run lint:renderer`.
describe('findViolations: where code may load from', () => {
  const report = (text: string, file = 'src/renderer/plugins/Document.tsx'): string[] =>
    findViolations([{ file, text }], 'src/renderer').map((v) => `${v.line}: ${v.message}`);
  const mermaidHit = (line: number, module = 'mermaid'): string =>
    `${line}: import of ${module} outside plugins/MermaidBlock.tsx; only that file loads Mermaid (ADR-0049 clause 7)`;
  const urlHit = (line: number, url: string): string =>
    `${line}: import of the URL ${url}; the renderer loads only bundled code (ADR-0049 clause 7)`;

  it.each([
    ['a static import', "x;\nimport mermaid from 'mermaid';", 'mermaid'],
    ['a side-effect import', "x;\nimport 'mermaid';", 'mermaid'],
    ['a dynamic import', "x;\nconst load = () => import('mermaid');", 'mermaid'],
    ['a dynamic import of a plain template', 'x;\nconst load = () => import(`mermaid`);', 'mermaid'],
    ['a subpath import', "x;\nimport m from 'mermaid/dist/mermaid.esm.mjs';", 'mermaid/dist/mermaid.esm.mjs'],
    ['a re-export', "x;\nexport { default } from 'mermaid';", 'mermaid'],
    ['an import type', "x;\ntype M = import('mermaid').Mermaid;", 'mermaid'],
  ])('reports %s of mermaid outside MermaidBlock.tsx', (_name, text, module) => {
    expect(report(text)).toEqual([mermaidHit(2, module)]);
  });

  it.each(['src/renderer/components/Card.tsx', 'src/renderer/plugins/MermaidBlock.test.tsx', 'src/renderer/plugins/nested/MermaidBlock.tsx'])(
    'reports a mermaid import in %s',
    (file) => {
      expect(report("import mermaid from 'mermaid';", file)).toEqual([mermaidHit(1)]);
    },
  );

  it('allows a mermaid import only in src/renderer/plugins/MermaidBlock.tsx', () => {
    const text = "import mermaid from 'mermaid';\nconst load = () => import('mermaid');";
    expect(report(text, 'src/renderer/plugins/MermaidBlock.tsx')).toEqual([]);
  });

  it.each([
    ['modules whose names start with mermaid', "import a from 'mermaid-lite';\nimport b from './mermaid';"],
    ['mermaid in a comment or string', "// import('mermaid')\nconst s = 'mermaid';\nload('mermaid');"],
    ['a Node built-in', "import { readFileSync } from 'node:fs';\nconst p = import('node:path');"],
    ['relative and package imports', "import a from './a';\nimport b from '../b';\nconst c = import('@scope/c');"],
  ])('ignores %s', (_name, text) => {
    expect(report(text)).toEqual([]);
  });

  it.each([
    ['https://cdn.example/mermaid.js'],
    ['http://cdn.example/mermaid.js'],
    ['//cdn.example/mermaid.js'],
    ['HTTPS://cdn.example/x.js'],
    ['data:text/javascript,export default 1'],
    ['blob:https://app/1234'],
  ])('reports an import() of %s', (url) => {
    expect(report(`x;\nconst load = () => import('${url}');`)).toEqual([urlHit(2, url)]);
  });

  it('reports a URL import in MermaidBlock.tsx and a static URL import elsewhere', () => {
    const url = 'https://cdn.example/mermaid.js';
    expect(report(`const m = import('${url}');`, 'src/renderer/plugins/MermaidBlock.tsx')).toEqual([urlHit(1, url)]);
    expect(report(`import m from '${url}';`, 'src/renderer/App.tsx')).toEqual([urlHit(1, url)]);
  });

  it('ignores files that are not .ts or .tsx', () => {
    expect(report("import('https://cdn.example/mermaid.js'); import 'mermaid';", 'src/renderer/notes.md')).toEqual([]);
  });

  it('fails the script on a mermaid import and import() outside MermaidBlock.tsx, naming file and line', () => {
    const dir = fixture({
      'plugins/Document.tsx': "import mermaid from 'mermaid';\nconst load = () => import('mermaid');\n",
    });
    const { status, output } = check(dir);
    expect(status).toBe(1);
    expect(output).toContain('plugins/Document.tsx:1: import of mermaid outside plugins/MermaidBlock.tsx');
    expect(output).toContain('plugins/Document.tsx:2: import of mermaid outside plugins/MermaidBlock.tsx');
  });

  it('fails the script on an import() of a URL, naming file and line', () => {
    const dir = fixture({ 'views/Repo.tsx': "export const x = 1;\nconst m = import('https://cdn.example/mermaid.js');\n" });
    const { status, output } = check(dir);
    expect(status).toBe(1);
    expect(output).toContain('views/Repo.tsx:2: import of the URL https://cdn.example/mermaid.js');
  });
});

// ADR-0071 clause 9. The scanned folder is src/renderer, as in `pnpm run lint:renderer`.
describe('findViolations: EmptyState in plugin views', () => {
  const report = (text: string, file = 'src/renderer/plugins/PluginPage.tsx'): string[] =>
    findViolations([{ file, text }], 'src/renderer').map((v) => `${v.line}: ${v.message}`);
  const hit = (line: number): string =>
    `${line}: import of components/patterns/EmptyState in a plugin view; a plugin page draws only what the plugin returns (ADR-0071 clause 9)`;

  it.each([
    ['a named import', "x;\nimport { EmptyState } from '../components/patterns/EmptyState';"],
    ['an aliased import', "x;\nimport { EmptyState as Nothing } from '../components/patterns/EmptyState';"],
    ['a namespace import', "x;\nimport * as patterns from '../components/patterns/EmptyState';"],
    ['a type import', "x;\nimport type { EmptyStateProps } from '../components/patterns/EmptyState';"],
    ['an import with the .tsx extension', "x;\nimport { EmptyState } from '../components/patterns/EmptyState.tsx';"],
    ['an import with a .js extension', "x;\nimport { EmptyState } from '../components/patterns/EmptyState.js';"],
    ['an import with a Vite query', "x;\nimport e from '../components/patterns/EmptyState.tsx?url';"],
    ['an import through a detour', "x;\nimport { EmptyState } from './../views/../components/patterns/EmptyState';"],
    ['an import in other case', "x;\nimport { EmptyState } from '../components/patterns/emptystate';"],
    ['an index import', "x;\nimport { EmptyState } from '../components/patterns/EmptyState/index';"],
    ['a named re-export', "x;\nexport { EmptyState } from '../components/patterns/EmptyState';"],
    ['an aliased re-export', "x;\nexport { EmptyState as Empty } from '../components/patterns/EmptyState';"],
    ['a star re-export', "x;\nexport * from '../components/patterns/EmptyState';"],
    ['a dynamic import', "x;\nconst load = () => import('../components/patterns/EmptyState');"],
    ['a dynamic import of a plain template', 'x;\nconst load = () => import(`../components/patterns/EmptyState`);'],
    ['an import type', "x;\ntype P = import('../components/patterns/EmptyState').EmptyStateProps;"],
  ])('reports %s', (_name, text) => {
    expect(report(text)).toEqual([hit(2)]);
  });

  it('resolves the specifier from a nested plugin folder', () => {
    const text = "import { EmptyState } from '../../components/patterns/EmptyState';";
    expect(report(text, 'src/renderer/plugins/list/PluginList.tsx')).toEqual([hit(1)]);
    expect(report("import { EmptyState } from '../components/patterns/EmptyState';", 'src/renderer/plugins/list/PluginList.tsx')).toEqual([]);
  });

  it.each([
    ['the path in a comment', "// import { EmptyState } from '../components/patterns/EmptyState';\n/* import('../components/patterns/EmptyState') */"],
    ['the path in an ordinary string', "const s = '../components/patterns/EmptyState';\nload('../components/patterns/EmptyState');"],
    ['the other patterns', "import { PageHeader } from '../components/patterns/PageHeader';\nimport { SectionHeading } from '../components/patterns/SectionHeading';"],
    ['the stylesheet', "import '../components/patterns/EmptyState.css';"],
    ['a module of another name', "import { EmptyStateX } from '../components/patterns/EmptyStateX';\nimport a from './EmptyState';"],
    ['a package of the same name', "import a from 'components/patterns/EmptyState';"],
    ['a dynamic import of a variable', 'const load = () => import(name);'],
  ])('ignores %s', (_name, text) => {
    expect(report(text)).toEqual([]);
  });

  it.each([
    ['a test under plugins/', 'src/renderer/plugins/PluginPage.test.tsx', "import { EmptyState } from '../components/patterns/EmptyState';"],
    ['a .ts test under plugins/', 'src/renderer/plugins/a.test.ts', "import { EmptyState } from '../components/patterns/EmptyState';"],
    ['a view outside plugins/', 'src/renderer/views/JobsView.tsx', "import { EmptyState } from '../components/patterns/EmptyState';"],
    ['a plugins/ folder deeper down', 'src/renderer/views/plugins/A.tsx', "import { EmptyState } from '../../components/patterns/EmptyState';"],
    ['a file that is not .ts or .tsx', 'src/renderer/plugins/notes.md', "import { EmptyState } from '../components/patterns/EmptyState';"],
  ])('does not apply to %s', (_name, file, text) => {
    expect(report(text, file)).toEqual([]);
  });

  it('reads a .ts file under plugins/ too', () => {
    expect(report("export { EmptyState } from '../components/patterns/EmptyState';", 'src/renderer/plugins/index.ts')).toEqual([hit(1)]);
  });

  it.each([
    ['a relative import', "import { EmptyState } from '../components/patterns/EmptyState';"],
    ['an aliased import', "import { EmptyState as E } from '../components/patterns/EmptyState';"],
    ['a re-export', "export { EmptyState } from '../components/patterns/EmptyState';"],
    ['a dynamic import', "const load = () => import('../components/patterns/EmptyState');"],
  ])('fails the script on %s in a plugin view, naming file and line', (_name, line) => {
    const dir = fixture({ 'plugins/PluginPage.tsx': `export const x = 1;\n${line}\n` });
    const { status, output } = check(dir);
    expect(status).toBe(1);
    expect(output).toContain('plugins/PluginPage.tsx:2: import of components/patterns/EmptyState in a plugin view');
  });

  it('passes the script on the path in a comment and a string, a plugin test and a view', () => {
    const importLine = "import { EmptyState } from '../components/patterns/EmptyState';\n";
    const dir = fixture({
      'plugins/PluginPage.tsx':
        "// import { EmptyState } from '../components/patterns/EmptyState';\nexport const s = '../components/patterns/EmptyState';\n",
      'plugins/PluginPage.test.tsx': importLine,
      'views/JobsView.tsx': importLine,
    });
    const { status, output } = check(dir);
    expect(output).toContain('lint:renderer');
    expect(status).toBe(0);
  });
});

// ADR-0071 clause 6. The scanned folder is src/renderer, as in `pnpm run lint:renderer`.
describe('findViolations: table elements in plugin views', () => {
  const report = (text: string, file = 'src/renderer/plugins/Table.tsx'): string[] =>
    findViolations([{ file, text }], 'src/renderer').map((v) => `${v.file}:${v.line}: ${v.message}`);
  const hit = (line: number, what: string, file = 'src/renderer/plugins/Table.tsx'): string =>
    `${file}:${line}: ${what} in a plugin view; render tables through components/patterns/DataTable (ADR-0071 clause 6)`;

  it.each(['table', 'thead', 'tbody', 'tr', 'th', 'td'])('reports a JSX <%s> at its line', (tag) => {
    expect(report(`x;\nconst e = <${tag}>a</${tag}>;\nconst f = <${tag} />;`)).toEqual([
      hit(2, `<${tag}>`),
      hit(3, `<${tag}>`),
    ]);
  });

  it.each(['table', 'thead', 'tbody', 'tr', 'th', 'td'])('reports createElement of %s at its line', (tag) => {
    const text = `x;\ncreateElement('${tag}');\nReact.createElement("${tag}", null);\ncreateElement(\`${tag}\`);`;
    expect(report(text)).toEqual([2, 3, 4].map((line) => hit(line, `createElement('${tag}')`)));
  });

  it.each([
    ['an aliased createElement from react', "import { createElement as h } from 'react';\nh('td');", "h('td')"],
    ['jsx from react/jsx-runtime', "import { jsx } from 'react/jsx-runtime';\njsx('td', {});", "jsx('td')"],
    ['an aliased jsxs from react/jsx-runtime', "import { jsxs as j } from 'react/jsx-runtime';\nj('td', {});", "j('td')"],
    ['jsxDEV from react/jsx-dev-runtime', "import { jsxDEV } from 'react/jsx-dev-runtime';\njsxDEV('td', {});", "jsxDEV('td')"],
    ['a member jsx call', "import * as R from 'react/jsx-runtime';\nR.jsx('td', {});", "jsx('td')"],
  ])('reports %s', (_name, text, what) => {
    expect(report(text)).toEqual([hit(2, what)]);
  });

  it.each([
    ['a jsx name not imported from a React runtime', "import { jsx } from './mine';\njsx('td');"],
    ['an import of another name from react', "import { useMemo as h } from 'react';\nh('td');"],
  ])('ignores %s', (_name, text) => {
    expect(report(text)).toEqual([]);
  });

  it('reports a createElement call in a .ts file under plugins/', () => {
    const file = 'src/renderer/plugins/helpers.ts';
    expect(report("x;\ncreateElement('td');", file)).toEqual([hit(2, "createElement('td')", file)]);
  });

  it.each([
    ['DataTable', 'const e = <DataTable columns={[]} rows={[]} />;'],
    ['another element', 'const e = <div><tbodyx /><Th /><caption /></div>;'],
    ['the names in comments', '// <table><tr><td>\n/* createElement("td") */\nconst e = <p>{/* <th /> */}</p>;'],
    ['the names in other strings', "const s = '<table>';\nconst t = `<td>`;\nconst e = <p title=\"<tr>\">td</p>;\nlog('td');"],
    ['createElement of another name or a variable', "createElement('div');\ncreateElement(tag);\ncreateElement(Td, 'td');"],
  ])('ignores %s', (_name, text) => {
    expect(report(text)).toEqual([]);
  });

  it.each([
    ['a .tsx test under plugins/', 'src/renderer/plugins/Table.test.tsx'],
    ['a .ts test under plugins/', 'src/renderer/plugins/helpers.test.ts'],
    ['a file outside plugins/', 'src/renderer/components/patterns/DataTable.tsx'],
    ['a plugins/ folder deeper down', 'src/renderer/views/plugins/A.tsx'],
  ])('does not apply to %s', (_name, file) => {
    expect(report("const e = <table />;\ncreateElement('td');", file)).toEqual([]);
  });

  it('reads nested folders under plugins/', () => {
    const file = 'src/renderer/plugins/list/Rows.tsx';
    expect(report('const e = <tr />;', file)).toEqual([hit(1, '<tr>', file)]);
  });

  it('fails the script on a JSX element and a createElement call, naming file and line', () => {
    const dir = fixture({
      'plugins/Grid.tsx': "export const x = 1;\nexport const e = <table></table>;\nexport const f = createElement('td');\n",
    });
    const { status, output } = check(dir);
    expect(status).toBe(1);
    expect(output).toContain('plugins/Grid.tsx:2: <table> in a plugin view');
    expect(output).toContain("plugins/Grid.tsx:3: createElement('td') in a plugin view");
  });

  it('passes the script on the names in a comment and a string, a plugin test and DataTable', () => {
    const dir = fixture({
      'plugins/Grid.tsx': "// <table><td>\nexport const s = '<td>';\nexport const t = 'td';\n",
      'plugins/Grid.test.tsx': 'export const e = <table />;\n',
      'components/patterns/DataTable.tsx': 'export const e = <table><tbody><tr><td /></tr></tbody></table>;\n',
    });
    const { status, output } = check(dir);
    expect(output).toContain('lint:renderer');
    expect(status).toBe(0);
  });
});

// ADR-0072 clause 5. The scanned folder is src/renderer, as in `pnpm run lint:renderer`.
describe('findViolations: storage and IPC in the plugin list fold store', () => {
  const STORE = 'src/renderer/store/pluginListFoldStore.ts';
  const report = (text: string, file = STORE): string[] =>
    findViolations([{ file, text }], 'src/renderer').map((v) => `${v.file}:${v.line}: ${v.message}`);
  const hit = (line: number, what: string): string =>
    `${STORE}:${line}: ${what} in store/pluginListFoldStore.ts; list folds live only in renderer memory (ADR-0072 clause 5)`;

  it.each([
    ['localStorage', "x;\nlocalStorage.setItem('k', 'v');", 'localStorage'],
    ['sessionStorage', "x;\nsessionStorage.getItem('k');", 'sessionStorage'],
    ['window.localStorage', "x;\nwindow.localStorage.setItem('k', 'v');", 'localStorage'],
    ["window['sessionStorage']", "x;\nwindow['sessionStorage'].clear();", 'sessionStorage'],
    ['a destructured localStorage', 'x;\nconst { localStorage: s } = window;', 'localStorage'],
    ['window.api', 'x;\nvoid window.api.plugins;', 'window.api'],
    ['window.repoDashboard', 'x;\nvoid window.repoDashboard.plugins;', 'window.repoDashboard'],
    ["globalThis['repoDashboard']", "x;\nvoid globalThis['repoDashboard'];", 'globalThis.repoDashboard'],
    ['ipcRenderer', "x;\nipcRenderer.send('fold');", 'ipcRenderer'],
    ['an electron import', "x;\nimport { contextBridge as c } from 'electron';", 'import of electron'],
    ['an electron subpath import', "x;\nimport e from 'electron/renderer';", 'import of electron/renderer'],
    ['a preload import', "x;\nimport { api } from '../../preload/preload';", 'import of the preload script'],
    ['a preload import with an extension', "x;\nimport type { Api } from '../../preload/preload.ts';", 'import of the preload script'],
    ['a dynamic preload import', "x;\nconst p = () => import('../../preload/preload');", 'import of the preload script'],
    ['an electron re-export', "x;\nexport { contextBridge } from 'electron';", 'import of electron'],
  ])('reports %s at its line', (_name, text, what) => {
    expect(report(text)).toEqual([hit(2, what)]);
  });

  it.each([
    ['the names in comments', "// localStorage, sessionStorage, window.localStorage, window.api\n/* import 'electron'; import '../../preload/preload' */\nexport const a = 1;"],
    ['the names in strings', "export const a = 'localStorage';\nexport const b = `window.api sessionStorage`;\nexport const c = 'electron';\nexport const d = '../../preload/preload';"],
    ['another member named api', 'export const a = store.api;\nexport const b = window.other;'],
    ['an in-memory map', 'const folds = new Map<string, boolean>();\nexport const get = (k: string) => folds.get(k);'],
  ])('ignores %s', (_name, text) => {
    expect(report(text)).toEqual([]);
  });

  it.each([
    ['another store', 'src/renderer/store/jobsStore.ts'],
    ['the store’s test', 'src/renderer/store/pluginListFoldStore.test.ts'],
  ])('does not apply to %s', (_name, file) => {
    expect(report("window.localStorage.clear();\nimport 'electron';", file)).toEqual([]);
  });

  it.each([
    ['localStorage', 'localStorage.clear();'],
    ['sessionStorage', 'sessionStorage.clear();'],
    ['window.localStorage', 'window.localStorage.clear();'],
    ['window.api', 'void window.api;'],
    ['an electron import', "import 'electron';"],
    ['a preload import', "import '../../preload/preload';"],
  ])('fails the script on %s, naming file and line', (_name, line) => {
    const dir = fixture({ 'store/pluginListFoldStore.ts': `export const x = 1;\n${line}\n` });
    const { status, output } = check(dir);
    expect(status).toBe(1);
    expect(output).toContain('store/pluginListFoldStore.ts:2: ');
    expect(output).toContain('(ADR-0072 clause 5)');
  });

  it('passes the script on the names only in a comment and a string', () => {
    const dir = fixture({
      'store/pluginListFoldStore.ts':
        "// localStorage sessionStorage window.localStorage window.api 'electron' '../../preload/preload'\nexport const s = 'window.localStorage sessionStorage window.api electron ../../preload/preload';\n",
    });
    const { status, output } = check(dir);
    expect(output).toContain('lint:renderer');
    expect(status).toBe(0);
  });

  it('passes on the real store', () => {
    const file = path.join(root, STORE);
    expect(findViolations([{ file: STORE, text: readFileSync(file, 'utf8') }], 'src/renderer')).toEqual([]);
  });
});

// ADR-0074 clause 2. Paths are relative to the scanned folder, which stands in for src/renderer.
describe('stylesheets under the renderer', () => {
  const ALLOWED = ['styles/tokens.css', 'styles/base.css', 'assets/fonts/fonts.css', 'notes/noteContent.css'];
  const allowedFiles = Object.fromEntries(ALLOWED.map((file) => [file, ':root {}\n']));
  const message = 'stylesheet outside the allowed four; style renderer code with stylex.create (ADR-0074 clause 2)';

  it('allows exactly the four stylesheets StyleX cannot replace', () => {
    expect([...ALLOWED_STYLESHEETS].sort()).toEqual([...ALLOWED].sort());
  });

  it('passes the script on a tree holding only the four allowed stylesheets', () => {
    const { status, output } = check(fixture(allowedFiles));
    expect(output).toContain('lint:renderer');
    expect(status).toBe(0);
  });

  it('fails the script on any other stylesheet beside the four, naming it', () => {
    const dir = fixture({ ...allowedFiles, 'components/patterns/Foo.css': '.foo {}\n' });
    const { status, output } = check(dir);
    expect(status).toBe(1);
    expect(output).toContain(`components/patterns/Foo.css:1: ${message}`);
    for (const file of ALLOWED) expect(output).not.toContain(`${file}:`);
  });

  it('walks a given folder and reports each stray stylesheet', () => {
    const dir = fixture({ ...allowedFiles, 'plugins/decisionBlock.css': '', 'a/b/Deep.CSS': '', 'App.tsx': '' });
    const files = strayStylesheets(dir).map((violation) => path.relative(dir, violation.file));
    expect(files).toEqual(['a/b/Deep.CSS', 'plugins/decisionBlock.css']);
  });

  it.each([
    ['an allowed name in another folder', 'components/styles/tokens.css'],
    ['an allowed folder with another name', 'styles/theme.css'],
    ['an allowed name under a nested copy of the folder', 'lib/notes/noteContent.css'],
  ])('reports %s', (_name, file) => {
    expect(findStrayStylesheets([`src/renderer/${file}`], 'src/renderer')).toEqual([
      { file: `src/renderer/${file}`, line: 1, message },
    ]);
  });

  it('judges each path relative to the scanned folder', () => {
    expect(findStrayStylesheets(['src/renderer/styles/tokens.css'], 'src/renderer')).toEqual([]);
    expect(findStrayStylesheets(['src/renderer/styles/tokens.css'], 'src')).toHaveLength(1);
  });

  it('ignores files that are not stylesheets', () => {
    expect(findStrayStylesheets(['src/renderer/a.tsx', 'src/renderer/a.css.ts', 'src/renderer/a.scss'], 'src/renderer')).toEqual([]);
  });
});

describe('package.json wiring', () => {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const scripts = pkg.scripts;

  // A package the checks import must not reach them only through another
  // package's dependencies, or a lockfile change can drop it.
  it.each(['scripts/check-renderer-boundaries.mts', 'scripts/check-forbidden-deps.mts'])(
    'lists every package %s imports as a direct dependency',
    (script) => {
      const { importedFiles } = ts.preProcessFile(readFileSync(path.join(root, script), 'utf8'));
      const packages = importedFiles
        .map((f) => f.fileName)
        .filter((name) => !name.startsWith('.') && !name.startsWith('node:'));
      const direct = { ...pkg.dependencies, ...pkg.devDependencies };
      expect(packages.filter((name) => !(name in direct))).toEqual([]);
    },
  );

  it('finds postcss and typescript among the boundary check imports', () => {
    const { importedFiles } = ts.preProcessFile(
      readFileSync(path.join(root, 'scripts/check-renderer-boundaries.mts'), 'utf8'),
    );
    expect(importedFiles.map((f) => f.fileName)).toEqual(expect.arrayContaining(['postcss', 'typescript']));
  });

  it('runs the script as lint:renderer', () => {
    expect(scripts['lint:renderer']).toBe('tsx scripts/check-renderer-boundaries.mts');
  });

  it('runs lint:renderer from test, after lint:git and lint:net', () => {
    const steps = (scripts.test ?? '').split(' && ');
    const at = (step: string): number => steps.indexOf(`pnpm run ${step}`);
    expect(at('lint:git')).toBeGreaterThanOrEqual(0);
    expect(at('lint:net')).toBeGreaterThan(at('lint:git'));
    expect(at('lint:renderer')).toBeGreaterThan(at('lint:net'));
  });
});
