# ADR-0027: A stylelint rule, not a unit test, refuses any outline removal that has no matching :focus-visible ring

Date: 2026-12-01
Applies to: src/renderer/**, tools/stylelint/**

## Status
Accepted

## Relations
- Amends [ADR-0017](0017-every-style-value-comes-from-semantic-tokens-in-on.md) clause 7
- Related to [ADR-0023](0023-every-var-name-in-the-renderer-names-a-custom-prop.md)

## Context
R-62, feedback items 5 and 32, and the owner's note on T-044. ADR-0017 clause 7 forbids removing a control's focus outline without a `:focus-visible` ring. T-035 enforced this with a checker inside `test/unit/focusRing.static.test.ts`. That checker missed math functions that resolve to zero unless every argument was a literal zero. The owner chose option A for question 2: move the checker into a stylelint rule beside the token rules, delete the unit test, and evaluate math functions.

## Decision
1. `tools/stylelint/focus-visible-ring.mjs` defines a rule, registered in `stylelint.config.mjs`, that reports every declaration under `src/renderer` that removes an outline for a selector with no matching `:focus-visible` rule (enforced by `pnpm run lint:styles`).
2. These count as removing an outline: `outline: none`, `outline: 0`, `outline-style: none`, `outline-width: 0`, and any `calc()`, `min()`, `max()` or `clamp()` that evaluates to zero. A math function the rule can't evaluate, such as one containing `var()`, counts as removal (enforced by `test/unit/focusVisibleRing.rule.test.ts`).
3. A `:focus-visible` rule matches when its selector is the removing selector with `:focus-visible` added, and it sets `outline` or `box-shadow` from a `--focus-ring-*` token (enforced by `pnpm run lint:styles`).
4. `test/unit/focusRing.static.test.ts` is deleted, and no other test repeats its checker.
5. Inline styles in `.tsx` files are outside the rule. Any outline removal there is judged in review against ADR-0017 clause 7.

## Consequences
Easier: the check runs with the other style rules, reports the file and line in the editor, and catches computed zeros. Harder: an intentional outline removal now needs a written `:focus-visible` rule, even where another element shows focus. Inline styles still rely on review.
