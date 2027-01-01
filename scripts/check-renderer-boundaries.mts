// Fails when renderer code does work that belongs to the main process,
// declares a font face outside the fonts folder, loads an icon any way but
// inline SVG drawn in currentColor, or uses a `--theme-preview-*` CSS variable
// outside `views/Settings.tsx`, `components/ThemePicker.tsx`,
// `styles/tokens.css` and tests. Those variables hold each theme's colours for
// the theme picker's swatches. It also fails when renderer code opens a page or
// file itself, through `window.open`, `globalThis.open` or Electron's `shell`;
// the main process opens them. The Fetch on refresh help's link and dialog may
// not name `openPath`, `openExternal` or a web address at all. Only
// `selectors/repoList.ts` may import `ALL_PROJECT_TYPES`, and only
// `components/Select.tsx` may import `@radix-ui/react-select` or contain a native
// `<select>` element. No file under `plugins/` may insert markup through
// `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML` or `insertAdjacentHTML`,
// except that `plugins/MermaidBlock.tsx` may use `dangerouslySetInnerHTML` for
// the SVG Mermaid draws. Only that file may import `mermaid`, and no file may
// import a module from a URL. No file under `plugins/` but a test may import
// `components/patterns/EmptyState`, so a plugin page draws only what the plugin
// returns. No `.ts` or `.tsx` file under `plugins/` but a test may render a `table`,
// `thead`, `tbody`, `tr`, `th` or `td` element itself; tables go through
// `components/patterns/DataTable`. `store/pluginListFoldStore.ts` may not
// touch `localStorage`, `sessionStorage`, the preload bridge or IPC, or import
// `electron` or the preload script. The only `.css` files allowed are
// `styles/tokens.css`, `styles/base.css`, `assets/fonts/fonts.css` and
// `notes/noteContent.css`; every other style is StyleX. The rules are in:
// - ADR-0025, docs/flow/adr/0025-a-lint-check-keeps-theme-detection-out-of-the-rend.md
// - ADR-0024 clause 2, docs/flow/adr/0024-font-face-rules-live-only-in-src-renderer-assets-f.md
// - ADR-0034 clauses 1, 2 and 4, docs/flow/adr/0034-icon-buttons-use-vendored-inline-svg-icons-drawn-i.md
// - ADR-0035 clause 3, docs/flow/adr/0035-theme-preview-swatches-read-fixed-theme-preview-to.md
// - ADR-0042 clause 5
// - ADR-0038 clause 4
// - ADR-0041 clause 5
// - ADR-0045 clauses 1 and 2
// - ADR-0049 clauses 2 and 7
// - ADR-0071 clauses 6 and 9
// - ADR-0072 clause 5
// - ADR-0074 clause 2
//
// Usage: tsx scripts/check-renderer-boundaries.mts [folder]   (default: src/renderer)
//
// The theme and font rules match the raw text of every file, whatever the
// extension, so a comment that names a banned API fails too. The icon rules
// reject any file in `components/icons/` except .ts/.tsx components and
// LICENSE.txt, and parse those components with TypeScript. The preview-token
// rule parses only .ts/.tsx files (not tests) and .css files, and the opening
// and project-type rules only .ts/.tsx files (not tests). The Radix Select rule
// parses every .ts/.tsx file and the native select rule every .tsx file, tests
// included. The markup rule parses every .ts/.tsx file under `plugins/`, and the
// Mermaid and URL import rules every .ts/.tsx file, tests included. The
// EmptyState rule parses every .ts/.tsx file under `plugins/` except tests, and
// the table rule every .ts/.tsx file under `plugins/` except tests. The fold
// store rule parses only `store/pluginListFoldStore.ts`. None of
// these parsing rules reads comments.
//
// The main process picks the theme by setting `nativeTheme.themeSource`, and
// Chromium then applies `@media (prefers-color-scheme: dark)` in `tokens.css`
// on its own. Renderer code that detects the theme itself would drift from
// that setting, so the theme rules ban the two ways to do it.

import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss, { CssSyntaxError, type Root } from 'postcss';
import ts from 'typescript';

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

/** The subfolder of the scanned folder that holds the vendored icons. */
const ICONS_FOLDER = 'components/icons/';

/** The icon set's licence, the one icons file that isn't a component. */
const ICONS_LICENCE = `${ICONS_FOLDER}LICENSE.txt`;

const PREVIEW_TOKEN = '--theme-preview-';

/** Files, relative to the scanned folder, that may name a preview token. */
const PREVIEW_TOKEN_FILES = new Set(['views/Settings.tsx', 'components/ThemePicker.tsx', 'styles/tokens.css']);

const SCRIPT_FILE = /\.tsx?$/;
const TEST_FILE = /\.test\.tsx?$/;

interface Hit {
  offset: number;
  message: string;
}

/**
 * Each piece of literal text in a .ts/.tsx file: string literals, template
 * text and JSX text. Comments are trivia, so the walk never reaches them.
 */
function literalTexts(source: ts.SourceFile): { offset: number; text: string }[] {
  const found: { offset: number; text: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      found.push({ offset: node.getStart(source), text: node.text });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function parseScript(text: string, file: string): ts.SourceFile {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

const PAINT_ATTRIBUTES = new Set(['fill', 'stroke']);
const PAINT_VALUES = new Set(['currentColor', 'none']);

/** ADR-0034 clauses 2 and 4, for one .ts/.tsx file in the icons folder. */
function iconHits(text: string, file: string): Hit[] {
  const source = parseScript(text, file);
  const hits: Hit[] = literalTexts(source).flatMap(({ offset, text: literal }) =>
    ['<img', 'url(', '@font-face']
      .filter((banned) => literal.includes(banned))
      .map((banned) => ({ offset, message: `${banned} in an icon component; icons are inline <svg> (ADR-0034)` })),
  );
  const visit = (node: ts.Node): void => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'img') {
      hits.push({ offset: node.getStart(source), message: '<img> in an icon component; icons are inline <svg> (ADR-0034)' });
    }
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && PAINT_ATTRIBUTES.has(node.name.text)) {
      const value = node.initializer;
      if (!(value && ts.isStringLiteral(value) && PAINT_VALUES.has(value.text))) {
        hits.push({
          offset: node.getStart(source),
          message: `${node.name.text} in an icon component must be "currentColor" or "none" (ADR-0034)`,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

const OPEN_GLOBALS = new Set(['window', 'globalThis']);
const SHELL_METHODS = new Set(['openExternal', 'openPath']);
const openMessage = (what: string): string =>
  `${what} in the renderer; ask the main process to open it through IPC (ADR-0042)`;

/** The owner and name of `a.b` or `a['b']`, or null for any other node. */
function member(node: ts.Node): { owner: ts.Expression; name: string } | null {
  if (ts.isPropertyAccessExpression(node)) return { owner: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return { owner: node.expression, name: node.argumentExpression.text };
  }
  return null;
}

/** ADR-0042 clause 5, for one .ts/.tsx file that is not a test. */
function openHits(text: string, file: string): Hit[] {
  const source = parseScript(text, file);
  const hits: Hit[] = [];
  const add = (node: ts.Node, what: string): void => {
    hits.push({ offset: node.getStart(source), message: openMessage(what) });
  };
  // Imports sit at the top level, so collect them before visiting any use.
  const electronNames = new Set<string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== 'electron'
    ) {
      continue;
    }
    const clause = statement.importClause;
    if (clause?.name) electronNames.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) electronNames.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if ((element.propertyName ?? element.name).text === 'shell') add(element, "shell imported from 'electron'");
      }
    }
  }
  const visit = (node: ts.Node): void => {
    const access = member(node);
    if (ts.isCallExpression(node)) {
      const callee = member(node.expression);
      if (callee?.name === 'open' && ts.isIdentifier(callee.owner) && OPEN_GLOBALS.has(callee.owner.text)) {
        add(node, `${callee.owner.text}.open`);
      }
    } else if (access && ts.isIdentifier(access.owner)) {
      if (access.owner.text === 'shell' && SHELL_METHODS.has(access.name)) add(node, `shell.${access.name}`);
      if (access.name === 'shell' && electronNames.has(access.owner.text)) add(node, `${access.owner.text}.shell`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/** The files, relative to the scanned folder, that show the Fetch on refresh help. */
const FETCH_HELP_FILES = new Set(['components/FetchHelpLink.tsx', 'components/FetchHelpDialog.tsx']);
const fetchHelpMessage = (what: string): string =>
  `${what} in the Fetch on refresh help; it shows only the bundled README section (ADR-0038)`;

/**
 * ADR-0038 clause 4, for the help's link and dialog: any `openPath` or
 * `openExternal` access, whatever its owner, and any literal web address.
 */
function fetchHelpHits(text: string, file: string): Hit[] {
  const source = parseScript(text, file);
  const hits: Hit[] = literalTexts(source)
    .filter(({ text: literal }) => /https?:\/\//.test(literal))
    .map(({ offset }) => ({ offset, message: fetchHelpMessage('a web address') }));
  const visit = (node: ts.Node): void => {
    const access = member(node);
    if (access && SHELL_METHODS.has(access.name)) {
      hits.push({ offset: node.getStart(source), message: fetchHelpMessage(access.name) });
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && SHELL_METHODS.has(node.expression.text)) {
      hits.push({ offset: node.getStart(source), message: fetchHelpMessage(node.expression.text) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/** The one file, relative to the scanned folder, that may read the full list of project types. */
const PROJECT_TYPES_FILE = 'selectors/repoList.ts';
const PROJECT_TYPES_NAME = 'ALL_PROJECT_TYPES';
const projectTypesMessage = (what: string): string =>
  `${what} outside ${PROJECT_TYPES_FILE}; take project type lists from its selectors (ADR-0041 clause 5)`;

/**
 * ADR-0041 clause 5, for one .ts/.tsx file that is not a test: a named import
 * or re-export of `ALL_PROJECT_TYPES`, under any alias, and a read of it
 * through a namespace import.
 */
function projectTypesHits(text: string, file: string): Hit[] {
  const source = parseScript(text, file);
  const hits: Hit[] = [];
  const namespaces = new Set<string>();
  for (const statement of source.statements) {
    let specifiers: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[] = [];
    if (ts.isImportDeclaration(statement)) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings)) specifiers = bindings.elements;
    } else if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      specifiers = statement.exportClause.elements;
    }
    for (const specifier of specifiers) {
      if ((specifier.propertyName ?? specifier.name).text === PROJECT_TYPES_NAME) {
        hits.push({ offset: specifier.getStart(source), message: projectTypesMessage(`import of ${PROJECT_TYPES_NAME}`) });
      }
    }
  }
  if (namespaces.size > 0) {
    const visit = (node: ts.Node): void => {
      const access = member(node);
      if (access?.name === PROJECT_TYPES_NAME && ts.isIdentifier(access.owner) && namespaces.has(access.owner.text)) {
        hits.push({
          offset: node.getStart(source),
          message: projectTypesMessage(`${access.owner.text}.${PROJECT_TYPES_NAME}`),
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return hits;
}

/** The one file, relative to the scanned folder, that may import Radix Select or contain a native `<select>`. */
const SELECT_FILE = 'components/Select.tsx';
const SELECT_PACKAGE = '@radix-ui/react-select';

/** The module `node` imports from or re-exports, or undefined when it does neither. */
function importedModule(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  // A type such as `import('x').Y`.
  if (ts.isImportTypeNode(node)) return ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) return node.arguments[0];
  return undefined;
}

/** ADR-0045 clause 2, for one .ts/.tsx file. */
function selectImportHits(text: string, file: string): Hit[] {
  const source = parseScript(text, file);
  const hits: Hit[] = [];
  const visit = (node: ts.Node): void => {
    const module = importedModule(node);
    if (module && ts.isStringLiteralLike(module) && module.text === SELECT_PACKAGE) {
      hits.push({
        offset: node.getStart(source),
        message: `import of ${SELECT_PACKAGE} outside ${SELECT_FILE}; use its Select component (ADR-0045 clause 2)`,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/** ADR-0045 clause 1, for one .tsx file. */
function nativeSelectHits(text: string, file: string): Hit[] {
  const source = parseScript(text, file);
  const hits: Hit[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'select') {
      hits.push({
        offset: node.getStart(source),
        message: `native <select> outside ${SELECT_FILE}; use its Select component (ADR-0045 clause 1)`,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/** The subfolder of the scanned folder that holds the plugin view components. */
const PLUGINS_FOLDER = 'plugins/';

/** The one plugin view that may import Mermaid and insert the SVG it returns. */
const MERMAID_FILE = `${PLUGINS_FOLDER}MermaidBlock.tsx`;

const SET_INNER_HTML = 'dangerouslySetInnerHTML';
const HTML_PROPERTIES = new Set(['innerHTML', 'outerHTML']);
const INSERT_HTML = 'insertAdjacentHTML';
const markupMessage = (what: string): string =>
  `${what} in a plugin view; render plugin values as text (ADR-0049 clause 2)`;

/** The text of a property name written as `a`, `'a'` or `['a']`, or undefined for any other name. */
function propertyNameText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text;
  return undefined;
}

/**
 * ADR-0049 clause 2, for one .ts/.tsx file under `plugins/`: a
 * `dangerouslySetInnerHTML` JSX attribute or object property outside
 * `MermaidBlock.tsx`, any assignment to `innerHTML` or `outerHTML`, and any
 * `insertAdjacentHTML` access, called or not.
 */
function markupHits(text: string, file: string): Hit[] {
  const source = parseScript(text, file);
  const hits: Hit[] = [];
  const add = (node: ts.Node, what: string): void => {
    hits.push({ offset: node.getStart(source), message: markupMessage(what) });
  };
  const visit = (node: ts.Node): void => {
    if (file !== MERMAID_FILE) {
      if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.name.text === SET_INNER_HTML) {
        add(node, SET_INNER_HTML);
      }
      // Props passed as an object, as in `<div {...{ dangerouslySetInnerHTML }} />` or `createElement`.
      if (
        (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
        propertyNameText(node.name) === SET_INNER_HTML
      ) {
        add(node, SET_INNER_HTML);
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      let left: ts.Expression = node.left;
      while (ts.isParenthesizedExpression(left)) left = left.expression;
      const target = member(left);
      if (target && HTML_PROPERTIES.has(target.name)) add(node, `assignment to ${target.name}`);
    }
    if (member(node)?.name === INSERT_HTML) add(node, INSERT_HTML);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

const MERMAID_MODULE = /^mermaid(?:\/|$)/;

// A scheme such as `https:` or `data:`, or a protocol-relative `//host`.
// `node:` names a Node built-in, not a place to download code from.
const URL_MODULE = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;
const NODE_BUILTIN = /^node:/;

/**
 * ADR-0049 clause 7, for one .ts/.tsx file: an import, re-export, import type
 * or `import()` of `mermaid` or `mermaid/…` outside `plugins/MermaidBlock.tsx`,
 * and of any URL in every file.
 */
function moduleSourceHits(text: string, file: string): Hit[] {
  const source = parseScript(text, file);
  const hits: Hit[] = [];
  const visit = (node: ts.Node): void => {
    const module = importedModule(node);
    if (module && ts.isStringLiteralLike(module)) {
      if (MERMAID_MODULE.test(module.text) && file !== MERMAID_FILE) {
        hits.push({
          offset: node.getStart(source),
          message: `import of ${module.text} outside ${MERMAID_FILE}; only that file loads Mermaid (ADR-0049 clause 7)`,
        });
      }
      if (URL_MODULE.test(module.text) && !NODE_BUILTIN.test(module.text)) {
        hits.push({
          offset: node.getStart(source),
          message: `import of the URL ${module.text}; the renderer loads only bundled code (ADR-0049 clause 7)`,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/** The app's empty-state component, relative to the scanned folder, with no extension. */
const EMPTY_STATE_MODULE = 'components/patterns/EmptyState';

// Extensions a bundler may add or that a specifier may name, and a Vite query
// or hash such as `?url`.
const SCRIPT_EXTENSION = /\.(?:[cm]?[jt]sx?)$/;
const QUERY_OR_HASH = /[?#].*$/;

/**
 * The module a relative specifier in `file` names, relative to the scanned
 * folder, with no extension and no trailing `/index`. Undefined for a package
 * specifier, which can't name a file under the scanned folder.
 */
function resolveRelative(specifier: string, file: string): string | undefined {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return undefined;
  const resolved = path.posix.join(path.posix.dirname(file), specifier.replace(QUERY_OR_HASH, ''));
  return resolved.replace(/\/$/, '').replace(SCRIPT_EXTENSION, '').replace(/\/index$/, '');
}

/**
 * ADR-0071 clause 9, for one .ts/.tsx file under `plugins/` that is not a
 * test: an import, re-export, import type or `import()` whose specifier
 * resolves to `components/patterns/EmptyState`. Only specifier nodes are read,
 * so the path in a comment or an ordinary string never counts. The compare
 * ignores case because macOS resolves `emptystate` to the same file.
 */
function emptyStateHits(text: string, file: string): Hit[] {
  const source = parseScript(text, file);
  const hits: Hit[] = [];
  const visit = (node: ts.Node): void => {
    const module = importedModule(node);
    if (module && ts.isStringLiteralLike(module)) {
      const resolved = resolveRelative(module.text, file);
      if (resolved?.toLowerCase() === EMPTY_STATE_MODULE.toLowerCase()) {
        hits.push({
          offset: node.getStart(source),
          message: `import of ${EMPTY_STATE_MODULE} in a plugin view; a plugin page draws only what the plugin returns (ADR-0071 clause 9)`,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/** The shared table component, relative to the scanned folder, with no extension. */
const DATA_TABLE_MODULE = 'components/patterns/DataTable';
const TABLE_ELEMENTS = new Set(['table', 'thead', 'tbody', 'tr', 'th', 'td']);
const tableMessage = (what: string): string =>
  `${what} in a plugin view; render tables through ${DATA_TABLE_MODULE} (ADR-0071 clause 6)`;

// The element factories each module exports, so an aliased import such as
// `import { jsx as h } from 'react/jsx-runtime'` still counts.
const ELEMENT_FACTORIES: Record<string, Set<string>> = {
  react: new Set(['createElement']),
  'react/jsx-runtime': new Set(['jsx', 'jsxs']),
  'react/jsx-dev-runtime': new Set(['jsxDEV']),
};
const FACTORY_NAMES = new Set(Object.values(ELEMENT_FACTORIES).flatMap((names) => [...names]));

/** The local names that `source` imports for an element factory, plus `createElement`. */
function elementFactoryNames(source: ts.SourceFile): Set<string> {
  const names = new Set(['createElement']);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const factories = ELEMENT_FACTORIES[statement.moduleSpecifier.text];
    const bindings = statement.importClause?.namedBindings;
    if (!factories || !bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (factories.has((element.propertyName ?? element.name).text)) names.add(element.name.text);
    }
  }
  return names;
}

/**
 * ADR-0071 clause 6, for one .ts or .tsx file under `plugins/` that is not a
 * test: a JSX element named `table`, `thead`, `tbody`, `tr`, `th` or `td`, and
 * an element factory call whose first argument is one of those names as a
 * string literal. A factory call is `createElement`, a local name imported for
 * `createElement`, `jsx`, `jsxs` or `jsxDEV`, or `x.<one of those names>`. A
 * name in a comment or any other string never counts.
 */
function tableElementHits(text: string, file: string): Hit[] {
  const source = parseScript(text, file);
  const factories = elementFactoryNames(source);
  const hits: Hit[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      if (TABLE_ELEMENTS.has(tag)) hits.push({ offset: node.getStart(source), message: tableMessage(`<${tag}>`) });
    }
    if (ts.isCallExpression(node)) {
      const name = ts.isIdentifier(node.expression) ? node.expression.text : member(node.expression)?.name;
      const isFactory = ts.isIdentifier(node.expression)
        ? factories.has(node.expression.text)
        : name !== undefined && FACTORY_NAMES.has(name);
      const [first] = node.arguments;
      if (isFactory && first && ts.isStringLiteralLike(first) && TABLE_ELEMENTS.has(first.text)) {
        hits.push({ offset: node.getStart(source), message: tableMessage(`${name}('${first.text}')`) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/** The plugin list fold store, relative to the scanned folder. */
const FOLD_STORE_FILE = 'store/pluginListFoldStore.ts';
const STORAGE_NAMES = new Set(['localStorage', 'sessionStorage']);
const IPC_NAMES = new Set(['ipcRenderer']);
// `window.repoDashboard` is the bridge `src/preload/preload.ts` exposes.
const BRIDGE_NAMES = new Set(['api', 'repoDashboard']);
// The preload script, relative to a scanned folder that is `src/renderer`.
const PRELOAD_MODULE = '../preload/preload';
const foldStoreMessage = (what: string): string =>
  `${what} in ${FOLD_STORE_FILE}; list folds live only in renderer memory (ADR-0072 clause 5)`;

/**
 * ADR-0072 clause 5, for `store/pluginListFoldStore.ts`: the identifiers
 * `localStorage`, `sessionStorage` and `ipcRenderer`, alone or as a member such
 * as `window.localStorage` or `window['sessionStorage']`; a `window.api` or
 * `window.repoDashboard` access, also through `globalThis`; and an import,
 * re-export, import type or `import()` of `electron`, `electron/…` or the
 * preload script. Only identifiers, member names and import specifiers are
 * read, so the names in a comment or an ordinary string never count.
 */
function foldStoreHits(text: string, file: string): Hit[] {
  const source = parseScript(text, file);
  const hits: Hit[] = [];
  const add = (node: ts.Node, what: string): void => {
    hits.push({ offset: node.getStart(source), message: foldStoreMessage(what) });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && (STORAGE_NAMES.has(node.text) || IPC_NAMES.has(node.text))) add(node, node.text);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      const name = node.argumentExpression.text;
      if (STORAGE_NAMES.has(name) || IPC_NAMES.has(name)) add(node, name);
    }
    const access = member(node);
    if (access && BRIDGE_NAMES.has(access.name) && ts.isIdentifier(access.owner) && OPEN_GLOBALS.has(access.owner.text)) {
      add(node, `${access.owner.text}.${access.name}`);
    }
    const module = importedModule(node);
    if (module && ts.isStringLiteralLike(module)) {
      if (module.text === 'electron' || module.text.startsWith('electron/')) add(node, `import of ${module.text}`);
      if (resolveRelative(module.text, file)?.toLowerCase() === PRELOAD_MODULE) add(node, 'import of the preload script');
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

const previewTokenMessage =`${PREVIEW_TOKEN}* token outside the theme picker (ADR-0035)`;

/** ADR-0035 clause 3, for one .css file. */
function cssPreviewTokenHits(text: string, file: string): Hit[] {
  let root: Root;
  try {
    root = postcss.parse(text, { from: file });
  } catch (error) {
    // A file the check can't read must not pass as clean.
    if (!(error instanceof CssSyntaxError)) throw error;
    return [{ offset: lineOffset(text, error.line ?? 1), message: `CSS parse error: ${error.reason}` }];
  }
  const hits: Hit[] = [];
  // A selector never uses a custom property, so only declarations and at-rule
  // parameters such as `@container style(--theme-preview-…)` count.
  root.walk((node) => {
    const text =
      node.type === 'decl' ? `${node.prop}:${node.value}` : node.type === 'atrule' ? node.params : '';
    if (text.includes(PREVIEW_TOKEN)) {
      hits.push({ offset: node.source?.start?.offset ?? 0, message: previewTokenMessage });
    }
  });
  return hits;
}

/** Offset of the first character of 1-based `line` in `text`. */
function lineOffset(text: string, line: number): number {
  let offset = 0;
  for (let current = 1; current < line; current++) {
    const next = text.indexOf('\n', offset);
    if (next === -1) break;
    offset = next + 1;
  }
  return offset;
}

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
  {
    // ADR-0034 clauses 1 and 2: no sprite, font, stylesheet or image files.
    find: (_text, file) =>
      file.startsWith(ICONS_FOLDER) && file !== ICONS_LICENCE && !SCRIPT_FILE.test(file)
        ? [{ offset: 0, message: `only .ts/.tsx components and LICENSE.txt belong in ${ICONS_FOLDER} (ADR-0034)` }]
        : [],
  },
  {
    // ADR-0034 clauses 2 and 4.
    find: (text, file) => (file.startsWith(ICONS_FOLDER) && SCRIPT_FILE.test(file) ? iconHits(text, file) : []),
  },
  {
    // ADR-0035 clause 3. Tests may name the tokens to check the picker.
    find: (text, file) => {
      if (PREVIEW_TOKEN_FILES.has(file)) return [];
      if (file.endsWith('.css')) return cssPreviewTokenHits(text, file);
      if (!SCRIPT_FILE.test(file) || TEST_FILE.test(file)) return [];
      return literalTexts(parseScript(text, file))
        .filter(({ text: literal }) => literal.includes(PREVIEW_TOKEN))
        .map(({ offset }) => ({ offset, message: previewTokenMessage }));
    },
  },
  {
    // ADR-0042 clause 5. Tests may mock `shell` or stub `window.open`.
    find: (text, file) => (SCRIPT_FILE.test(file) && !TEST_FILE.test(file) ? openHits(text, file) : []),
  },
  {
    // ADR-0038 clause 4. The rule above already reports `window.open` here.
    find: (text, file) => (FETCH_HELP_FILES.has(file) ? fetchHelpHits(text, file) : []),
  },
  {
    // ADR-0041 clause 5. Tests may read the full list to check every type.
    find: (text, file) =>
      SCRIPT_FILE.test(file) && !TEST_FILE.test(file) && file !== PROJECT_TYPES_FILE ? projectTypesHits(text, file) : [],
  },
  {
    // ADR-0045 clause 2.
    find: (text, file) => (SCRIPT_FILE.test(file) && file !== SELECT_FILE ? selectImportHits(text, file) : []),
  },
  {
    // ADR-0045 clause 1.
    find: (text, file) => (file.endsWith('.tsx') && file !== SELECT_FILE ? nativeSelectHits(text, file) : []),
  },
  {
    // ADR-0049 clause 2.
    find: (text, file) => (file.startsWith(PLUGINS_FOLDER) && SCRIPT_FILE.test(file) ? markupHits(text, file) : []),
  },
  {
    // ADR-0049 clause 7.
    find: (text, file) => (SCRIPT_FILE.test(file) ? moduleSourceHits(text, file) : []),
  },
  {
    // ADR-0071 clause 9. A test is not a plugin view, so it may import EmptyState.
    find: (text, file) =>
      file.startsWith(PLUGINS_FOLDER) && SCRIPT_FILE.test(file) && !TEST_FILE.test(file)
        ? emptyStateHits(text, file)
        : [],
  },
  {
    // ADR-0071 clause 6. A test may build table markup to check DataTable.
    find: (text, file) =>
      file.startsWith(PLUGINS_FOLDER) && SCRIPT_FILE.test(file) && !TEST_FILE.test(file)
        ? tableElementHits(text, file)
        : [],
  },
  {
    // ADR-0072 clause 5.
    find: (text, file) => (file === FOLD_STORE_FILE ? foldStoreHits(text, file) : []),
  },
];

/**
 * The only stylesheets allowed under the scanned folder, relative to it
 * (ADR-0074 clause 2). Every other renderer style is a `stylex.create` object.
 */
export const ALLOWED_STYLESHEETS: ReadonlySet<string> = new Set([
  'styles/tokens.css',
  'styles/base.css',
  'assets/fonts/fonts.css',
  'notes/noteContent.css',
]);

// Vite loads `.CSS` as a stylesheet too.
const STYLESHEET = /\.css$/i;

/**
 * ADR-0074 clause 2: one violation for each `.css` file in `files` that is
 * not in {@link ALLOWED_STYLESHEETS}. `folder` is the scanned folder the
 * paths sit under.
 */
export function findStrayStylesheets(files: readonly string[], folder = '.'): Violation[] {
  return files
    .filter((file) => STYLESHEET.test(file))
    .filter((file) => !ALLOWED_STYLESHEETS.has(path.relative(folder, file).split(path.sep).join('/')))
    .map((file) => ({
      file,
      line: 1,
      message: 'stylesheet outside the allowed four; style renderer code with stylex.create (ADR-0074 clause 2)',
    }));
}

/** {@link findStrayStylesheets} for every file under `folder`. */
export function strayStylesheets(folder = 'src/renderer'): Violation[] {
  return findStrayStylesheets(listFiles(folder), folder);
}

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
 * Every file under `folder`, sorted, paths relative to the working directory.
 * A symlink to a file counts as a file. The walk doesn't follow symlinked
 * folders.
 */
function listFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true, recursive: true })
    .map((entry) => ({ entry, file: path.join(entry.parentPath, entry.name) }))
    .filter(
      ({ entry, file }) =>
        entry.isFile() || (entry.isSymbolicLink() && statSync(file, { throwIfNoEntry: false })?.isFile() === true),
    )
    .map(({ file }) => path.relative(process.cwd(), file).split(path.sep).join('/'))
    .sort();
}

/** Every file under `folder` with its text, as {@link listFiles} lists them. */
export function readSources(folder: string): Source[] {
  return listFiles(folder).map((file) => ({ file, text: readFileSync(file, 'utf8') }));
}

function main(): void {
  const folder = process.argv[2] ?? 'src/renderer';
  const sources = readSources(folder);
  const violations = [
    ...findStrayStylesheets(
      sources.map(({ file }) => file),
      folder,
    ),
    ...findViolations(sources, folder),
  ];
  if (violations.length > 0) {
    console.error(
      `Renderer boundary violations under ${folder} (see ADR-0024, ADR-0025, ADR-0034, ADR-0035, ADR-0038, ADR-0041, ADR-0042, ADR-0045, ADR-0049, ADR-0071, ADR-0072 and ADR-0074):`,
    );
    for (const { file, line, message } of violations) console.error(`${file}:${line}: ${message}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `lint:renderer: no theme detection, @font-face only in ${FONTS_FOLDER}, inline currentColor icons, preview tokens only in the theme picker, no window.open or shell, ${PROJECT_TYPES_NAME} only in ${PROJECT_TYPES_FILE}, ${SELECT_PACKAGE} and native <select> only in ${SELECT_FILE}, no markup sinks in ${PLUGINS_FOLDER}, mermaid only in ${MERMAID_FILE}, no URL imports, no ${EMPTY_STATE_MODULE} in ${PLUGINS_FOLDER}, tables in ${PLUGINS_FOLDER} only through ${DATA_TABLE_MODULE}, no storage or IPC in ${FOLD_STORE_FILE}, no stylesheets but ${[...ALLOWED_STYLESHEETS].join(', ')}, under ${folder}.`,
  );
}

// Node resolves symlinks in the entry module's URL but not in `process.argv[1]`,
// so compare real paths. Otherwise a run through a symlink would skip main().
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
