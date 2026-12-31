// Enforces ADR-0001: git runs only through src/main/git/runGit.ts.
// Fails when package.json lists a git library, or when any code file in the
// repo other than those in CHILD_PROCESS_ALLOWED imports child_process.
//
// Also enforces ADR-0026: only src/main/git/remoteUrl.ts parses remote URLs.
// Fails on `new URL(` or `url.parse(` in a file under src/ that is not on
// URL_PARSE_ALLOWLIST, and on an scp-style `user@host:path` regex in any file
// under src/, allowlisted or not.
//
// Also enforces ADR-0044 clause 1: only src/main/hosts/hostCounts.ts, and
// tests, may import src/main/git/credentialFill.ts.
//
// Also enforces ADR-0051 clause 6: no file under src/main/scan/ imports
// worker_threads.
//
// Also enforces ADR-0053 clause 5. Only src/main/git/repoFilters.ts may use an
// fs read API under src/main/git/ or src/main/scan/; test files are exempt.
// This keeps detail values coming from git's output, never from files under
// .git. Detail values are the fields a repo card shows: branch, upstream
// state, changes, last commit, remote and worktree list (ADR-0053 clause 4).

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import ts from 'typescript';

// dugite ships its own git binary, so it also breaks "system git only".
const GIT_LIBRARY = /libgit2|nodegit|isomorphic-git|simple-git|dugite/i;

// Checking only for child_process calls that mention git would miss
// `execFile(binary, …)` with the name in a variable, so ban the import.
const CHILD_PROCESS_ALLOWED = new Set([
  'src/main/git/runGit.ts',
  // Starts VS Code and Terminal, never git. Its test asserts that.
  'src/main/openers.ts',
  'src/main/__tests__/openers.test.ts',
  // Starts the user's login shell to read its environment, never git.
  'src/main/plugins/shellEnv.ts',
  // Mocks child_process to check how shellEnv.ts starts the shell.
  'test/unit/pluginShellEnv.test.ts',
  // Starts plugin processes, never git (ADR-0047 clause 9).
  'src/main/plugins/runner.ts',
  // Spies on child_process to check how runner.ts starts stub plugins, and runs
  // mkfifo to make FIFO plugin files.
  'test/unit/pluginRunner.test.ts',
  // Mocks child_process's spawn with fake children to count the job calls
  // that jobPool.ts runs at once. Starts no process.
  'test/unit/jobPool.test.ts',
  // Mocks child_process's spawn with fake children to record each plugin verb
  // main sends with only version 0 plugins enabled. Starts no process.
  'test/unit/pluginV0Compat.test.ts',
  // Spies on child_process to count the plugin spawns that registry.ts and a
  // scan start, and runs mkfifo to make FIFO plugin files.
  'test/unit/pluginRegistry.test.ts',
  // Runs mkfifo to make a FIFO for pluginFiles.ts to refuse, never git.
  'test/unit/pluginFiles.test.ts',
  // Builds a fixture repo with real git, which needs commands runGit refuses.
  'test/run-git.test.ts',
  'src/main/git/getStatus.integration.test.ts',
  'src/main/ipc/notesHandlers.integration.test.ts',
  // Builds a linked worktree with real git, then scans it through runGit.
  'src/main/scan/orchestrator.integration.test.ts',
  'test/gitReaders.test.ts',
  // Builds hostile repos and serves them over git:// for the fetch tests.
  'test/integration/fetch.integration.test.ts',
  // Builds temp repos behind a local upstream for the fast-forward tests.
  'test/integration/fastForward.integration.test.ts',
  // Records the status parser fixtures from temp repos it builds.
  'scripts/record-status-fixtures.mts',
  // Records the worktree parser fixtures the same way.
  'scripts/record-worktree-fixtures.mts',
  // Builds the end-to-end test's scratch repos and reads their status.
  'e2e/fixtures/buildFixtures.ts',
  // Runs this script with node, not git.
  'test/git-boundaries.test.ts',
  // Runs `npm run lint:styles`, never git.
  'test/unit/lintStyles.gate.test.ts',
  // Runs scripts/check-css-vars.mts with node, never git.
  'test/css-vars.test.ts',
  // Runs scripts/check-renderer-boundaries.mts with node, never git.
  'test/renderer-boundaries.test.ts',
  // Runs scripts/check-network-boundaries.mts with node, never git.
  'test/network-boundaries.test.ts',
  // Names child_process only as a module the example plugin may not import.
  'scripts/check-plugin-boundaries.mts',
  // Runs scripts/check-plugin-boundaries.mts with node, never git.
  'test/plugin-boundaries.test.ts',
  // Names child_process only as a module e2e files may not import.
  'scripts/check-e2e-safety.mts',
  // Runs scripts/check-e2e-safety.mts with node, never git.
  'test/e2e-safety.test.ts',
  // Runs the example plugin under protocol/examples/, never git.
  'test/unit/examplePlugin.test.ts',
  // Runs the example plugin's task view for renderer tests, never git.
  'test/unit/helpers/exampleTaskPage.ts',
  // Runs protocol/plugin-check, the example plugin and stub plugins, never git.
  'test/unit/pluginCheck.test.ts',
]);
const CHILD_PROCESS = /['"`](?:node:)?child_process['"`]/;

export interface AllowlistEntry {
  /** Relative to `src/`, with `/` separators. */
  file: string;
  /** One line on why the file never receives a git remote value. */
  reason: string;
}

// Exempts only `new URL(` and `url.parse(`. An scp-style regex is reported
// even in these files (ADR-0026 clause 3). Review judges whether each reason
// is true.
export const URL_PARSE_ALLOWLIST: AllowlistEntry[] = [
  {
    file: 'main/bundle.ts',
    reason: 'Parses the app:// page URLs Electron loads from the renderer bundle, never a git remote.',
  },
  {
    file: 'main/network.ts',
    reason: 'Reads the scheme of each URL Electron requests to block network access, never a git remote.',
  },
  {
    file: 'shared/externalUrl.ts',
    reason: 'Checks links the user writes in a note before the browser opens them, never a git remote.',
  },
  {
    file: 'main/plugins/openPluginLink.ts',
    reason: 'Checks that a link from a plugin document is https before the user confirms it, never a git remote.',
  },
];

const REMOTE_URL_MODULE = 'main/git/remoteUrl.ts';
// An `@` with a `:` somewhere after it, as in `git@github.com:acme/app.git`.
const SCP_STYLE = /@.*:/s;

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'bundleDependencies',
  'bundledDependencies',
];

const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
// Code we don't write. Dependencies and git internals can sit at any depth,
// for example in a workspace package or a submodule. Build output is skipped
// only at the repo root, so a source folder such as `src/main/out` is still
// checked.
const SKIPPED_DIRS = new Set(['node_modules', '.git']);
const SKIPPED_ROOT_DIRS = new Set(['dist', 'out', 'coverage']);
const SELF = 'scripts/check-git-boundaries.mts';

export interface Source {
  /** Relative to the repo root, with `/` separators. */
  file: string;
  text: string;
}

/** Returns one message per violation. */
export function findGitBoundaryViolations(
  packageJson: Record<string, unknown>,
  sources: Source[],
): string[] {
  const problems: string[] = [];

  for (const field of DEPENDENCY_FIELDS) {
    const deps = packageJson[field];
    const names = Array.isArray(deps) ? deps : Object.keys(deps ?? {});
    for (const name of names) {
      if (GIT_LIBRARY.test(String(name))) problems.push(`package.json ${field}: ${name}`);
    }
  }

  for (const { file, text } of sources) {
    if (CHILD_PROCESS.test(text) && !CHILD_PROCESS_ALLOWED.has(file)) {
      problems.push(`${file}: imports child_process; run git through runGit instead`);
    }
  }

  return problems;
}

interface Finding {
  line: number;
  kind: 'url-parse' | 'scp-regex';
  what: string;
}

/** Joins the literal parts of a string or template, or returns null for any other expression. */
function literalText(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((span) => span.literal.text).join('');
  }
  if (ts.isTaggedTemplateExpression(node)) return literalText(node.template);
  return null;
}

function scanSource(file: string, text: string): Finding[] {
  const kind = /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const findings: Finding[] = [];
  const add = (node: ts.Node, kind: Finding['kind'], what: string): void => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    findings.push({ line: line + 1, kind, what });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === 'URL') add(node, 'url-parse', 'new URL(');
      if (node.expression.text === 'RegExp' && node.arguments?.[0]) {
        const source = literalText(node.arguments[0]);
        if (source !== null && SCP_STYLE.test(source)) add(node, 'scp-regex', 'new RegExp(');
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'url' &&
      node.expression.name.text === 'parse'
    ) {
      add(node, 'url-parse', 'url.parse(');
    } else if (ts.isRegularExpressionLiteral(node)) {
      const source = node.text.slice(1, node.text.lastIndexOf('/'));
      if (SCP_STYLE.test(source)) add(node, 'scp-regex', 'regex literal');
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
}

/**
 * Returns one message per remote URL parse outside `src/main/git/remoteUrl.ts`
 * (ADR-0026), and one per allowlist entry with an empty reason or a file that
 * is not a code file under `src/`. `sources` has repo-relative paths, as from
 * `readSources`; files outside `src/` are ignored.
 */
export function findRemoteUrlViolations(sources: Source[], allowlist: AllowlistEntry[]): string[] {
  const problems: string[] = [];
  const inSrc = sources
    .filter((s) => s.file.startsWith('src/'))
    .map((s) => ({ file: s.file.slice('src/'.length), text: s.text }));
  const srcFiles = new Set(inSrc.map((s) => s.file));

  for (const entry of allowlist) {
    if (entry.reason.trim() === '') {
      problems.push(`URL_PARSE_ALLOWLIST entry ${entry.file}: reason is empty`);
    }
    if (!srcFiles.has(entry.file)) {
      problems.push(`URL_PARSE_ALLOWLIST entry ${entry.file}: no such code file under src/`);
    }
  }

  const allowed = new Set(allowlist.map((e) => e.file));
  for (const { file, text } of inSrc) {
    if (file === REMOTE_URL_MODULE) continue;
    for (const { line, kind, what } of scanSource(file, text)) {
      if (kind === 'url-parse' && !allowed.has(file)) {
        problems.push(
          `src/${file}:${line}: ${what} outside remoteUrl.ts; call src/main/git/remoteUrl.ts or add the file to URL_PARSE_ALLOWLIST with a reason`,
        );
      } else if (kind === 'scp-regex') {
        problems.push(
          `src/${file}:${line}: ${what} matches scp-style user@host:path remotes; call src/main/git/remoteUrl.ts instead`,
        );
      }
    }
  }

  return problems;
}

/** Runs `git credential fill` with the user's helpers (ADR-0044). */
export const CREDENTIAL_FILL_MODULE = 'src/main/git/credentialFill.ts';
/** The one non-test file that may import `CREDENTIAL_FILL_MODULE` (ADR-0044 clause 1). */
export const CREDENTIAL_FILL_IMPORTER = 'src/main/hosts/hostCounts.ts';

function isTestFile(file: string): boolean {
  return (
    /\.test\.(?:[cm]?[jt]s|[jt]sx)$/.test(file) ||
    file.split('/').includes('__tests__') ||
    file.startsWith('test/') ||
    file.startsWith('e2e/')
  );
}

/** Every module specifier in `text` that names a module, with its line. */
function moduleSpecifiers(file: string, text: string): { line: number; specifier: string }[] {
  const kind = /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const found: { line: number; specifier: string }[] = [];
  const add = (node: ts.Node, specifier: ts.Node | undefined): void => {
    if (specifier === undefined || !ts.isStringLiteralLike(specifier)) return;
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    found.push({ line: line + 1, specifier: specifier.text });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node, node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node, node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node, node.argument.literal);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      add(node, node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

// Only relative specifiers can reach the module: the project has no path
// aliases. The comparison ignores case, as macOS file systems do.
function resolvesTo(importer: string, specifier: string, target: string): boolean {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return false;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
  const base = target.replace(CODE_FILE, '').toLowerCase();
  const candidate = resolved.replace(CODE_FILE, '').toLowerCase();
  return candidate === base || candidate === `${base}/index`;
}

/**
 * Returns one message per import of `src/main/git/credentialFill.ts` from a
 * non-test file other than `src/main/hosts/hostCounts.ts` (ADR-0044 clause 1).
 * Static, dynamic, `require` and type imports and re-exports all count.
 */
export function findCredentialFillImportViolations(sources: Source[]): string[] {
  const problems: string[] = [];
  for (const { file, text } of sources) {
    if (file === CREDENTIAL_FILL_IMPORTER || file === CREDENTIAL_FILL_MODULE || isTestFile(file)) continue;
    // Every file is parsed: a text search before the parse would miss a
    // specifier that names the module only through string escapes.
    for (const { line, specifier } of moduleSpecifiers(file, text)) {
      if (resolvesTo(file, specifier, CREDENTIAL_FILL_MODULE)) {
        problems.push(
          `${file}:${line}: imports ${CREDENTIAL_FILL_MODULE}; only ${CREDENTIAL_FILL_IMPORTER} may run git credential fill (ADR-0044)`,
        );
      }
    }
  }
  return problems;
}

/** The folder whose files may not import `worker_threads` (ADR-0051 clause 6). */
export const SCAN_DIR = 'src/main/scan/';
const WORKER_THREADS = new Set(['worker_threads', 'node:worker_threads']);

/**
 * Returns one message per import of `worker_threads` or `node:worker_threads`
 * from a file under `src/main/scan/`, tests included, because the walk stays on
 * the main thread until an ADR amends ADR-0003 (ADR-0051 clauses 6 and 7).
 * Static, dynamic, `require` and type imports and re-exports all count; a
 * comment or a plain string never does.
 */
export function findWorkerThreadsImportViolations(sources: Source[]): string[] {
  const problems: string[] = [];
  for (const { file, text } of sources) {
    if (!file.startsWith(SCAN_DIR)) continue;
    for (const { line, specifier } of moduleSpecifiers(file, text)) {
      if (WORKER_THREADS.has(specifier)) {
        problems.push(
          `${file}:${line}: imports ${specifier}; the scanner stays on the main thread until an ADR amends ADR-0003 (ADR-0051 clause 6)`,
        );
      }
    }
  }
  return problems;
}

/** The one non-test file under the git and scan folders that may read files (ADR-0053 clause 5). */
export const GIT_FILE_READER = 'src/main/git/repoFilters.ts';
const GIT_FILE_READ_DIRS = ['src/main/git/', 'src/main/scan/'];
const FS_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);
const FS_READ_APIS = new Set([
  'readFile',
  'readFileSync',
  'createReadStream',
  'open',
  'openSync',
  'read',
  'readSync',
  'readv',
  'readvSync',
  'openAsBlob',
]);
// Properties of an fs module that hold the module or its promise API.
const FS_OBJECT_KEYS = new Set(['promises', 'default']);

function inGitFileReadScope(file: string): boolean {
  const normalized = file.replaceAll('\\', '/');
  if (!GIT_FILE_READ_DIRS.some((dir) => normalized.startsWith(dir))) return false;
  if (normalized === GIT_FILE_READER) return false;
  if (/\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(normalized)) return false;
  const segments = normalized.split('/');
  return !segments.includes('__tests__') && !segments.includes('__fixtures__');
}

/** Strips the wrappers that leave a value unchanged: parentheses, `await`, `as`, `satisfies` and `!`. */
function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAwaitExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/**
 * True for any call whose first argument names an fs module. Loaders come in
 * many forms (`require`, `import()`, `module.require`,
 * `process.getBuiltinModule`, a `createRequire` result under any name), so the
 * callee is not checked.
 */
function isFsModuleCall(node: ts.Expression): boolean {
  if (!ts.isCallExpression(node)) return false;
  const arg = node.arguments[0];
  return arg !== undefined && ts.isStringLiteralLike(arg) && FS_MODULES.has(arg.text);
}

function propertyNameText(name: ts.PropertyName | ts.MemberName | ts.Expression): string | null {
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return null;
}

/**
 * Returns one message per use of an `fs` read API (`readFile`, `open`, `read`,
 * `openAsBlob` and their sync, stream and vector forms) in a non-test file
 * under `src/main/git/` or `src/main/scan/` other than
 * `src/main/git/repoFilters.ts` (ADR-0053 clause 5). It reports named imports
 * and re-exports, destructuring in declarations, parameters and assignments,
 * and property access on a namespace, default or loaded binding of `fs`,
 * `fs/promises` or their `node:` forms, including through `.promises` and
 * `.default`. It also reports a re-export of a whole fs module or of its
 * `promises` or `default` object. Bindings are matched by name, without scope
 * analysis, so a shadowing local of the same name is reported too.
 */
export function findGitFileReadViolations(sources: Source[]): string[] {
  const problems: string[] = [];
  for (const { file, text } of sources) {
    if (!inGitFileReadScope(file)) continue;
    const kind = /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    // Names bound to an fs module or to its `promises` or `default` object.
    const bindings = new Set<string>();

    const isFsObject = (node: ts.Expression): boolean => {
      const inner = unwrap(node);
      if (isFsModuleCall(inner)) return true;
      if (ts.isIdentifier(inner)) return bindings.has(inner.text);
      if (ts.isPropertyAccessExpression(inner)) {
        return FS_OBJECT_KEYS.has(inner.name.text) && isFsObject(inner.expression);
      }
      if (ts.isElementAccessExpression(inner)) {
        const key = propertyNameText(inner.argumentExpression);
        return key !== null && FS_OBJECT_KEYS.has(key) && isFsObject(inner.expression);
      }
      return false;
    };

    // Walks `{ ... } = <fs object>` in an assignment, at any depth through
    // `promises` and `default`, and calls `onKey` with each key and target.
    const walkAssignmentPattern = (
      pattern: ts.ObjectLiteralExpression,
      onKey: (key: string, node: ts.Node, target: ts.Expression) => void,
    ): void => {
      for (const prop of pattern.properties) {
        let key: string | null = null;
        let target: ts.Expression | null = null;
        if (ts.isShorthandPropertyAssignment(prop)) {
          key = prop.name.text;
          target = prop.name;
        } else if (ts.isPropertyAssignment(prop)) {
          key = propertyNameText(prop.name);
          target = prop.initializer;
          // `{ a: b = fallback }` assigns to `b`.
          if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
            target = target.left;
          }
        }
        if (key === null || target === null) continue;
        onKey(key, prop, target);
        if (FS_OBJECT_KEYS.has(key) && ts.isObjectLiteralExpression(target)) walkAssignmentPattern(target, onKey);
      }
    };
    const fsAssignmentPattern = (node: ts.Node): ts.ObjectLiteralExpression | null => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isObjectLiteralExpression(unwrap(node.left)) &&
        isFsObject(node.right)
      ) {
        return unwrap(node.left) as ts.ObjectLiteralExpression;
      }
      return null;
    };

    // Imports are hoisted and one binding can feed another
    // (`const p = fs.promises`), so collect bindings until none are new.
    const collect = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
        const clause = node.importClause;
        if (FS_MODULES.has(node.moduleSpecifier.text) && clause) {
          if (clause.name) bindings.add(clause.name.text);
          const named = clause.namedBindings;
          if (named && ts.isNamespaceImport(named)) bindings.add(named.name.text);
          if (named && ts.isNamedImports(named)) {
            for (const spec of named.elements) {
              if (FS_OBJECT_KEYS.has((spec.propertyName ?? spec.name).text)) bindings.add(spec.name.text);
            }
          }
        }
      } else if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        ts.isStringLiteralLike(node.moduleReference.expression) &&
        FS_MODULES.has(node.moduleReference.expression.text)
      ) {
        bindings.add(node.name.text);
      } else if (ts.isVariableDeclaration(node) && node.initializer && isFsObject(node.initializer)) {
        if (ts.isIdentifier(node.name)) bindings.add(node.name.text);
      } else if (ts.isBindingElement(node) && ts.isIdentifier(node.name) && isFsBindingElement(node)) {
        const key = bindingElementKey(node);
        if (key !== null && FS_OBJECT_KEYS.has(key)) bindings.add(node.name.text);
      } else {
        const pattern = fsAssignmentPattern(node);
        if (pattern) {
          walkAssignmentPattern(pattern, (key, _, target) => {
            if (FS_OBJECT_KEYS.has(key) && ts.isIdentifier(target)) bindings.add(target.text);
          });
        }
      }
      ts.forEachChild(node, collect);
    };

    // An element of `{ ... } = <fs object>` in a declaration or a parameter
    // default, at any depth through `promises` and `default`.
    const isFsBindingElement = (element: ts.BindingElement): boolean => {
      const pattern = element.parent;
      if (!ts.isObjectBindingPattern(pattern)) return false;
      const owner = pattern.parent;
      if (ts.isVariableDeclaration(owner) || ts.isParameter(owner)) {
        return owner.initializer !== undefined && isFsObject(owner.initializer);
      }
      if (ts.isBindingElement(owner)) {
        const key = bindingElementKey(owner);
        return key !== null && FS_OBJECT_KEYS.has(key) && isFsBindingElement(owner);
      }
      return false;
    };

    let size = -1;
    while (bindings.size !== size) {
      size = bindings.size;
      collect(sourceFile);
    }

    const report = (node: ts.Node, name: string): void => {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      problems.push(
        `${file}:${line + 1}: fs read API '${name}' not allowed in src/main/git or src/main/scan (ADR-0053 clause 5)`,
      );
    };

    // A re-export hands the module's read APIs to files outside this rule.
    const reportReExport = (node: ts.Node, what: string, specifier: string): void => {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      problems.push(
        `${file}:${line + 1}: re-export of '${what}' from '${specifier}' not allowed in src/main/git or src/main/scan (ADR-0053 clause 5)`,
      );
    };

    const visit = (node: ts.Node): void => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteralLike(node.moduleSpecifier) &&
        FS_MODULES.has(node.moduleSpecifier.text)
      ) {
        const specifier = node.moduleSpecifier.text;
        const named = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
        if (ts.isExportDeclaration(node) && (named === undefined || ts.isNamespaceExport(named))) {
          reportReExport(node, '*', specifier);
        } else if (named && (ts.isNamedImports(named) || ts.isNamedExports(named))) {
          for (const spec of named.elements) {
            const original = (spec.propertyName ?? spec.name).text;
            if (FS_READ_APIS.has(original)) report(spec, original);
            else if (ts.isExportSpecifier(spec) && FS_OBJECT_KEYS.has(original)) reportReExport(spec, original, specifier);
          }
        }
      } else if (ts.isPropertyAccessExpression(node)) {
        if (FS_READ_APIS.has(node.name.text) && isFsObject(node.expression)) report(node, node.name.text);
      } else if (ts.isElementAccessExpression(node)) {
        const name = propertyNameText(node.argumentExpression);
        if (name !== null && FS_READ_APIS.has(name) && isFsObject(node.expression)) report(node, name);
      } else if (ts.isBindingElement(node) && isFsBindingElement(node)) {
        const key = bindingElementKey(node);
        if (key !== null && FS_READ_APIS.has(key)) report(node, key);
      } else {
        const pattern = fsAssignmentPattern(node);
        if (pattern) {
          walkAssignmentPattern(pattern, (key, prop) => {
            if (FS_READ_APIS.has(key)) report(prop, key);
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return problems;
}

/** The property a binding element reads: `b` in `{ b }` and in `{ b: c }`. */
function bindingElementKey(element: ts.BindingElement): string | null {
  if (element.propertyName) return propertyNameText(element.propertyName);
  return ts.isIdentifier(element.name) ? element.name.text : null;
}

/** Reads an allowlist from JSON, for tests that need entries other than the real ones. */
export function parseAllowlist(json: string): AllowlistEntry[] {
  const value: unknown = JSON.parse(json);
  const isEntry = (e: unknown): e is AllowlistEntry =>
    typeof e === 'object' &&
    e !== null &&
    typeof (e as AllowlistEntry).file === 'string' &&
    typeof (e as AllowlistEntry).reason === 'string';
  if (!Array.isArray(value) || !value.every(isEntry)) {
    throw new Error('allowlist must be a JSON array of { "file": string, "reason": string }');
  }
  return value;
}

// Walks the tree by hand rather than with `readdir({ recursive: true })`: that
// would descend into node_modules, and its `Dirent.parentPath` needs Node
// 20.12 or later.
/** Reads every code file under `root`, with paths relative to it. */
export async function readSources(root: string): Promise<Source[]> {
  const sources: Source[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
      const file = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        const skipped =
          SKIPPED_DIRS.has(entry.name) || (dir === '' && SKIPPED_ROOT_DIRS.has(entry.name));
        if (!skipped) await walk(file);
      } else if (entry.isFile() && CODE_FILE.test(entry.name) && file !== SELF) {
        sources.push({ file, text: await readFile(path.join(root, file), 'utf8') });
      }
    }
  }
  await walk('');
  return sources;
}

// `--root` and `--allowlist` let tests run the script against a temporary
// tree and allowlist. With no arguments it checks this repo.
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { root: { type: 'string' }, allowlist: { type: 'string' } },
  });
  const root = values.root
    ? path.resolve(values.root)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const allowlist = values.allowlist
    ? parseAllowlist(await readFile(values.allowlist, 'utf8'))
    : URL_PARSE_ALLOWLIST;
  const packageJson = JSON.parse(
    await readFile(path.join(root, 'package.json'), 'utf8'),
  ) as Record<string, unknown>;
  const sources = await readSources(root);
  const problems = [
    ...findGitBoundaryViolations(packageJson, sources),
    ...findRemoteUrlViolations(sources, allowlist),
    ...findCredentialFillImportViolations(sources),
    ...findWorkerThreadsImportViolations(sources),
    ...findGitFileReadViolations(sources),
  ];
  if (problems.length > 0) {
    console.error('Git boundary violations found (see ADR-0001, ADR-0026, ADR-0044, ADR-0051 and ADR-0053):');
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log(
    'lint:git: git runs only through src/main/git/runGit.ts, only src/main/git/remoteUrl.ts parses remote URLs, ' +
      `only ${CREDENTIAL_FILL_IMPORTER} imports ${CREDENTIAL_FILL_MODULE}, ` +
      `no file under ${SCAN_DIR} imports worker_threads, ` +
      `and no non-test file under src/main/git/ or ${SCAN_DIR} other than ${GIT_FILE_READER} uses an fs read API.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
