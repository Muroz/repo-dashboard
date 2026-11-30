// The renderer never picks or watches the theme itself. Main sets
// `nativeTheme.themeSource`, Chromium reports the result as
// `prefers-color-scheme`, and only `tokens.css` reacts to it (ADR-0017
// clauses 4 and 9). This test scans every file under `src/renderer` for code
// that would break that rule.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const RENDERER_DIR = path.resolve('src/renderer');
const TOKENS_FILE = path.join(RENDERER_DIR, 'styles', 'tokens.css');
const SCRIPT = /\.(ts|tsx|js|jsx|mjs|cjs|html)$/;

interface Rule {
  name: string;
  pattern: RegExp;
  /** Which files the rule checks. */
  applies(file: string): boolean;
}

const anyFile = () => true;
const scriptFile = (file: string) => SCRIPT.test(file);

const RULES: Rule[] = [
  // Catches the query held in a variable too, not only inline in `matchMedia(...)`.
  { name: 'prefers-color-scheme outside tokens.css', pattern: /prefers-color-scheme/, applies: anyFile },
  { name: 'matchMedia with prefers-color-scheme', pattern: /matchMedia\s*\([^)]*prefers-color-scheme/s, applies: anyFile },
  { name: 'nativeTheme', pattern: /\bnativeTheme\b/, applies: anyFile },
  { name: 'data-theme attribute', pattern: /data-theme|dataset\.theme\b/, applies: anyFile },
  {
    name: 'theme attribute setter',
    pattern: /setAttribute\s*\(\s*['"`](data-)?(theme|color-scheme)['"`]/,
    applies: scriptFile,
  },
  {
    name: 'theme class',
    pattern: /classList\s*\.\s*(add|remove|toggle|replace)\s*\([^)]*['"`][\w-]*(dark|light)[\w-]*['"`]/,
    applies: scriptFile,
  },
  { name: 'className with a theme', pattern: /className\s*=[^;\n]*\b(theme|dark|light)\b/, applies: scriptFile },
  { name: 'color-scheme style', pattern: /\bcolorScheme\b|['"`]color-scheme['"`]/, applies: scriptFile },
];

function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : [full];
  });
}

function violations(file: string, text: string): string[] {
  return RULES.filter((rule) => rule.applies(file) && rule.pattern.test(text)).map((rule) => rule.name);
}

describe('the renderer adds no theme logic of its own (ADR-0017 clauses 4 and 9)', () => {
  const files = listFiles(RENDERER_DIR).filter((file) => file !== TOKENS_FILE);

  it('scans the renderer sources', () => {
    expect(files.some((file) => file.endsWith(path.join('views', 'Settings.tsx')))).toBe(true);
    expect(files.length).toBeGreaterThan(20);
  });

  it('finds no theme check, nativeTheme use or theme class or attribute', () => {
    const found = files.flatMap((file) =>
      violations(file, readFileSync(file, 'utf8')).map((rule) => `${path.relative(RENDERER_DIR, file)}: ${rule}`),
    );
    expect(found).toEqual([]);
  });

  it('leaves out only tokens.css, which holds the dark theme block', () => {
    expect(readFileSync(TOKENS_FILE, 'utf8')).toMatch(/@media \(prefers-color-scheme: dark\)/);
  });

  // Proves each rule fails on the code it exists to stop.
  it.each([
    ['App.tsx', "window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', f)", 'matchMedia with prefers-color-scheme'],
    ['App.tsx', 'const query = "(prefers-color-scheme: dark)";', 'prefers-color-scheme outside tokens.css'],
    ['card.css', '@media (prefers-color-scheme: dark) { .card { color: red } }', 'prefers-color-scheme outside tokens.css'],
    ['App.tsx', "import { nativeTheme } from 'electron';", 'nativeTheme'],
    ['App.tsx', "document.documentElement.setAttribute('data-theme', 'dark')", 'data-theme attribute'],
    ['App.tsx', 'document.documentElement.dataset.theme = theme', 'data-theme attribute'],
    ['App.tsx', "root.setAttribute('theme', value)", 'theme attribute setter'],
    ['App.tsx', "document.body.classList.toggle('dark', on)", 'theme class'],
    ['App.tsx', "root.classList.add('theme-light')", 'theme class'],
    ['App.tsx', 'root.className = `app ${theme}`', 'className with a theme'],
    ['App.tsx', "root.style.colorScheme = 'dark'", 'color-scheme style'],
  ])('flags %s containing %j', (file, text, rule) => {
    expect(violations(path.join(RENDERER_DIR, file), text)).toContain(rule);
  });

  it.each([
    "api.setTheme('dark')",
    "const THEME_LABELS = { system: 'System', light: 'Light', dark: 'Dark' };",
    "<section aria-labelledby=\"settings-theme\">",
    "classList.add('open')",
  ])('allows %j', (text) => {
    expect(violations(path.join(RENDERER_DIR, 'views', 'Settings.tsx'), text)).toEqual([]);
  });
});
