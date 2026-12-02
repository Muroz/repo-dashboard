// Enforces ADR-0043 clause 2: only src/main/hosts/hostCounts.ts makes network
// requests. Fails on any of these in a .ts, .tsx or .mts file under src/,
// except that module and tests:
// - a call to `fetch`, `globalThis.fetch` or `window.fetch`;
// - `.request` or `.fetch` on `net` imported from 'electron', under any local
//   name, or on `.net` of a default or namespace import of 'electron';
// - an import, re-export, `import x = require()`, `require()` or `import()` of
//   an HTTP client module (HTTP_MODULES).
//
// Usage: tsx scripts/check-network-boundaries.mts [--root <folder>]
// With no `--root` it checks this repo's src/. Paths in the output are
// relative to the root.
//
// The check parses each file with TypeScript and visits only syntax nodes, so
// a comment or a string that names a banned call never counts.

import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import ts from 'typescript';

export interface Finding {
  file: string;
  line: number;
  message: string;
}

/** The one file that may make network requests (ADR-0043 clause 2). */
export const HOST_COUNTS_MODULE = 'src/main/hosts/hostCounts.ts';

const HTTP_MODULES = new Set(['http', 'https', 'node:http', 'node:https', 'undici', 'node-fetch', 'axios']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'window']);
const NET_METHODS = new Set(['request', 'fetch']);

const SOURCE_FILE = /\.(?:tsx?|mts)$/;
const TEST_FILE = /\.test\.tsx?$/;
const TESTS_FOLDER = '__tests__';

function normalize(file: string): string {
  return file.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
}

/** True for files the check never reports: tests and the counts module. */
export function isExempt(file: string): boolean {
  const normal = normalize(file);
  return normal === HOST_COUNTS_MODULE || TEST_FILE.test(normal) || normal.split('/').includes(TESTS_FOLDER);
}

/** The owner and name of `a.b` or `a['b']`, or null for any other node. */
function member(node: ts.Node): { owner: ts.Expression; name: string } | null {
  if (ts.isPropertyAccessExpression(node)) return { owner: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return { owner: node.expression, name: node.argumentExpression.text };
  }
  return null;
}

function isIdentifierIn(node: ts.Expression, names: ReadonlySet<string>): boolean {
  return ts.isIdentifier(node) && names.has(node.text);
}

function moduleName(node: ts.Expression | undefined): string | null {
  return node && ts.isStringLiteralLike(node) ? node.text : null;
}

/**
 * Every network call in one source file. `file` is relative to the repo root;
 * a test file or `src/main/hosts/hostCounts.ts` always returns no findings.
 */
export function checkSource(file: string, text: string): Finding[] {
  if (isExempt(file)) return [];
  const normal = normalize(file);
  const kind = normal.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(normal, text, ts.ScriptTarget.Latest, true, kind);
  const findings: Finding[] = [];
  const add = (node: ts.Node, message: string): void => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    findings.push({ file: normal, line: line + 1, message: `${message}; only ${HOST_COUNTS_MODULE} makes network requests (ADR-0043)` });
  };
  const httpModule = (name: string | null, node: ts.Node): void => {
    if (name !== null && HTTP_MODULES.has(name)) add(node, `imports '${name}'`);
  };

  // Imports sit at the top level, so collect the local names first and the
  // visit below sees every use, whatever its order in the file.
  const netNames = new Set<string>();
  const electronNames = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || moduleName(statement.moduleSpecifier) !== 'electron') continue;
    const clause = statement.importClause;
    if (clause?.name) electronNames.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) electronNames.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if ((element.propertyName ?? element.name).text === 'net') netNames.add(element.name.text);
      }
    }
  }

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      httpModule(moduleName(node.moduleSpecifier), node);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      httpModule(moduleName(node.moduleReference.expression), node);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const method = member(callee);
      if (ts.isIdentifier(callee) && callee.text === 'fetch') add(node, 'calls fetch');
      if (method?.name === 'fetch' && isIdentifierIn(method.owner, GLOBAL_OBJECTS)) add(node, 'calls fetch');
      if ((ts.isIdentifier(callee) && callee.text === 'require') || callee.kind === ts.SyntaxKind.ImportKeyword) {
        httpModule(moduleName(node.arguments[0]), node);
      }
    } else {
      const access = member(node);
      if (access && NET_METHODS.has(access.name)) {
        const owner = member(access.owner);
        const onNet =
          isIdentifierIn(access.owner, netNames) ||
          (owner?.name === 'net' && isIdentifierIn(owner.owner, electronNames));
        if (onNet) add(node, `uses Electron net.${access.name}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

/**
 * Every .ts, .tsx and .mts file under `root`/src, paths relative to `root`
 * with `/` separators. Skips test files and `__tests__` folders, and doesn't
 * follow symlinked folders.
 */
export function readSources(root: string): { file: string; text: string }[] {
  const sources: { file: string; text: string }[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== TESTS_FOLDER) walk(file);
        continue;
      }
      if (!SOURCE_FILE.test(entry.name) || isExempt(file)) continue;
      const isFile =
        entry.isFile() ||
        (entry.isSymbolicLink() && statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile() === true);
      if (isFile) sources.push({ file, text: readFileSync(path.join(root, file), 'utf8') });
    }
  };
  walk('src');
  return sources.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

function main(): void {
  const { values } = parseArgs({ options: { root: { type: 'string' } } });
  const root = values.root ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const findings = readSources(root).flatMap(({ file, text }) => checkSource(file, text));
  if (findings.length > 0) {
    console.error('Network boundary violations (see ADR-0043):');
    for (const { file, line, message } of findings) console.error(`${file}:${line}: ${message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`lint:net: no network calls under src/ outside ${HOST_COUNTS_MODULE}.`);
}

function realPath(file: string): string | null {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
}

// Node resolves symlinks in the entry module's URL but not in `process.argv[1]`,
// so compare real paths. Otherwise a run through a symlink would skip main().
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) {
  main();
}
