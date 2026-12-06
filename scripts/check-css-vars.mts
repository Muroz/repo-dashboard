// Fails when a `var(--name)` in the renderer names a custom property that no
// stylesheet under the folder declares. The browser resolves such a reference
// to nothing, or to its fallback, and no other check notices. The rules are in
// ADR-0023, docs/flow/adr/0023-every-var-name-in-the-renderer-names-a-custom-prop.md.
//
// Usage: tsx scripts/check-css-vars.mts [folder]   (default: src/renderer)
//
// It reads `var()` references in `.css` files and in `.tsx` string literals,
// and `setProperty` names in `.ts` and `.tsx` files. Comments, and strings in
// `.css` files, are skipped.
//
// Only a `--name: value` declaration in a `.css` file declares a name. An
// `@property --name` rule does not, since ADR-0023 clause 1 asks for
// `--name: ...`. A name that code sets through `style.setProperty` still needs
// a declaration with a default value (clause 4). There is no allowlist
// (clause 5).

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Anchored after `{`, `;` or `}` so a selector or value that contains
// `--x:` does not count. Strings are blanked before this runs.
const DECLARATION = /[{;}]\s*(--[\w-]+)\s*:/g;
// Stops at the name, so `var(--x, 4px)` reports `--x` like `var(--x)`.
const VAR_REFERENCE = /var\(\s*(--[\w-]+)/g;
const SET_PROPERTY = /setProperty\(\s*['"`](--[\w-]+)/g;

export interface Source {
  file: string;
  text: string;
}

export interface Report {
  file: string;
  line: number;
  name: string;
}

// One pass, so a quote inside a comment or `/*` inside a string can't mislead it.
const CSS_COMMENT_OR_STRING = /\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'/g;

/** Blanks out each match, keeping newlines so offsets still map to lines. */
function blank(text: string, pattern: RegExp): string {
  return text.replace(pattern, (match) => match.replace(/[^\n]/g, ' '));
}

/** Blanks out each range, keeping newlines so offsets still map to lines. */
function blankRanges(text: string, ranges: readonly { start: number; end: number }[]): string {
  let out = '';
  let from = 0;
  for (const { start, end } of ranges) {
    out += text.slice(from, start) + text.slice(start, end).replace(/[^\n]/g, ' ');
    from = end;
  }
  return out + text.slice(from);
}

export interface Literal {
  start: number;
  text: string;
}

/** The contents of every '…', "…" and `…` literal in `source`; see `scanCode`. */
export function stringLiterals(source: string): Literal[] {
  return scanCode(source).literals;
}

/** `source` with its `//` and `/* *\/` comments blanked out; see `scanCode`. */
export function stripCodeComments(source: string): string {
  return blankRanges(source, scanCode(source).comments);
}

/**
 * Finds every '…', "…" and `…` literal in `source`, with the offset its
 * contents start at, and the range of every comment. A template's `${…}` parts
 * are scanned as code, so a literal nested inside one counts on its own. Regex
 * literals are not recognised; a quote inside one can throw the scan off.
 */
function scanCode(source: string): { literals: Literal[]; comments: { start: number; end: number }[] } {
  const literals: Literal[] = [];
  const comments: { start: number; end: number }[] = [];
  // One entry per open `${`: the brace depth that closes it.
  const templateStack: number[] = [];
  let depth = 0;
  let i = 0;

  const readQuoted = (quote: string): void => {
    const start = ++i;
    while (i < source.length && source[i] !== quote && source[i] !== '\n') {
      i += source[i] === '\\' ? 2 : 1;
    }
    literals.push({ start, text: source.slice(start, i) });
    i++;
  };

  // Reads template text up to the closing backtick or the next `${`.
  const readTemplate = (): void => {
    const start = i;
    while (i < source.length) {
      const char = source[i];
      if (char === '\\') {
        i += 2;
      } else if (char === '`') {
        literals.push({ start, text: source.slice(start, i) });
        i++;
        return;
      } else if (char === '$' && source[i + 1] === '{') {
        literals.push({ start, text: source.slice(start, i) });
        i += 2;
        depth++;
        templateStack.push(depth);
        return;
      } else {
        i++;
      }
    }
    literals.push({ start, text: source.slice(start, i) });
  };

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      comments.push({ start: i, end: stop });
      i = stop;
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      comments.push({ start: i, end: stop });
      i = stop;
    } else if (char === "'" || char === '"') {
      readQuoted(char);
    } else if (char === '`') {
      i++;
      readTemplate();
    } else if (char === '{') {
      depth++;
      i++;
    } else if (char === '}') {
      i++;
      if (templateStack.at(-1) === depth) {
        templateStack.pop();
        depth--;
        readTemplate();
      } else {
        depth--;
      }
    } else {
      i++;
    }
  }
  return { literals, comments };
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function matches(pattern: RegExp, text: string, offset = 0): { name: string; offset: number }[] {
  return [...text.matchAll(pattern)].map((match) => ({ name: match[1]!, offset: offset + match.index }));
}

/** Every undeclared reference in `sources`, in file then line order. */
export function findUndeclared(sources: readonly Source[]): Report[] {
  const declared = new Set<string>();
  for (const { file, text } of sources) {
    if (file.endsWith('.css')) {
      for (const { name } of matches(DECLARATION, blank(text, CSS_COMMENT_OR_STRING))) declared.add(name);
    }
  }

  const reports: Report[] = [];
  for (const { file, text } of sources) {
    const uses: { name: string; offset: number }[] = [];
    if (file.endsWith('.css')) {
      uses.push(...matches(VAR_REFERENCE, blank(text, CSS_COMMENT_OR_STRING)));
    }
    if (file.endsWith('.tsx')) {
      for (const literal of stringLiterals(text)) uses.push(...matches(VAR_REFERENCE, literal.text, literal.start));
    }
    if (file.endsWith('.ts') || file.endsWith('.tsx')) {
      uses.push(...matches(SET_PROPERTY, stripCodeComments(text)));
    }
    for (const { name, offset } of uses.sort((a, b) => a.offset - b.offset)) {
      if (!declared.has(name)) reports.push({ file, line: lineAt(text, offset), name });
    }
  }
  return reports;
}

/** The `.css`, `.ts` and `.tsx` files under `folder`, paths relative to the working directory. */
export function readSources(folder: string): Source[] {
  return readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(css|ts|tsx)$/.test(entry.name))
    .map((entry) => path.relative(process.cwd(), path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort()
    .map((file) => ({ file, text: readFileSync(file, 'utf8') }));
}

function main(): void {
  const folder = process.argv[2] ?? 'src/renderer';
  const reports = findUndeclared(readSources(folder));
  if (reports.length > 0) {
    console.error(`Undeclared custom properties under ${folder} (see ADR-0023):`);
    for (const { file, line, name } of reports) console.error(`  ${file}:${line}  ${name}`);
    process.exit(1);
  }
  console.log(`lint:vars: every var() under ${folder} names a declared custom property.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
