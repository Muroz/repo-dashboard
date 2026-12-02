// ADR-0035 clauses 4 and 5, read from the source of the theme picker: the
// Light swatch styles use only `--theme-preview-light-*`, the Dark ones only
// `--theme-preview-dark-*`, and the picker never asks which theme is showing.
// `ThemePicker.layout.test.tsx` checks the drawn colours.

import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const PICKER = 'src/renderer/components/ThemePicker.tsx';
const VAR_NAME = /var\(\s*(--[\w-]+)/g;

/** The `var()` names in each `stylex.create` namespace, keyed by namespace. */
function namespaceVars(source: string): Map<string, string[]> {
  const file = ts.createSourceFile('picker.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Map<string, string[]>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'create' &&
      node.expression.expression.getText(file) === 'stylex'
    ) {
      const [namespaces] = node.arguments;
      if (namespaces && ts.isObjectLiteralExpression(namespaces)) {
        for (const space of namespaces.properties) {
          if (!ts.isPropertyAssignment(space)) continue;
          const names = [...space.initializer.getText(file).matchAll(VAR_NAME)].map((match) => match[1]!);
          found.set(space.name.getText(file), names);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(file);
  return found;
}

/**
 * Problems with the preview token use: a namespace that mixes preview tokens
 * with anything else, or whose name doesn't say which theme it draws.
 */
function previewProblems(spaces: ReadonlyMap<string, string[]>): string[] {
  const problems: string[] = [];
  for (const [space, names] of spaces) {
    const previews = names.filter((name) => name.startsWith('--theme-preview-'));
    if (previews.length === 0) continue;
    const theme = space.startsWith('light') ? 'light' : space.startsWith('dark') ? 'dark' : null;
    if (theme === null) problems.push(`${space}: preview tokens outside a light or dark namespace`);
    for (const name of names) {
      if (theme !== null && !name.startsWith(`--theme-preview-${theme}-`)) problems.push(`${space}: ${name}`);
    }
  }
  return problems;
}

const previewsIn = (spaces: ReadonlyMap<string, string[]>, theme: string) =>
  [...spaces.values()]
    .flat()
    .filter((name) => name.startsWith(`--theme-preview-${theme}-`))
    .sort();

describe('ThemePicker source', () => {
  const source = readFileSync(PICKER, 'utf8');
  const spaces = namespaceVars(source);

  it('draws the Light swatch only from light previews and the Dark swatch only from dark previews', () => {
    expect(previewProblems(spaces)).toEqual([]);
  });

  it.each(['light', 'dark'])('uses all four %s preview tokens', (theme) => {
    expect(previewsIn(spaces, theme)).toEqual(
      ['accent', 'border', 'surface', 'text'].map((name) => `--theme-preview-${theme}-${name}`),
    );
  });

  it('rings the checked card with the accent token', () => {
    expect(spaces.get('checked')).toEqual(['--color-accent']);
  });

  it('gives each radio the shared :focus-visible ring', () => {
    expect(source).toMatch(/type="radio"[\s\S]*?controlStyles\.focusRing/);
  });

  it('never asks the system which theme is showing', () => {
    expect(source).not.toMatch(/matchMedia|nativeTheme/);
  });

  describe('the check itself', () => {
    const check = (body: string) => previewProblems(namespaceVars(`stylex.create({ ${body} });`));

    it.each([
      ["lightX: { color: 'var(--theme-preview-dark-text)' }", ['lightX: --theme-preview-dark-text']],
      ["darkX: { color: 'var(--theme-preview-light-text)' }", ['darkX: --theme-preview-light-text']],
      [
        "lightX: { color: 'var(--theme-preview-light-text)', borderColor: 'var(--color-border)' }",
        ['lightX: --color-border'],
      ],
      ["swatch: { color: 'var(--theme-preview-light-text)' }", ['swatch: preview tokens outside a light or dark namespace']],
      ["lightX: { color: { default: 'var(--theme-preview-light-text)', ':hover': 'var(--color-text)' } }", ['lightX: --color-text']],
    ])('flags %s', (body, expected) => {
      expect(check(body)).toEqual(expected);
    });

    it('passes namespaces that keep to their own theme', () => {
      expect(
        check("lightX: { color: 'var(--theme-preview-light-text)' }, darkX: { color: 'var(--theme-preview-dark-text)' }"),
      ).toEqual([]);
    });
  });
});
