// Finds literal style values in a `.tsx` file (ADR-0017 clause 3). It checks
// two places a component writes styles: `style={{ ... }}` props and the
// objects passed to `stylex.create(...)`, which are this project's component
// stylesheets. Property names are camelCase; the value rule is the stylelint
// rule's, from tools/stylelint/literalValues.mjs.

import ts from 'typescript';
import { findLiteral, isCheckedProperty, toKebabCase } from '../../../tools/stylelint/literalValues.mjs';

export interface StyleLiteral {
  line: number;
  property: string;
  literal: string;
}

function propertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return null;
}

/**
 * The text of a literal value. Each `${...}` reads as `0`, which the rule
 * allows on its own, so `${n}px` still fails and `var(--space-${n})` passes.
 */
function literalText(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return node.text;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) {
    return `-${node.operand.text}`;
  }
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map((span) => `0${span.literal.text}`).join('');
  }
  return null;
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  return current;
}

export function findStyleLiterals(fileName: string, source: string): StyleLiteral[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: StyleLiteral[] = [];

  const report = (node: ts.Node, property: string, literal: string) => {
    found.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, property, literal });
  };

  // A checked property's value: a literal, a ternary of values, or a StyleX
  // condition object such as `{ default: ..., ':hover': ... }`.
  const checkValue = (property: string, node: ts.Expression): void => {
    const value = unwrap(node);
    const text = literalText(value);
    if (text !== null) {
      const literal = findLiteral(property, text);
      if (literal !== null) report(value, property, literal);
    } else if (ts.isConditionalExpression(value)) {
      checkValue(property, value.whenTrue);
      checkValue(property, value.whenFalse);
    } else if (ts.isObjectLiteralExpression(value)) {
      for (const member of value.properties) {
        if (ts.isPropertyAssignment(member)) checkValue(property, member.initializer);
      }
    }
  };

  const checkStyleObject = (node: ts.Expression): void => {
    const value = unwrap(node);
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
      if (ts.isBlock(value.body)) {
        value.body.forEachChild(function visitReturns(child): void {
          if (ts.isReturnStatement(child) && child.expression) checkStyleObject(child.expression);
          else if (!ts.isFunctionLike(child)) child.forEachChild(visitReturns);
        });
      } else {
        checkStyleObject(value.body);
      }
      return;
    }
    if (!ts.isObjectLiteralExpression(value)) return;
    for (const member of value.properties) {
      if (!ts.isPropertyAssignment(member)) continue;
      const name = propertyName(member.name);
      if (name === null) continue;
      const property = toKebabCase(name);
      if (isCheckedProperty(property)) checkValue(property, member.initializer);
      else checkStyleObject(member.initializer);
    }
  };

  const visit = (node: ts.Node): void => {
    if (
      ts.isJsxAttribute(node) &&
      node.name.getText(file) === 'style' &&
      node.initializer &&
      ts.isJsxExpression(node.initializer) &&
      node.initializer.expression
    ) {
      checkStyleObject(node.initializer.expression);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'create' &&
      node.expression.expression.getText(file) === 'stylex'
    ) {
      const [namespaces] = node.arguments;
      if (namespaces && ts.isObjectLiteralExpression(namespaces)) {
        for (const member of namespaces.properties) {
          if (ts.isPropertyAssignment(member)) checkStyleObject(member.initializer);
        }
      }
    }
    node.forEachChild(visit);
  };

  visit(file);
  return found;
}
