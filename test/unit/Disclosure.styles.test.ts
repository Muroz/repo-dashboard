// ADR-0019 clause 6: the Disclosure region times its height transition with
// the motion tokens and nothing else. Its stylesheet is the `stylex.create`
// call in Disclosure.tsx, read here from source.

import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const DISCLOSURE = 'src/renderer/components/Disclosure.tsx';

interface Declaration {
  /** The `stylex.create` namespace, such as `region`. */
  namespace: string;
  property: string;
  value: string;
}

/** Every string or number value in the file's `stylex.create` objects, condition objects included. */
function styleDeclarations(source: string): Declaration[] {
  const file = ts.createSourceFile('styles.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Declaration[] = [];
  const name = (node: ts.PropertyName) => (ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : node.getText(file));

  const collect = (namespace: string, property: string, node: ts.Expression) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isNumericLiteral(node)) {
      found.push({ namespace, property, value: node.text });
    } else if (ts.isObjectLiteralExpression(node)) {
      for (const member of node.properties) {
        if (ts.isPropertyAssignment(member)) collect(namespace, property, member.initializer);
      }
    } else if (node.kind !== ts.SyntaxKind.NullKeyword) {
      found.push({ namespace, property, value: node.getText(file) });
    }
  };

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
            if (ts.isPropertyAssignment(member)) collect(name(space.name), name(member.name), member.initializer);
          }
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(file);
  return found;
}

const DURATION = /(^|[^\w-])(\d*\.)?\d+m?s\b/;
const EASING = /cubic-bezier|steps\(|(^|[^\w-])(ease(-in|-out|-in-out)?|linear|step-start|step-end)\b/;
// The content's clip lifts once the height transition ends, so its delay is
// the same medium duration token.
const ALLOWED = new Set([
  'transitionDuration=var(--motion-duration-medium)',
  'transitionTimingFunction=var(--motion-easing-standard)',
  'transitionDelay=var(--motion-duration-medium)',
  'transitionBehavior=allow-discrete',
]);

/** Each motion value other than the two allowed tokens, as `property=value`. */
function strayMotion(declarations: readonly Declaration[]): string[] {
  return declarations
    .filter(({ property, value }) => {
      const key = `${property}=${value}`;
      if (ALLOWED.has(key)) return false;
      const motionProperty = /^(transition|animation)/.test(property) && property !== 'transitionProperty';
      return motionProperty || DURATION.test(value) || EASING.test(value);
    })
    .map(({ property, value }) => `${property}=${value}`);
}

describe('Disclosure stylesheet', () => {
  const source = readFileSync(DISCLOSURE, 'utf8');
  const declarations = styleDeclarations(source);
  const region = declarations.filter((declaration) => declaration.namespace === 'region');

  it('animates the region height with the medium duration token and the standard easing token', () => {
    expect(region).toEqual(
      expect.arrayContaining([
        { namespace: 'region', property: 'transitionProperty', value: 'grid-template-rows' },
        { namespace: 'region', property: 'transitionDuration', value: 'var(--motion-duration-medium)' },
        { namespace: 'region', property: 'transitionTimingFunction', value: 'var(--motion-easing-standard)' },
        { namespace: 'region', property: 'gridTemplateRows', value: '0fr' },
      ]),
    );
    expect(declarations).toContainEqual({ namespace: 'open', property: 'gridTemplateRows', value: '1fr' });
  });

  it('holds no other duration, easing, transition or animation value', () => {
    expect(declarations.length).toBeGreaterThan(0);
    expect(strayMotion(declarations)).toEqual([]);
    expect(declarations.filter(({ property }) => property === 'transitionDuration')).toHaveLength(1);
    expect(declarations.filter(({ property }) => property === 'transitionTimingFunction')).toHaveLength(1);
  });

  it('sets no inline style, so the stylesheet above is the only one', () => {
    expect(source).not.toMatch(/\bstyle=\{/);
  });

  describe('the check itself', () => {
    const stray = (body: string) => strayMotion(styleDeclarations(`stylex.create({ a: { ${body} } });`));

    it.each([
      ["transitionDuration: '200ms'", 'transitionDuration=200ms'],
      ["transitionDuration: 'var(--motion-duration-fast)'", 'transitionDuration=var(--motion-duration-fast)'],
      ["transitionTimingFunction: 'ease-in-out'", 'transitionTimingFunction=ease-in-out'],
      ["transition: 'opacity var(--motion-duration-medium)'", 'transition=opacity var(--motion-duration-medium)'],
      ["animationName: 'spin'", 'animationName=spin'],
      ["transitionDelay: '0.1s'", 'transitionDelay=0.1s'],
      ["transitionDelay: 'var(--motion-duration-fast)'", 'transitionDelay=var(--motion-duration-fast)'],
      ["opacity: { default: null, ':hover': 'cubic-bezier(0, 0, 1, 1)' }", 'opacity=cubic-bezier(0, 0, 1, 1)'],
      ["animationTimingFunction: 'linear'", 'animationTimingFunction=linear'],
    ])('flags %s', (body, expected) => {
      expect(stray(body)).toEqual([expected]);
    });

    it.each([
      "transitionDuration: 'var(--motion-duration-medium)'",
      "transitionTimingFunction: 'var(--motion-easing-standard)'",
      "transitionProperty: 'grid-template-rows'",
      "transitionDelay: 'var(--motion-duration-medium)'",
      "transitionBehavior: 'allow-discrete'",
      "outlineWidth: 'var(--focus-ring-width)'",
      "gridTemplateRows: '0fr'",
    ])('allows %s', (body) => {
      expect(stray(body)).toEqual([]);
    });
  });
});
