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
//   run strings as code. The one exception is EXAMPLE_JOB_STATE, the example
//   plugin's job-state store, which may also import `fs` and `os` (ADR-0055
//   clause 9). It still may not import `child_process`.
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
// - No file under `src/`, test files included, uses `process.kill`, and no such
//   file other than `src/main/plugins/runner.ts` calls `.kill(` (ADR-0057 clause 4).
// - Only the files in JOB_CALL_IMPORTERS import the runner's `runJobCall`, the
//   export that spawns a job verb, by name or by loading the whole runner
//   module, such as with `import * as` or `require` (ADR-0057 clause 2).
// - No non-test file under `src/main/plugins/` other than those in TIMER_FILES
//   uses `setTimeout` or `setInterval` or imports `timers`, so no timer starts
//   a plugin call outside the job poller (ADR-0057 clause 8, ADR-0047 clause 13).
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
 * The example plugin's job-state store, the one file under `protocol/examples/`
 * that keeps state between calls, so it may also read and write files.
 */
export const EXAMPLE_JOB_STATE = 'protocol/examples/example-plugin/jobState.mjs';
const JOB_STATE_BUILTINS = new Set([...EXAMPLE_BUILTINS, 'fs', 'os']);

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
  const isJobState = absPath === path.join(repoRoot, EXAMPLE_JOB_STATE);
  const builtins = isJobState ? JOB_STATE_BUILTINS : EXAMPLE_BUILTINS;
  const builtinNames = isJobState ? 'path, process, url, util, fs and os' : 'path, process, url and util';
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
    } else if (inExamples && !builtins.has(specifier.replace(/^node:/, ''))) {
      report(`the example plugin may import only the ${builtinNames} built-ins in this file (${clause})`);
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
  'src/main/plugins/jobPool.ts',
  'test/unit/jobPool.test.ts',
]);

/** The runner's export that spawns a job verb (ADR-0057 clause 2). */
export const JOB_CALL = 'runJobCall';

/** The only files that may import JOB_CALL, or load all of RUNNER in a way that includes it. */
export const JOB_CALL_IMPORTERS = new Set([
  'src/main/plugins/jobPool.ts',
  'test/unit/jobPool.test.ts',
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
 * Like importTarget, but an absolute module path comes back relative to
 * `root`, the lower-case repo root, and one outside it gives null.
 */
function repoTarget(importer: string, specifier: string, root: string): string | null {
  const target = importTarget(importer, specifier);
  if (target === null || !target.startsWith('/')) return target;
  const relative = path.posix.relative(root, target);
  return relative.startsWith('..') ? null : relative;
}

const RUNNER_TARGET = RUNNER.replace(SCRIPT_FILE, '').toLowerCase();
const isRunnerTarget = (target: string | null): boolean => target === RUNNER_TARGET || target === `${RUNNER_TARGET}/index`;

const listNames = (names: Iterable<string>): string => {
  const list = [...names];
  return `${list.slice(0, -1).join(', ')} or ${list.at(-1)}`;
};

/**
 * The runner import violations in one file. `file` is the importer's path
 * relative to the repo root, with `/` separators. An absolute module path is
 * read as relative to `repoRoot`, which the caller passes as a `/`-separated
 * absolute path.
 */
export function checkRunnerImports(file: string, sourceText: string, repoRoot: string): Violation[] {
  const allowed = listNames(RUNNER_IMPORTERS);
  const pluginsFolder = PLUGINS_FOLDER.toLowerCase();
  const root = repoRoot.toLowerCase();
  const inUi = file.startsWith('src/renderer/') || file.startsWith('src/preload/');
  const violations: Violation[] = [];
  for (const { line, specifier } of collectImports(file, sourceText)) {
    if (specifier === null) continue;
    const target = repoTarget(file, specifier, root);
    if (target === null) continue;
    const report = (reason: string): void => {
      violations.push({ file, line, specifier, reason });
    };
    if (inUi && (target === pluginsFolder || target.startsWith(`${pluginsFolder}/`))) {
      report('a renderer or preload file imports from src/main/plugins/ (ADR-0047 clause 9)');
    } else if (isRunnerTarget(target) && !RUNNER_IMPORTERS.has(file)) {
      report(`imports ${RUNNER}, which only ${allowed} may import (ADR-0047 clause 9)`);
    }
  }
  return violations;
}

/**
 * The job-call import violations in one file (ADR-0057 clause 2). Arguments
 * are as for `checkRunnerImports`. Files in JOB_CALL_IMPORTERS pass. Any
 * other file fails when it imports or re-exports JOB_CALL (`runJobCall`) by
 * name, type-only forms included, or loads the whole runner module in a way
 * that would include it: `import * as`, `export *`, `export * as`, `import x
 * = require()`, `import()` or a call to `require` or to any property named
 * `require`. A module path counts when it resolves to RUNNER with or without
 * an extension, or to its folder's `index`. Other imports of the runner are
 * left to `checkRunnerImports`.
 */
export function checkJobCallImports(file: string, sourceText: string, repoRoot: string): Violation[] {
  if (JOB_CALL_IMPORTERS.has(file)) return [];
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, scriptKind(file));
  const root = repoRoot.toLowerCase();
  const allowed = listNames(JOB_CALL_IMPORTERS);
  const violations: Violation[] = [];
  const runnerSpecifier = (module: ts.Node | undefined): string | undefined =>
    module && ts.isStringLiteralLike(module) && isRunnerTarget(repoTarget(file, module.text, root)) ? module.text : undefined;
  const report = (node: ts.Node, specifier: string, wholeModule: boolean): void => {
    const what = wholeModule ? `loads all of ${RUNNER}, ${JOB_CALL} included` : `imports ${JOB_CALL} from ${RUNNER}`;
    violations.push({
      file,
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      specifier,
      reason: `${what}, which only ${allowed} may do (ADR-0057 clause 2)`,
    });
  };
  const namesJobCall = (elements: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[]): boolean =>
    elements.some((element) => (element.propertyName ?? element.name).text === JOB_CALL);
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const specifier = runnerSpecifier(node.moduleSpecifier);
      const bindings = node.importClause?.namedBindings;
      if (specifier !== undefined && bindings) {
        if (ts.isNamespaceImport(bindings)) report(node, specifier, true);
        else if (namesJobCall(bindings.elements)) report(node, specifier, false);
      }
    } else if (ts.isExportDeclaration(node)) {
      const specifier = runnerSpecifier(node.moduleSpecifier);
      const clause = node.exportClause;
      if (specifier !== undefined) {
        if (!clause || ts.isNamespaceExport(clause)) report(node, specifier, true);
        else if (namesJobCall(clause.elements)) report(node, specifier, false);
      }
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const specifier = runnerSpecifier(node.moduleReference.expression);
      if (specifier !== undefined) report(node, specifier, true);
    } else if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      const loads =
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === 'require') ||
        accessedName(callee) === 'require';
      const specifier = loads ? runnerSpecifier(node.arguments[0]) : undefined;
      if (specifier !== undefined) report(node, specifier, true);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

/** The files under `src/main/plugins/` that may call `setTimeout` or `setInterval` (ADR-0057 clause 8). */
export const TIMER_FILES = new Set(['src/main/plugins/jobPoller.ts', 'src/main/plugins/runner.ts', 'src/main/plugins/shellEnv.ts']);

const TIMER_NAMES = new Set(['setTimeout', 'setInterval']);
const TIMER_MODULES = new Set(['timers', 'node:timers', 'timers/promises', 'node:timers/promises']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'global']);
const isTestFile = (file: string): boolean => /\.(?:test|spec)\.[^/]+$/.test(file) || file.includes('/__tests__/');

/** True when the timer rule reads `file`, a repo-relative path with `/` separators. */
export function isTimerChecked(file: string): boolean {
  return file.startsWith(`${PLUGINS_FOLDER}/`) && SOURCE_SCRIPT.test(file) && !isTestFile(file) && !TIMER_FILES.has(file);
}

/**
 * The timer uses in one file under `src/main/plugins/` (ADR-0057 clause 8,
 * ADR-0047 clause 13). Returns nothing for a file `isTimerChecked` skips: a
 * test file, a file in TIMER_FILES or a file outside the folder.
 *
 * It reports `setTimeout` or `setInterval` used as a value anywhere outside a
 * type, whether called, aliased or passed along; the same names read from
 * `globalThis` or `global` with `.` or `['…']`; and any import, re-export or
 * `require` of `timers`, `timers/promises` or their `node:` forms. Only parsed
 * code counts, so comments and strings never do. A name declared in the file
 * that shadows a timer is reported too.
 */
export function checkPluginTimers(file: string, sourceText: string): Violation[] {
  if (!isTimerChecked(file)) return [];
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, scriptKind(file));
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const exempt = listNames(TIMER_FILES);
  const violations: Violation[] = [];
  const report = (line: number, specifier: string, what: string): void => {
    violations.push({
      file,
      line,
      specifier,
      reason: `${what}; under src/main/plugins/ only ${exempt} may use timers (ADR-0057 clause 8, ADR-0047 clause 13)`,
    });
  };
  for (const { line, specifier } of parseFile(file, sourceText).imports) {
    if (specifier !== null && TIMER_MODULES.has(specifier)) report(line, specifier, `imports ${specifier}`);
  }
  const visit = (node: ts.Node): void => {
    // `typeof setTimeout` in a type starts no timer.
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node) && TIMER_NAMES.has(node.text)) {
      const { parent } = node;
      // The import itself is reported above, by module name.
      const inImport = ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent);
      if (!inImport && !isMemberName(node)) report(lineOf(node), node.text, `uses ${node.text}`);
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const name = accessedName(node);
      const owner = unwrap(node.expression);
      if (name !== undefined && TIMER_NAMES.has(name) && ts.isIdentifier(owner) && GLOBAL_OBJECTS.has(owner.text)) {
        report(lineOf(node), `${owner.text}.${name}`, `uses ${owner.text}.${name}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations.sort((a, b) => a.line - b.line);
}

const isAssignment = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;

const PROCESS_MODULES = new Set(['process', 'node:process']);

/** `node` without the parentheses, `!` and `as` casts around it. */
function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/** The property name that `a.name` or `a['name']` reads, or undefined for any other node. */
function accessedName(node: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
  return undefined;
}

/**
 * The `process.kill` references and `.kill(` calls in one file under `src/`
 * (ADR-0057 clause 4). `file` is the path relative to the repo root, with `/`
 * separators.
 *
 * A `process.kill` reference is `kill` read by `.kill` or `['kill']` from the
 * process object; a `kill` destructured from it in a declaration or an
 * assignment; or a `kill` imported from `process` or `node:process`. The
 * process object is `process`, `globalThis.process`, `global.process`,
 * `require()` or awaited `import()` of `process` or `node:process`, the
 * `.default` of either, and any local name bound to one of these by an import,
 * a declaration or a plain `=` assignment.
 *
 * Any other call of a `.kill` or `['kill']` member, directly or through its
 * `.call`, `.apply` or `.bind`, counts as a `.kill(` call, except in `RUNNER`
 * (`src/main/plugins/runner.ts`). A `process.kill(...)` call is reported once,
 * as a reference. Only parsed code counts, so comments and strings never do.
 */
export function checkKillCalls(file: string, sourceText: string): Violation[] {
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, scriptKind(file));
  const lineOf = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const violations: Violation[] = [];
  const reportProcessKill = (node: ts.Node): void => {
    violations.push({ file, line: lineOf(node), specifier: 'process.kill', reason: 'no file under src/ may call process.kill (ADR-0057 clause 4)' });
  };

  // Local names that hold the process object, found before the main walk so a
  // use above its declaration still counts.
  const processNames = new Set(['process']);
  // `require('process')` or `await import('process')`, either module name.
  const isProcessModule = (node: ts.Expression): boolean => {
    let inner = unwrap(node);
    if (ts.isAwaitExpression(inner)) inner = unwrap(inner.expression);
    if (!ts.isCallExpression(inner) || inner.arguments.length !== 1) return false;
    const [argument] = inner.arguments;
    if (!ts.isStringLiteralLike(argument!) || !PROCESS_MODULES.has(argument.text)) return false;
    const callee = inner.expression;
    return callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require');
  };
  const isProcess = (node: ts.Expression): boolean => {
    const inner = unwrap(node);
    if (ts.isIdentifier(inner)) return processNames.has(inner.text);
    if (isProcessModule(inner)) return true;
    const name = accessedName(inner);
    if (name === undefined) return false;
    const owner = unwrap((inner as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression);
    if (name === 'default') return isProcessModule(owner);
    return name === 'process' && ts.isIdentifier(owner) && (owner.text === 'globalThis' || owner.text === 'global');
  };
  const reportKillProperties = (pattern: ts.ObjectBindingPattern | ts.ObjectLiteralExpression): void => {
    const keys = ts.isObjectBindingPattern(pattern)
      ? pattern.elements.map((element) => [element, element.propertyName ?? element.name] as const)
      : pattern.properties.map((property) => [property, property.name] as const);
    for (const [element, key] of keys) {
      const name = key && (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) ? key.text : undefined;
      if (name === 'kill') reportProcessKill(element);
    }
  };
  const collectAliases = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier) && PROCESS_MODULES.has(node.moduleSpecifier.text)) {
      const clause = node.importClause;
      if (clause?.name) processNames.add(clause.name.text);
      if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) processNames.add(clause.namedBindings.name.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression) &&
      PROCESS_MODULES.has(node.moduleReference.expression.text)
    ) {
      processNames.add(node.name.text);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isProcess(node.initializer)) {
      processNames.add(node.name.text);
    } else if (isAssignment(node) && ts.isIdentifier(node.left) && isProcess(node.right)) {
      processNames.add(node.left.text);
    }
    ts.forEachChild(node, collectAliases);
  };
  collectAliases(source);

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier) && PROCESS_MODULES.has(node.moduleSpecifier.text)) {
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if ((element.propertyName ?? element.name).text === 'kill') reportProcessKill(element);
        }
      }
    } else if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && isProcess(node.initializer)) {
      reportKillProperties(node.name);
    } else if (isAssignment(node) && ts.isObjectLiteralExpression(unwrap(node.left)) && isProcess(node.right)) {
      reportKillProperties(unwrap(node.left) as ts.ObjectLiteralExpression);
    } else if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && accessedName(node) === 'kill') {
      if (isProcess(node.expression)) reportProcessKill(node);
    } else if (ts.isCallExpression(node) && file !== RUNNER) {
      let callee = unwrap(node.expression);
      // `x.kill.call(x)`, `.apply` and `.bind` run `x.kill` too.
      const method = accessedName(callee);
      if (method === 'call' || method === 'apply' || method === 'bind') {
        callee = unwrap((callee as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression);
      }
      // A process.kill callee is already reported as a reference.
      const owner = (callee as Partial<ts.PropertyAccessExpression>).expression;
      if (accessedName(callee) === 'kill' && !(owner && isProcess(owner))) {
        violations.push({
          file,
          line: lineOf(node),
          specifier: '.kill(',
          reason: `only ${RUNNER} may call .kill( on a child process (ADR-0057 clause 4)`,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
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
  const killChecked = [...codeTexts].filter(([file]) => file.startsWith(`${SOURCE_FOLDER}/`) && SOURCE_SCRIPT.test(file));
  const timerChecked = [...codeTexts].filter(([file]) => isTimerChecked(file));
  const atRoot = (violation: Violation): Violation => ({ ...violation, file: path.join(repoRoot, violation.file) });
  const violations = [
    ...[...codeTexts].flatMap(([file, text]) => checkJobCallImports(file, text, posixRoot).map(atRoot)),
    ...timerChecked.flatMap(([file, text]) => checkPluginTimers(file, text).map(atRoot)),
    ...killChecked.flatMap(([file, text]) =>
      checkKillCalls(file, text).map((violation) => ({ ...violation, file: path.join(repoRoot, file) })),
    ),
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
    console.error('Plugin boundary violations (see ADR-0046 clauses 5, 6 and 9, ADR-0047 clauses 9 and 13 and ADR-0057 clauses 2, 4 and 8):');
    for (const { file, reason } of problems) console.error(`${shown(file)} ${reason}`);
    for (const { file, line, specifier, reason } of violations) {
      console.error(`${shown(file)}:${line} ${specifier ?? '<non-literal>'} ${reason}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(
    `lint:plugins: ${files.length} file(s) under protocol/ import only Node built-ins and protocol/ files, and the example plugin only the path, process, url and util built-ins. ${sourceFiles.length} file(s) under src/ hold no schema copy. ${codeFiles.length} script(s) respect the plugin runner import rule, and no renderer or preload file reaches src/main/plugins/ through other files. ${killChecked.length} file(s) under src/ never use process.kill, and only ${RUNNER} calls .kill(. Only ${listNames(JOB_CALL_IMPORTERS)} may import ${JOB_CALL}, and ${timerChecked.length} non-test file(s) under src/main/plugins/ that may not use timers use none.`,
  );
}

// Node resolves symlinks in the entry module's URL but not in `process.argv[1]`,
// so compare real paths. Otherwise a run through a symlink would skip main().
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
