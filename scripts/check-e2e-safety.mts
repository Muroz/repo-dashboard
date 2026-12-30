// Fails when an e2e file uses a call form that loads the machine or waits on
// wall time, so e2e cases emulate time and load instead (ADR-0061 clause 11).
// Each rule reads the parsed code, so a name in a comment or a string never
// counts.
//
// - `no-wall-time-wait`: a call of a member named `waitForTimeout`, as
//   `a.waitForTimeout()` or `a['waitForTimeout']()`.
// - `no-process-spawn`: an import, re-export, `import x = require()`,
//   `require()`, `module.require()`, `createRequire(...)()` call or `import()`
//   call of `child_process`, `worker_threads` or `cluster`, with or without
//   `node:`. An `import type`, `export type` or `import type x = require()`
//   loads nothing, so it passes. An `import { type X }` still loads the module,
//   so it fails. The fixture repo build in BUILD_FIXTURES is the one place e2e code may start a
//   process, so it may import `node:child_process` and nothing else from that
//   list.
// - `no-process-kill`: a call of `process.kill()` or `process['kill']()`.
// - `no-external-flow-tools`: a module name from the same import forms,
//   type-only ones included, that contains `flow-engine` or `dev-env`.
// - `no-busy-wait`: a `while`, `do` or `for` condition that calls `Date.now` or
//   `performance.now`, as `a.now()` or `a['now']()`, or holds `new Date`.
//
// `process`, `Date` and `performance` also count when read from `globalThis` or
// `global`. For `no-wall-time-wait`, `no-process-kill` and `no-busy-wait`,
// `f.call()` and `f.apply()` count as calls of `f`.
//
// The check catches mistakes, not hidden ones: it can't name a module passed to
// `require()` or `import()` as a variable, a `require` function held in a
// variable, a loader run through `.call()` or `.apply()`, or a member read
// through a variable.
//
// Usage: tsx scripts/check-e2e-safety.mts [e2e folder]   (default: e2e)

import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export type Rule = 'no-wall-time-wait' | 'no-process-spawn' | 'no-process-kill' | 'no-external-flow-tools' | 'no-busy-wait';

export interface Violation {
  /** The path relative to the e2e folder, with `/` separators. */
  file: string;
  line: number;
  rule: Rule;
  message: string;
}

/** The fixture repo build, relative to the e2e folder, and the one module it may import from SPAWN_MODULES. */
export const BUILD_FIXTURES = 'fixtures/buildFixtures.ts';
const BUILD_FIXTURES_MODULE = 'node:child_process';

const SPAWN_MODULES = new Set(['child_process', 'worker_threads', 'cluster']);
const FLOW_TOOLS = ['flow-engine', 'dev-env'];
const CLOCK_OWNERS = new Set(['Date', 'performance']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'global']);
const SKIPPED_DIRS = new Set(['node_modules', '.git']);

/** `node` without the parentheses, `!`, `as`, `satisfies` and `<T>` casts around it. */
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

/** The member that `a.name` or `a['name']` reads, with the object it reads from. */
function member(node: ts.Expression): { owner: ts.Expression; name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { owner: unwrap(node.expression), name: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return { owner: unwrap(node.expression), name: node.argumentExpression.text };
  }
  return undefined;
}

const matches = (text: string, names: ReadonlySet<string> | string): boolean =>
  typeof names === 'string' ? text === names : names.has(text);

const isNamed = (node: ts.Expression, names: ReadonlySet<string> | string): boolean =>
  ts.isIdentifier(node) && matches(node.text, names);

/** `name`, or `globalThis.name` or `global.name` in either member form. */
function isGlobal(node: ts.Expression, names: ReadonlySet<string> | string): boolean {
  const read = member(node);
  return isNamed(node, names) || (read !== undefined && isNamed(read.owner, GLOBAL_OBJECTS) && matches(read.name, names));
}

/** The function a call runs: `f` for `f()`, and also for `f.call()` and `f.apply()`. */
function calledFunction(call: ts.CallExpression): ts.Expression {
  const callee = unwrap(call.expression);
  const read = member(callee);
  return read && (read.name === 'call' || read.name === 'apply') ? read.owner : callee;
}

/** Whether `callee` loads a module named by its first argument: `import`, `require`, `module.require` or `createRequire(...)`. */
function isLoader(callee: ts.Expression): boolean {
  if (callee.kind === ts.SyntaxKind.ImportKeyword || isNamed(callee, 'require')) return true;
  const read = member(callee);
  if (read?.name === 'require' && isNamed(read.owner, 'module')) return true;
  if (!ts.isCallExpression(callee)) return false;
  const maker = unwrap(callee.expression);
  return isNamed(maker, 'createRequire') || member(maker)?.name === 'createRequire';
}

/** The string module name of an import form, or undefined for any other node or a non-literal name. */
function moduleName(node: ts.Node): ts.StringLiteralLike | undefined {
  let module: ts.Node | undefined;
  if (ts.isImportDeclaration(node)) module = node.moduleSpecifier;
  else if (ts.isExportDeclaration(node)) module = node.moduleSpecifier;
  else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    module = node.moduleReference.expression;
  } else if (ts.isCallExpression(node) && isLoader(unwrap(node.expression))) {
    module = node.arguments[0];
  }
  return module && ts.isStringLiteralLike(module) ? module : undefined;
}

/** Whether `node` is an `import type`, `export type` or `import type x = require()`, which loads nothing at run time. */
const isTypeOnly = (node: ts.Node): boolean =>
  (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly === true) ||
  ((ts.isExportDeclaration(node) || ts.isImportEqualsDeclaration(node)) && node.isTypeOnly);

/** A call of `Date.now` or `performance.now`, or a `new Date`, anywhere inside `condition`. */
function clockReads(condition: ts.Expression): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const read = member(calledFunction(node));
      if (read && read.name === 'now' && isGlobal(read.owner, CLOCK_OWNERS)) found.push(node);
    } else if (ts.isNewExpression(node) && isGlobal(unwrap(node.expression), 'Date')) {
      found.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(condition);
  return found;
}

/** The rule violations in one e2e file. `file` is its path relative to the e2e folder, with `/` separators. */
export function checkSource(file: string, text: string): Violation[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const violations: Violation[] = [];
  const report = (node: ts.Node, rule: Rule, message: string): void => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    violations.push({ file, line, rule, message });
  };
  const visit = (node: ts.Node): void => {
    const module = moduleName(node);
    if (module !== undefined) {
      const name = module.text;
      const bare = name.replace(/^node:/, '');
      const exempt = file === BUILD_FIXTURES && name === BUILD_FIXTURES_MODULE;
      if (SPAWN_MODULES.has(bare) && !exempt && !isTypeOnly(node)) {
        report(node, 'no-process-spawn', `imports ${name}; only ${BUILD_FIXTURES} may start a process, through ${BUILD_FIXTURES_MODULE}`);
      }
      if (FLOW_TOOLS.some((tool) => name.includes(tool))) {
        report(node, 'no-external-flow-tools', `imports ${name}; e2e cases never use flow-engine or dev-env (ADR-0061 clause 11)`);
      }
    }
    if (ts.isCallExpression(node)) {
      const called = member(calledFunction(node));
      if (called?.name === 'waitForTimeout') {
        report(node, 'no-wall-time-wait', 'waits on wall time; wait for an app state or emulate time instead');
      } else if (called?.name === 'kill' && isGlobal(called.owner, 'process')) {
        report(node, 'no-process-kill', 'calls process.kill; e2e cases never signal a process');
      }
    }
    let condition: ts.Expression | undefined;
    if (ts.isWhileStatement(node) || ts.isDoStatement(node)) condition = node.expression;
    else if (ts.isForStatement(node)) condition = node.condition;
    if (condition) {
      for (const read of clockReads(condition)) {
        report(read, 'no-busy-wait', 'a loop condition reads the clock; wait for an app state or emulate time instead');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations.sort((a, b) => a.line - b.line);
}

/** Every `.ts` file under `root`, as sorted absolute paths. Skips `node_modules` and `.git` at any depth and follows no symlink. */
export function listFiles(root: string): string[] {
  const files: string[] = [];
  const entries = readdirSync(root, { withFileTypes: true });
  for (let entry = entries.shift(); entry; entry = entries.shift()) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) entries.push(...readdirSync(file, { withFileTypes: true }));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(file);
    }
  }
  return files.sort();
}

/** The violations in every `.ts` file under `root`, the e2e folder. */
export function checkDir(root: string): Violation[] {
  return listFiles(root).flatMap((file) => checkSource(path.relative(root, file).split(path.sep).join('/'), readFileSync(file, 'utf8')));
}

function main(): void {
  const root = path.resolve(process.argv[2] ?? 'e2e');
  const files = listFiles(root);
  const violations = checkDir(root);
  const shown = (file: string): string => path.relative(process.cwd(), path.join(root, file)).split(path.sep).join('/');
  if (violations.length > 0) {
    console.error('e2e safety violations:');
    for (const { file, line, rule, message } of violations) console.error(`${shown(file)}:${line} ${rule} ${message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`lint:e2e: ${files.length} file(s) under ${shown('') || '.'} pass no-wall-time-wait, no-process-spawn, no-process-kill, no-external-flow-tools and no-busy-wait.`);
}

// Node resolves symlinks in the entry module's URL but not in `process.argv[1]`,
// so compare real paths. Otherwise a run through a symlink would skip main().
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
