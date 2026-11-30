// Stylelint rule for ADR-0017 clause 3. A listed property may hold only:
// - `var(...)`;
// - `0`, `100%`, `auto`, `inherit`, `currentColor` or `none`;
// - unitless numbers inside `calc()`, `min()`, `max()` or `clamp()`;
// - bare names in `transition` and `animation`, such as `opacity` or `linear`;
// - lengths and width or line-style keywords in `border`, `outline`,
//   `text-decoration` and `column-rule`, whose colour must still be a token.
// literalValues.mjs holds the property list and the value check.

import stylelint from 'stylelint';
import { findLiteral, isCheckedProperty } from './literalValues.mjs';

export const ruleName = 'repo-dashboard/no-literal-style-values';

const messages = stylelint.utils.ruleMessages(ruleName, {
  rejected: (property, literal) =>
    `Use a token from src/renderer/styles/tokens.css for "${property}", not the literal "${literal}" (ADR-0017 clause 3)`,
});

const rule = (primary) => (root, result) => {
  const valid = stylelint.utils.validateOptions(result, ruleName, {
    actual: primary,
    possible: [true],
  });
  if (!valid) return;
  root.walkDecls((decl) => {
    if (!isCheckedProperty(decl.prop)) return;
    const literal = findLiteral(decl.prop, decl.value);
    if (literal === null) return;
    stylelint.utils.report({
      ruleName,
      result,
      node: decl,
      message: messages.rejected(decl.prop, literal),
      word: literal,
    });
  });
};

rule.ruleName = ruleName;
rule.messages = messages;

export default stylelint.createPlugin(ruleName, rule);
