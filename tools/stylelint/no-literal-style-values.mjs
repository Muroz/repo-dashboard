// Stylelint rule for ADR-0017 clause 3. A listed property may hold only:
// - `var(...)`;
// - `0`, `100%`, `auto`, `inherit`, `currentColor` or `none`;
// - unitless numbers inside `calc()`, `min()`, `max()` or `clamp()`;
// - bare names in `transition` and `animation`, such as `opacity` or `linear`;
// - in `border`, `outline`, `text-decoration` and `column-rule`, whose colour
//   must still be a token: lengths, numbers, width and line-style keywords,
//   the `text-decoration-line` keywords `underline`, `overline` and
//   `line-through`, and `wavy` and `from-font`.
// The rule skips every descriptor inside `@font-face`.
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
    // Descriptors in `@font-face`, such as `font-family` naming the face
    // assets/fonts/fonts.css declares (ADR-0024), describe a face, not a style value.
    if (decl.parent?.type === 'atrule' && decl.parent.name.toLowerCase() === 'font-face') return;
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
