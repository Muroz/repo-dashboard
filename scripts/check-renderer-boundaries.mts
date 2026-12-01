// Fails when renderer code does work that belongs to the main process, or
// declares a font face outside the fonts folder. The rules are in ADR-0025,
// docs/adr/0025-a-lint-check-keeps-theme-detection-out-of-the-rend.md, and
// ADR-0024 clause 2,
// docs/adr/0024-font-face-rules-live-only-in-src-renderer-assets-f.md.
//
// Usage: tsx scripts/check-renderer-boundaries.mts [folder]   (default: src/renderer)
//
// It reads every file under the folder, whatever the extension, as plain text.
// The rules match raw text and don't skip comments or strings, so a comment
// that names a banned API fails too.
//
// The main process picks the theme by setting `nativeTheme.themeSource`, and
// Chromium then applies `@media (prefers-color-scheme: dark)` in `tokens.css`
// on its own. Renderer code that detects the theme itself would drift from
// that setting, so the theme rules ban the two ways to do it.

import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Source {
  file: string;
  text: string;
}

export interface Violation {
  file: string;
  line: number;
  message: string;
}

interface Rule {
  /**
   * Offsets in `text` where the rule is broken, each with its message. `file`
   * is the path relative to the scanned folder, with forward slashes.
   */
  find(text: string, file: string): { offset: number; message: string }[];
}

/** The one subfolder of the scanned folder that may declare `@font-face`. */
const FONTS_FOLDER = 'assets/fonts/';

// Matches the start of a `matchMedia` call up to its opening `(`, in the forms
// `matchMedia(`, `matchMedia?.(` and `window['matchMedia'](`.
const MATCH_MEDIA_CALL = /matchMedia(?:['"`]\s*\])?\s*(?:\?\.\s*)?\(/g;

/**
 * Offset just past the `)` that closes a call whose arguments start at `start`,
 * or the end of `text` when the call never closes. Parentheses inside string
 * literals don't count, since a media query such as
 * `'(min-width: 1px) and (prefers-color-scheme: dark)'` holds its own.
 */
function callEnd(text: string, start: number): number {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (char === "'" || char === '"' || char === '`') {
      for (i++; i < text.length && text[i] !== char; i++) if (text[i] === '\\') i++;
    } else if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return i + 1;
  }
  return text.length;
}

export const RULES: readonly Rule[] = [
  {
    // ADR-0025 clause 1. Only `matchMedia` calls count, so a CSS
    // `@media (prefers-color-scheme: …)` block never matches (clause 3).
    find: (text) =>
      [...text.matchAll(MATCH_MEDIA_CALL)]
        .filter((match) =>
          text.slice(match.index, callEnd(text, match.index + match[0].length)).includes('prefers-color-scheme'),
        )
        .map((match) => ({
          offset: match.index,
          message: 'matchMedia with prefers-color-scheme; the main process owns the theme',
        })),
  },
  {
    // ADR-0025 clause 2.
    find: (text) =>
      [...text.matchAll(/\bnativeTheme\b/g)].map((match) => ({
        offset: match.index,
        message: 'nativeTheme belongs to the main process',
      })),
  },
  {
    // ADR-0024 clause 2. CSS at-rule names ignore case, so the match does too.
    find: (text, file) =>
      file.startsWith(FONTS_FOLDER)
        ? []
        : [...text.matchAll(/@font-face/gi)].map((match) => ({
            offset: match.index,
            message: `@font-face belongs in ${FONTS_FOLDER} (ADR-0024)`,
          })),
  },
];

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/**
 * Every violation in `sources`, in the order of `sources`, then by line within
 * each file. `folder` is the scanned folder the source paths sit under.
 */
export function findViolations(
  sources: readonly Source[],
  folder = '.',
  rules: readonly Rule[] = RULES,
): Violation[] {
  const violations: Violation[] = [];
  for (const { file, text } of sources) {
    const inFolder = path.relative(folder, file).split(path.sep).join('/');
    const hits = rules.flatMap((rule) => rule.find(text, inFolder)).sort((a, b) => a.offset - b.offset);
    for (const { offset, message } of hits) violations.push({ file, line: lineAt(text, offset), message });
  }
  return violations;
}

/**
 * Every file under `folder`, paths relative to the working directory. A symlink
 * to a file counts as a file. The walk doesn't follow symlinked folders.
 */
export function readSources(folder: string): Source[] {
  return readdirSync(folder, { withFileTypes: true, recursive: true })
    .map((entry) => ({ entry, file: path.join(entry.parentPath, entry.name) }))
    .filter(
      ({ entry, file }) =>
        entry.isFile() || (entry.isSymbolicLink() && statSync(file, { throwIfNoEntry: false })?.isFile() === true),
    )
    .map(({ file }) => path.relative(process.cwd(), file).split(path.sep).join('/'))
    .sort()
    .map((file) => ({ file, text: readFileSync(file, 'utf8') }));
}

function main(): void {
  const folder = process.argv[2] ?? 'src/renderer';
  const violations = findViolations(readSources(folder), folder);
  if (violations.length > 0) {
    console.error(`Renderer boundary violations under ${folder} (see ADR-0024 and ADR-0025):`);
    for (const { file, line, message } of violations) console.error(`${file}:${line}: ${message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`lint:renderer: no theme detection, and @font-face only in ${FONTS_FOLDER}, under ${folder}.`);
}

// Node resolves symlinks in the entry module's URL but not in `process.argv[1]`,
// so compare real paths. Otherwise a run through a symlink would skip main().
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
