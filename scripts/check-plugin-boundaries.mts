// Fails when the plugin protocol's own code depends on anything outside
// `protocol/` and Node's built-in modules, so plugin authors can run it without
// installing this app's packages.
//
// - Every script under `protocol/` may import only Node built-ins and files
//   under `protocol/` (ADR-0046 clause 5 for `protocol/validate.mjs` and its
//   helpers, clause 9 for `protocol/examples/`).
// - A relative import must name a `.json` file or a script with an extension
//   the check reads, so every script a protocol file can load gets checked.
// - Under `protocol/examples/` the rules are tighter, so the example plugin can
//   echo the last segment of its `--repo` path but can't read that folder or
//   start a process. It may import only the built-ins in EXAMPLE_BUILTINS, and
//   load only `.json` data or scripts under `protocol/examples/`. It may not
//   touch the names in EXAMPLE_BANNED_NAMES, which reach other built-ins or
//   run strings as code.
// - `protocol/plugin-check` counts as a script. So does any other file under
//   `protocol/`, except `.json` data, whose `#!` line names node.
// - A symlink anywhere under `protocol/` is reported, because the check would
//   otherwise read one file and Node would load another. So is any file under
//   `protocol/` with a `#!` line that doesn't name node.
// - No file under `src/` holds a copy of a schema (ADR-0046 clause 6): no
//   `.json` file with a top-level `$schema` key, and no object literal with a
//   `$schema` property in a TypeScript file.
// - Only the files in RUNNER_IMPORTERS import `src/main/plugins/runner.ts`, the
//   one module that spawns a plugin, and no file under `src/renderer/` or
//   `src/preload/` imports anything under `src/main/plugins/` (ADR-0047
//   clause 9). This rule reads every script in the repo except under
//   `node_modules` and `.git` at any depth and `dist`, `out` and `coverage` at
//   the root. It follows relative and absolute module paths only, since the
//   project has no path aliases.
// - No file under `src/renderer/` or `src/preload/` reaches `src/main/plugins/`
//   through a chain of imports between the repo's scripts, such as
//   `src/renderer/a.ts` importing `src/shared/b.ts`, which imports the runner
//   (ADR-0047 clause 9). The report names the import line in the starting file
//   and the chain of files. The walk skips package imports.
//
// Usage: tsx scripts/check-plugin-boundaries.mts [repo root]   (default: the working directory)
//
// The check parses each file with the TypeScript compiler. It reads static
// imports, `export … from`, `import x = require()`, `import()` types and calls,
// and calls to `require` or to any property named `require`, such as
// `module.require()`. Comments and
// other string literals never count. It reports, as a module it can't verify,
// an `import()` or `require()` whose argument isn't a string literal and any
// other use of `require`, such as `require.resolve` or passing `require`
// along. The check catches mistakes in this repo's own code. It is not a
// sandbox: code built to hide what it loads, such as `process[name]`, gets past it.

import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export interface ImportRef {
  line: number;
  /** The module name as written, or null when it isn't a string literal. */
  specifier: string | null;
}

export interface NameRef {
  line: number;
  name: string;
}

export interface Violation {
  file: string;
  line: number;
  specifier: string | null;
  reason: string;
}

/** A file under `protocol/` that the check refuses without parsing it. */
export interface FileProblem {
  file: string;
  reason: string;
}

export const VALIDATOR = 'protocol/validate.mjs';
export const EXAMPLES_FOLDER = 'protocol/examples';
export const PLUGIN_CHECK = 'protocol/plugin-check';
export const SOURCE_FOLDER = 'src';
const SCRIPT_FILE = /\.(?:[mc]?[jt]s|[jt]sx)$/;
const SOURCE_SCRIPT = /\.(?:[mc]?ts|tsx)$/;
const NODE_SHEBANG = /^#!.*\bnode/;

/** The only built-ins, without `node:`, that a file under `protocol/examples/` may import. */
const EXAMPLE_BUILTINS = new Set(['path', 'process', 'url', 'util']);

/**
 * Property names that load a built-in or native code without an import
 * (`process.getBuiltinModule`, `process.binding`, `process._linkedBinding`,
 * `process.dlopen`, `Module._load`), and globals that run a string as code.
 * Matched on any object, so an alias of `process` is caught too.
 */
const EXAMPLE_BANNED_NAMES = new Set(['getBuiltinModule', 'binding', '_linkedBinding', 'dlopen', '_load', 'eval', 'Function']);

function scriptKind(fileName: string): ts.ScriptKind {
  if (fileName.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (fileName.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return /\.[mc]?ts$/.test(fileName) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
}

/** True when `node` is the name in `a.name`, `{ name: … }` or a class or interface member. */
function isMemberName(node: ts.Identifier): boolean {
  const { parent } = node;
  return (
    (ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent)) &&
    parent.name === node
  );
}

/**
 * The modules `sourceText` imports, and each use of a name in
 * EXAMPLE_BANNED_NAMES as a variable, as `a.name` or as `a['name']`, each in
 * source order. Object keys and class or interface member names don't count.
 */
export function parseFile(fileName: string, sourceText: string): { imports: ImportRef[]; names: NameRef[] } {
  const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, scriptKind(fileName));
  const imports: ImportRef[] = [];
  const names: NameRef[] = [];
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const add = (node: ts.Node, module: ts.Node | undefined): void => {
    imports.push({ line: lineOf(node), specifier: module && ts.isStringLiteralLike(module) ? module.text : null });
  };
  // `ref` is `require`, `a.require` or `a['require']`. A call records its
  // argument; any other use records a module the check can't name.
  const addRequire = (ref: ts.Node): void => {
    const { parent } = ref;
    if (ts.isCallExpression(parent) && parent.expression === ref) add(parent, parent.arguments[0]);
    else add(ref, undefined);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) add(node, node.moduleSpecifier);
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier) add(node, node.moduleSpecifier);
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node, node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node)) {
      add(node, ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node, node.arguments[0]);
    } else if (ts.isIdentifier(node)) {
      const isAccessName = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
      // A key such as `{ binding: 1 }` or a class member name reaches nothing.
      if (!isAccessName && isMemberName(node)) return;
      if (node.text === 'require') addRequire(isAccessName ? node.parent : node);
      else if (EXAMPLE_BANNED_NAMES.has(node.text)) names.push({ line: lineOf(node), name: node.text });
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      const name = node.argumentExpression.text;
      if (name === 'require') addRequire(node);
      else if (EXAMPLE_BANNED_NAMES.has(name)) names.push({ line: lineOf(node), name });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { imports, names };
}

/** Every module `sourceText` imports, in source order. */
export function collectImports(fileName: string, sourceText: string): ImportRef[] {
  return parseFile(fileName, sourceText).imports;
}

/** True when `child` is `parent` or sits below it. */
function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

const isRelative = (specifier: string): boolean => /^\.\.?(?:\/|$)/.test(specifier);

/**
 * The boundary violations in one file under `protocol/`. `absPath` is the
 * file's absolute path and `repoRoot` the absolute path of the repo it sits in.
 */
export function checkFile(absPath: string, sourceText: string, repoRoot: string): Violation[] {
  const protocolDir = path.join(repoRoot, 'protocol');
  const examplesDir = path.join(repoRoot, EXAMPLES_FOLDER);
  const inExamples = isInside(examplesDir, absPath);
  const clause = inExamples ? 'ADR-0046 clause 9' : 'ADR-0046 clause 5';
  const violations: Violation[] = [];
  const { imports, names } = parseFile(absPath, sourceText);
  for (const { line, specifier } of imports) {
    const report = (reason: string): void => {
      violations.push({ file: absPath, line, specifier, reason });
    };
    if (specifier === null) {
      report(`non-literal module name the check can't verify (${clause})`);
    } else if (isRelative(specifier)) {
      const target = path.resolve(path.dirname(absPath), specifier);
      const isJson = target.endsWith('.json');
      if (!isInside(protocolDir, target)) {
        report(`resolves outside protocol/ (${clause})`);
      } else if (!isJson && !SCRIPT_FILE.test(target)) {
        report(`names neither a .json file nor a script the check reads (${clause})`);
      } else if (inExamples && !isJson && !isInside(examplesDir, target)) {
        report(`the example plugin may load scripts only from protocol/examples/ (${clause})`);
      }
    } else if (!isBuiltin(specifier)) {
      report(`not a Node built-in or a file under protocol/ (${clause})`);
    } else if (inExamples && !EXAMPLE_BUILTINS.has(specifier.replace(/^node:/, ''))) {
      report(`the example plugin may import only the path, process, url and util built-ins (${clause})`);
    }
  }
  if (inExamples) {
    for (const { line, name } of names) {
      violations.push({
        file: absPath,
        line,
        specifier: name,
        reason: `uses ${name}, which can load a module or run code the check can't see (${clause})`,
      });
    }
  }
  return violations.sort((a, b) => a.line - b.line);
}

/**
 * The files the check covers under `repoRoot`, as sorted absolute paths: every
 * script under `protocol/`, `protocol/plugin-check` even without a `#!` line,
 * and each other file except `.json` data whose `#!` line names node.
 * `problems` lists the symlinks under `protocol/` and the files there whose
 * `#!` line names another program.
 */
export function listFiles(repoRoot: string): { files: string[]; problems: FileProblem[] } {
  const files: string[] = [];
  const problems: FileProblem[] = [];
  const protocolDir = path.join(repoRoot, 'protocol');
  const examplesDir = path.join(repoRoot, EXAMPLES_FOLDER);
  const pluginCheck = path.join(repoRoot, PLUGIN_CHECK);
  if (!existsSync(protocolDir)) return { files, problems };
  // readdirSync's own `recursive` option descends into symlinked folders, so walk by hand.
  const entries = readdirSync(protocolDir, { withFileTypes: true });
  for (let entry = entries.shift(); entry; entry = entries.shift()) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) {
      problems.push({ file, reason: 'is a symlink, so Node could load a file the check never read (ADR-0046 clauses 5 and 9)' });
    } else if (entry.isDirectory()) {
      entries.push(...readdirSync(file, { withFileTypes: true }));
    } else if (!entry.isFile()) {
      continue;
    } else if (SCRIPT_FILE.test(entry.name) || file === pluginCheck) {
      files.push(file);
    } else if (!entry.name.endsWith('.json')) {
      const firstLine = readFileSync(file, 'utf8').split('\n', 1)[0] ?? '';
      if (NODE_SHEBANG.test(firstLine)) files.push(file);
      else if (firstLine.startsWith('#!')) {
        const clause = isInside(examplesDir, file) ? 'ADR-0046 clause 9' : 'ADR-0046 clause 5';
        problems.push({ file, reason: `runs a program other than node, which the check can't read (${clause})` });
      }
    }
  }
  problems.sort((a, b) => a.file.localeCompare(b.file));
  return { files: files.sort(), problems };
}

/**
 * The `.json` and TypeScript files under `src/`, as sorted absolute paths.
 * Skips `node_modules` at any depth and doesn't follow symlinks.
 */
export function listSourceFiles(repoRoot: string): string[] {
  const sourceDir = path.join(repoRoot, SOURCE_FOLDER);
  if (!existsSync(sourceDir)) return [];
  const files: string[] = [];
  const entries = readdirSync(sourceDir, { withFileTypes: true });
  for (let entry = entries.shift(); entry; entry = entries.shift()) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') entries.push(...readdirSync(file, { withFileTypes: true }));
    } else if (entry.isFile() && (entry.name.endsWith('.json') || SOURCE_SCRIPT.test(entry.name))) {
      files.push(file);
    }
  }
  return files.sort();
}

/** The key an object literal member sets, when the code spells it out. Spreads and other computed keys give undefined. */
function propertyKey(member: ts.ObjectLiteralElementLike): string | undefined {
  if (ts.isSpreadAssignment(member)) return undefined;
  const { name } = member;
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text;
  return undefined;
}

/**
 * Each schema copy in one file under `src/`: a top-level `$schema` key in a
 * `.json` file, or a `$schema` member in any object literal in a TypeScript
 * file. A `$schema` in a type or in a nested JSON object doesn't count.
 */
export function checkSourceFile(absPath: string, sourceText: string): Violation[] {
  const violations: Violation[] = [];
  const reason = 'copies a schema; load it from protocol/schemas/ instead (ADR-0046 clause 6)';
  const scan = (source: ts.SourceFile, literal: ts.ObjectLiteralExpression): void => {
    for (const member of literal.properties) {
      if (propertyKey(member) !== '$schema') continue;
      const line = source.getLineAndCharacterOfPosition(member.getStart(source)).line + 1;
      violations.push({ file: absPath, line, specifier: '$schema', reason });
    }
  };
  if (absPath.endsWith('.json')) {
    const source = ts.parseJsonText(absPath, sourceText);
    const top = source.statements[0]?.expression;
    if (top && ts.isObjectLiteralExpression(top)) scan(source, top);
    return violations;
  }
  const source = ts.createSourceFile(absPath, sourceText, ts.ScriptTarget.Latest, true, scriptKind(absPath));
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) scan(source, node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

/** The module that spawns plugins (ADR-0047 clause 9). */
export const RUNNER = 'src/main/plugins/runner.ts';
const PLUGINS_FOLDER = 'src/main/plugins';

/** The only files that may import RUNNER. */
export const RUNNER_IMPORTERS = new Set([
  'src/main/scan/orchestrator.ts',
  'src/main/plugins/registry.ts',
  'src/main/plugins/pluginIpc.ts',
  'test/unit/pluginRunner.test.ts',
]);

const SKIPPED_DIRS = new Set(['node_modules', '.git']);
const SKIPPED_ROOT_DIRS = new Set(['dist', 'out', 'coverage']);

/**
 * Every script under `repoRoot`, as sorted absolute paths. Skips
 * `node_modules` and `.git` at any depth, `dist`, `out` and `coverage` at the
 * root, and doesn't follow symlinks.
 */
export function listCodeFiles(repoRoot: string): string[] {
  const files: string[] = [];
  const entries = readdirSync(repoRoot, { withFileTypes: true });
  for (let entry = entries.shift(); entry; entry = entries.shift()) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isDirectory()) {
      const atRoot = entry.parentPath === repoRoot;
      if (!SKIPPED_DIRS.has(entry.name) && !(atRoot && SKIPPED_ROOT_DIRS.has(entry.name))) {
        entries.push(...readdirSync(file, { withFileTypes: true }));
      }
    } else if (entry.isFile() && SCRIPT_FILE.test(entry.name)) {
      files.push(file);
    }
  }
  return files.sort();
}

/**
 * The repo-relative path, without a script extension and in lower case, that
 * `specifier` names from `importer`, or null for a bare package name. Lower
 * case because the macOS file system ignores case.
 */
function importTarget(importer: string, specifier: string): string | null {
  let target: string;
  if (isRelative(specifier)) target = path.posix.join(path.posix.dirname(importer), specifier);
  else if (specifier.startsWith('/')) target = specifier;
  else return null;
  return path.posix.normalize(target).replace(SCRIPT_FILE, '').replace(/\/$/, '').toLowerCase();
}

/**
 * The runner import violations in one file. `file` is the importer's path
 * relative to the repo root, with `/` separators. An absolute module path is
 * read as relative to `repoRoot`, which the caller passes as a `/`-separated
 * absolute path.
 */
export function checkRunnerImports(file: string, sourceText: string, repoRoot: string): Violation[] {
  const runner = RUNNER.replace(SCRIPT_FILE, '').toLowerCase();
  const importers = [...RUNNER_IMPORTERS];
  const allowed = `${importers.slice(0, -1).join(', ')} or ${importers.at(-1)}`;
  const pluginsFolder = PLUGINS_FOLDER.toLowerCase();
  const root = repoRoot.toLowerCase();
  const inUi = file.startsWith('src/renderer/') || file.startsWith('src/preload/');
  const violations: Violation[] = [];
  for (const { line, specifier } of collectImports(file, sourceText)) {
    if (specifier === null) continue;
    let target = importTarget(file, specifier);
    if (target === null) continue;
    if (target.startsWith('/')) {
      const relative = path.posix.relative(root, target);
      if (relative.startsWith('..')) continue;
      target = relative;
    }
    const report = (reason: string): void => {
      violations.push({ file, line, specifier, reason });
    };
    if (inUi && (target === pluginsFolder || target.startsWith(`${pluginsFolder}/`))) {
      report('a renderer or preload file imports from src/main/plugins/ (ADR-0047 clause 9)');
    } else if ((target === runner || target === `${runner}/index`) && !RUNNER_IMPORTERS.has(file)) {
      report(`imports ${RUNNER}, which only ${allowed} may import (ADR-0047 clause 9)`);
    }
  }
  return violations;
}

/** The extensions the transitive rule tries, in order, on a module path that names no existing file. */
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

const isUiFile = (file: string): boolean => file.startsWith('src/renderer/') || file.startsWith('src/preload/');

/**
 * The renderer and preload files that reach `src/main/plugins/` through at
 * least one other file. `files` maps each script's repo-relative,
 * `/`-separated path to its text. `repoRoot` is the `/`-separated absolute
 * path that an absolute module path is read against.
 *
 * The walk follows every import form `parseFile` reads, type-only ones too,
 * and only relative and absolute module paths. A path that names no file in
 * `files` is tried with each of RESOLVE_EXTENSIONS, then as a folder's
 * `index` file, and for a `.js`-style path, with its extension swapped. A path
 * under `src/main/plugins/` counts as reached even when no such file exists.
 * Each violation names the import line in the starting file and the shortest
 * chain of files from there. A direct import of `src/main/plugins/` is left to
 * `checkRunnerImports`.
 */
export function checkTransitivePluginImports(files: ReadonlyMap<string, string>, repoRoot: string): Violation[] {
  const pluginsFolder = PLUGINS_FOLDER.toLowerCase();
  const root = repoRoot.toLowerCase();
  // The macOS file system ignores case, so lookups do too.
  const byLowerCase = new Map([...files.keys()].map((file) => [file.toLowerCase(), file]));
  const isPluginPath = (lower: string): boolean => lower === pluginsFolder || lower.startsWith(`${pluginsFolder}/`);

  /** The node an import reaches: a file in `files`, a missing path under src/main/plugins/, or null. */
  const resolve = (importer: string, specifier: string): string | null => {
    let target: string;
    if (isRelative(specifier)) target = path.posix.join(path.posix.dirname(importer), specifier);
    else if (specifier.startsWith('/')) {
      target = path.posix.relative(root, path.posix.normalize(specifier).toLowerCase());
      if (target.startsWith('..')) return null;
    } else return null;
    const base = path.posix.normalize(target).replace(/\/$/, '').toLowerCase();
    const stripped = base.replace(SCRIPT_FILE, '');
    const candidates = [
      base,
      ...RESOLVE_EXTENSIONS.map((extension) => base + extension),
      ...RESOLVE_EXTENSIONS.map((extension) => `${base}/index${extension}`),
      ...RESOLVE_EXTENSIONS.map((extension) => stripped + extension),
    ];
    for (const candidate of candidates) {
      const found = byLowerCase.get(candidate);
      if (found !== undefined) return found;
    }
    return isPluginPath(base) ? base : null;
  };

  // Each file's imports, resolved once.
  const edges = new Map<string, { line: number; specifier: string; target: string }[]>();
  for (const [file, text] of files) {
    const list: { line: number; specifier: string; target: string }[] = [];
    for (const { line, specifier } of collectImports(file, text)) {
      if (specifier === null) continue;
      const target = resolve(file, specifier);
      if (target !== null) list.push({ line, specifier, target });
    }
    edges.set(file, list);
  }

  // Breadth-first from every plugin path, backwards along the imports, gives
  // each file its import distance to src/main/plugins/. Cycles end because
  // each file gets a distance once.
  const importers = new Map<string, string[]>();
  for (const [file, list] of edges) {
    for (const { target } of list) {
      const known = importers.get(target);
      if (known === undefined) importers.set(target, [file]);
      else known.push(file);
    }
  }
  const distance = new Map<string, number>();
  const queue: string[] = [];
  for (const node of new Set([...files.keys(), ...importers.keys()])) {
    if (isPluginPath(node.toLowerCase())) {
      distance.set(node, 0);
      queue.push(node);
    }
  }
  for (let index = 0; index < queue.length; index += 1) {
    const node = queue[index]!;
    for (const importer of importers.get(node) ?? []) {
      if (distance.has(importer)) continue;
      distance.set(importer, distance.get(node)! + 1);
      queue.push(importer);
    }
  }

  const violations: Violation[] = [];
  for (const [file, list] of edges) {
    if (!isUiFile(file)) continue;
    for (const { line, specifier, target } of list) {
      const steps = distance.get(target);
      if (steps === undefined || steps === 0) continue;
      const chain = [file, target];
      for (let node = target; distance.get(node)! > 0; ) {
        const next = edges.get(node)!.find((edge) => distance.get(edge.target) === distance.get(node)! - 1)!.target;
        chain.push(next);
        node = next;
      }
      violations.push({
        file,
        line,
        specifier,
        reason: `reaches src/main/plugins/ through ${chain.join(' -> ')} (ADR-0047 clause 9)`,
      });
    }
  }
  return violations;
}

function main(): void {
  const repoRoot = path.resolve(process.argv[2] ?? '.');
  const { files, problems } = listFiles(repoRoot);
  const sourceFiles = listSourceFiles(repoRoot);
  const shown = (file: string): string => path.relative(repoRoot, file).split(path.sep).join('/');
  const codeFiles = listCodeFiles(repoRoot);
  const posixRoot = repoRoot.split(path.sep).join('/');
  const codeTexts = new Map(codeFiles.map((file) => [shown(file), readFileSync(file, 'utf8')]));
  const violations = [
    ...files.flatMap((file) => checkFile(file, readFileSync(file, 'utf8'), repoRoot)),
    ...sourceFiles.flatMap((file) => checkSourceFile(file, readFileSync(file, 'utf8'))),
    ...[...codeTexts].flatMap(([file, text]) =>
      checkRunnerImports(file, text, posixRoot).map((violation) => ({ ...violation, file: path.join(repoRoot, file) })),
    ),
    ...checkTransitivePluginImports(codeTexts, posixRoot).map((violation) => ({
      ...violation,
      file: path.join(repoRoot, violation.file),
    })),
  ];
  if (violations.length > 0 || problems.length > 0) {
    console.error('Plugin boundary violations (see ADR-0046 clauses 5, 6 and 9, and ADR-0047 clause 9):');
    for (const { file, reason } of problems) console.error(`${shown(file)} ${reason}`);
    for (const { file, line, specifier, reason } of violations) {
      console.error(`${shown(file)}:${line} ${specifier ?? '<non-literal>'} ${reason}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(
    `lint:plugins: ${files.length} file(s) under protocol/ import only Node built-ins and protocol/ files, and the example plugin only the path, process, url and util built-ins. ${sourceFiles.length} file(s) under src/ hold no schema copy. ${codeFiles.length} script(s) respect the plugin runner import rule, and no renderer or preload file reaches src/main/plugins/ through other files.`,
  );
}

// Node resolves symlinks in the entry module's URL but not in `process.argv[1]`,
// so compare real paths. Otherwise a run through a symlink would skip main().
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
