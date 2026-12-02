// Every modal dialog takes its backdrop and panel from one stylesheet,
// `src/renderer/components/dialogStyles.ts`. The panel uses the raised surface,
// a radius token and a shadow token, and the backdrop uses `--color-overlay`
// (ADR-0017 clauses 2 and 3). The test reads the stylesheet's source, then
// checks that each Radix Dialog or AlertDialog in the renderer uses it.

import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { findStyleLiterals } from './helpers/inlineStyleLiterals';
import { rendererFiles } from './helpers/rendererFiles';

const STYLESHEET = 'src/renderer/components/dialogStyles.ts';

/** The string or number value of each `namespace.property` in the file's `stylex.create` call. */
function declarations(source: string): Map<string, string> {
  const file = ts.createSourceFile('styles.ts', source, ts.ScriptTarget.Latest, true);
  const found = new Map<string, string>();
  const name = (node: ts.PropertyName) => (ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : node.getText(file));
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'create' &&
      node.expression.expression.getText(file) === 'stylex'
    ) {
      const [namespaces] = node.arguments;
      if (namespaces && ts.isObjectLiteralExpression(namespaces)) {
        for (const space of namespaces.properties) {
          if (!ts.isPropertyAssignment(space) || !ts.isObjectLiteralExpression(space.initializer)) continue;
          for (const member of space.initializer.properties) {
            if (!ts.isPropertyAssignment(member)) continue;
            const value = member.initializer;
            const text = ts.isStringLiteral(value) || ts.isNumericLiteral(value) ? value.text : value.getText(file);
            found.set(`${name(space.name)}.${name(member.name)}`, text);
          }
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(file);
  return found;
}

const DIALOG_PART = /^(Alert)?Dialog\.(Overlay|Content)$/;

/** Each Radix Overlay or Content element in `source` whose props lack the shared style. */
function unstyledDialogParts(source: string): string[] {
  const file = ts.createSourceFile('view.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const missing: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(file);
      const part = DIALOG_PART.exec(tag)?.[2];
      if (part !== undefined) {
        const wanted = part === 'Overlay' ? 'dialogStyles.overlay' : 'dialogStyles.panel';
        if (!node.attributes.getText(file).includes(wanted)) {
          missing.push(`${tag} (line ${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1})`);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(file);
  return missing;
}

describe('dialog stylesheet', () => {
  const source = readFileSync(STYLESHEET, 'utf8');
  const styles = declarations(source);

  it('dims the page with the overlay token', () => {
    expect(styles.get('overlay.backgroundColor')).toBe('var(--color-overlay)');
  });

  it('draws the panel on the raised surface with a radius and a shadow token', () => {
    expect(styles.get('panel.backgroundColor')).toBe('var(--color-surface-raised)');
    expect(styles.get('panel.borderRadius')).toMatch(/^var\(--radius-[a-z0-9]+\)$/);
    expect(styles.get('panel.boxShadow')).toMatch(/^var\(--shadow-[a-z0-9]+\)$/);
    expect(styles.get('panel.color')).toBe('var(--color-text)');
    expect(styles.get('panel.fontFamily')).toBe('var(--font-family-sans)');
  });

  it('holds no literal colour, size, radius, shadow, duration or spacing', () => {
    expect(styles.size).toBeGreaterThan(0);
    expect(findStyleLiterals(STYLESHEET, source)).toEqual([]);
  });

  it('is the stylesheet of every dialog in the renderer', () => {
    const dialogs = rendererFiles(['.tsx']).filter((file) => /<(Alert)?Dialog\.Content\b/.test(readFileSync(file, 'utf8')));
    expect(dialogs).toEqual(
      expect.arrayContaining([
        'src/renderer/components/FetchHelpDialog.tsx',
        'src/renderer/components/LegendDialog.tsx',
        'src/renderer/components/UpdateButton.tsx',
        'src/renderer/notes/NoteDialog.tsx',
        'src/renderer/views/OrphanedNotes.tsx',
      ]),
    );
    const offenders = dialogs.flatMap((file) =>
      unstyledDialogParts(readFileSync(file, 'utf8')).map((where) => `${file}: ${where}`),
    );
    expect(offenders).toEqual([]);
  });

  it('flags an Overlay or Content that skips the shared styles', () => {
    const source = `
      <Dialog.Overlay {...stylex.props(dialogStyles.overlay)} />;
      <AlertDialog.Overlay {...stylex.props(styles.overlay)} />;
      <Dialog.Content {...stylex.props(dialogStyles.panel, dialogStyles.wide)}>x</Dialog.Content>;
      <AlertDialog.Content {...stylex.props(styles.dialog)}>x</AlertDialog.Content>;`;
    expect(unstyledDialogParts(source)).toEqual(['AlertDialog.Overlay (line 3)', 'AlertDialog.Content (line 5)']);
  });
});
