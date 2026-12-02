// @vitest-environment jsdom

// The Fetch on refresh help that R-73 and ADR-0038 clause 7 name. It checks
// that the dialog shows the README section bundled with the app without any
// network request, that the bundled copy matches README.md, that no file under
// src/ holds a hand-written copy (clause 1), and that the link and dialog never
// open a page or name a remote URL (clause 4).

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractFetchHelpSection } from '../../scripts/fetchHelpSection.mts';
import { FetchHelpDialog } from '../../src/renderer/components/FetchHelpDialog';
import { toFetchHelpBlocks, type FetchHelpBlock } from '../../src/renderer/components/fetchHelpBlocks';
import { FETCH_HELP_MARKDOWN } from '../../src/renderer/fetchHelpSection';

const README_SECTION = extractFetchHelpSection(readFileSync('README.md', 'utf8'));

/** The text a reader sees for `blocks`, with all Markdown syntax gone. */
function blocksText(blocks: readonly FetchHelpBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.kind) {
        case 'heading':
        case 'paragraph':
          return block.content.map((part) => part.text).join('');
        case 'code':
          return block.text;
        case 'bulletList':
        case 'numberedList':
          return block.items.map(blocksText).join(' ');
      }
    })
    .join(' ');
}

/** Section lines long enough that finding one elsewhere means someone copied it. */
function copyableLines(section: string): string[] {
  return section
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 30);
}

/** Each file in `files` that holds one of `sectionLines`, with the line it holds. */
function findCopiedLines(
  files: readonly { file: string; text: string }[],
  sectionLines: readonly string[],
): { file: string; line: string }[] {
  return files.flatMap(({ file, text }) =>
    sectionLines.filter((line) => text.includes(line)).map((line) => ({ file, line })),
  );
}

function filesUnder(folder: string): { file: string; text: string }[] {
  return readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
    .map((file) => ({ file, text: readFileSync(file, 'utf8') }));
}

const OPENERS = new Set(['openPath', 'openExternal']);

/**
 * Each place in `sourceText` that could open a page or file, or names a web
 * address: a call or property access named `openPath` or `openExternal`,
 * `window.open` in any form, or a string or template literal holding
 * `http://` or `https://`.
 */
function findForbiddenCalls(sourceText: string, fileName: string): string[] {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const where = (node: ts.Node) => `${fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && OPENERS.has(node.expression.text)) {
      found.push(`${where(node)}: ${node.expression.text}`);
    }
    const access = ts.isPropertyAccessExpression(node)
      ? { owner: node.expression, name: node.name.text }
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        ? { owner: node.expression, name: node.argumentExpression.text }
        : null;
    if (access && OPENERS.has(access.name)) found.push(`${where(node)}: ${access.name}`);
    if (access?.name === 'open' && /(^|\.)window$/.test(access.owner.getText(source))) {
      found.push(`${where(node)}: window.open`);
    }
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      /https?:\/\//.test(node.text)
    ) {
      found.push(`${where(node)}: web address`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('Fetch on refresh help', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders the bundled section offline and makes no network request', () => {
    const calls: string[] = [];
    const recorder = (name: string) =>
      class {
        constructor(...args: unknown[]) {
          calls.push(`new ${name}(${args.map(String).join(', ')})`);
        }
      };
    vi.stubGlobal(
      'fetch',
      vi.fn((...args: unknown[]) => {
        calls.push(`fetch(${args.map(String).join(', ')})`);
        return new Promise(() => {});
      }),
    );
    vi.stubGlobal('XMLHttpRequest', recorder('XMLHttpRequest'));
    vi.stubGlobal('WebSocket', recorder('WebSocket'));
    vi.stubGlobal('EventSource', recorder('EventSource'));

    render(createElement(FetchHelpDialog, { open: true, onClose: () => {} }));

    const dialog = screen.getByRole('dialog');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Set up git access before Fetch on refresh');
    const firstLine = FETCH_HELP_MARKDOWN.split(/\r?\n/).find((line) => line.trim() !== '')!;
    const firstLineText = blocksText(toFetchHelpBlocks(firstLine)).trim();
    expect(firstLineText.length).toBeGreaterThan(0);
    expect(screen.getByTestId('fetch-help-body').textContent).toContain(firstLineText);
    expect(dialog.querySelectorAll('img, a')).toHaveLength(0);
    expect(calls).toEqual([]);
  });

  it('bundles exactly the README.md section', () => {
    expect(FETCH_HELP_MARKDOWN).toBe(README_SECTION);
  });

  it('finds no hand-written copy of the section under src/', () => {
    const lines = copyableLines(README_SECTION);
    expect(lines.length).toBeGreaterThan(0);
    expect(findCopiedLines(filesUnder('src'), lines)).toEqual([]);
  });

  it('reports a file that holds a copied section line', () => {
    const [line] = copyableLines(README_SECTION) as [string];
    const fixture = { file: 'src/renderer/copy.ts', text: `export const HELP = ${JSON.stringify(line)};\n` };
    expect(findCopiedLines([fixture], copyableLines(README_SECTION))).toEqual([{ file: fixture.file, line }]);
    expect(findCopiedLines([{ file: fixture.file, text: line.slice(0, 29) }], [line])).toEqual([]);
  });

  it('never opens a page or names a web address from the link or the dialog', () => {
    for (const file of ['src/renderer/components/FetchHelpLink.tsx', 'src/renderer/components/FetchHelpDialog.tsx']) {
      expect(findForbiddenCalls(readFileSync(file, 'utf8'), file)).toEqual([]);
    }
  });

  it('reports window.open, openPath, openExternal and web addresses in a sample', () => {
    expect(findForbiddenCalls("window.open('x');", 'sample.ts')).toEqual(['sample.ts:1: window.open']);
    const sample = [
      "globalThis.window['open']('x');",
      'shell.openExternal(url);',
      'openPath(file);',
      "const a = 'http://example.com';",
      'const b = `https://${host}/readme`;',
      "window.close(); shell.showItemInFolder('x'); const c = 'httpx';",
    ].join('\n');
    expect(findForbiddenCalls(sample, 'sample.tsx')).toEqual([
      'sample.tsx:1: window.open',
      'sample.tsx:2: openExternal',
      'sample.tsx:3: openPath',
      'sample.tsx:4: web address',
      'sample.tsx:5: web address',
    ]);
  });
});
