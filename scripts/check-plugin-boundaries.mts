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
// - A symlink anywhere under `protocol/` is reported, because the check would
//   otherwise read one file and Node would load another. So is an extensionless
//   file under `protocol/examples/` whose `#!` line doesn't name node.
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
const SCRIPT_FILE = /\.(?:[mc]?[jt]s|[jt]sx)$/;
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
 * script under `protocol/`, and each extensionless file under
 * `protocol/examples/` whose `#!` line names node. `problems` lists the
 * symlinks under `protocol/` and the other `#!` files under `protocol/examples/`.
 */
export function listFiles(repoRoot: string): { files: string[]; problems: FileProblem[] } {
  const files: string[] = [];
  const problems: FileProblem[] = [];
  const protocolDir = path.join(repoRoot, 'protocol');
  const examplesDir = path.join(repoRoot, EXAMPLES_FOLDER);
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
    } else if (SCRIPT_FILE.test(entry.name)) {
      files.push(file);
    } else if (!path.extname(entry.name) && isInside(examplesDir, file)) {
      const firstLine = readFileSync(file, 'utf8').split('\n', 1)[0] ?? '';
      if (NODE_SHEBANG.test(firstLine)) files.push(file);
      else if (firstLine.startsWith('#!')) {
        problems.push({ file, reason: 'runs a program other than node, which the check can\'t read (ADR-0046 clause 9)' });
      }
    }
  }
  problems.sort((a, b) => a.file.localeCompare(b.file));
  return { files: files.sort(), problems };
}

function main(): void {
  const repoRoot = path.resolve(process.argv[2] ?? '.');
  const { files, problems } = listFiles(repoRoot);
  const violations = files.flatMap((file) => checkFile(file, readFileSync(file, 'utf8'), repoRoot));
  const shown = (file: string): string => path.relative(repoRoot, file).split(path.sep).join('/');
  if (violations.length > 0 || problems.length > 0) {
    console.error('Plugin boundary violations (see ADR-0046 clauses 5 and 9):');
    for (const { file, reason } of problems) console.error(`${shown(file)} ${reason}`);
    for (const { file, line, specifier, reason } of violations) {
      console.error(`${shown(file)}:${line} ${specifier ?? '<non-literal>'} ${reason}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(
    `lint:plugins: ${files.length} file(s) under protocol/ import only Node built-ins and protocol/ files, and the example plugin only the path, process, url and util built-ins.`,
  );
}

// Node resolves symlinks in the entry module's URL but not in `process.argv[1]`,
// so compare real paths. Otherwise a run through a symlink would skip main().
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
