// Stylelint rule for ADR-0027: a declaration that removes the focus outline
// needs a `:focus-visible` ring for the same selector.
//
// Removal is `none`, `initial` or `unset` in `outline` or `outline-style`, an
// `outline` shorthand with no style keyword (its style resets to `none`), or a
// zero width in `outline` or `outline-width`. A zero width is a zero length or a
// `calc()`, `min()`, `max()` or `clamp()` that evaluates to zero or less, or to
// NaN, since CSS clamps both to zero. ADR-0027 clause 2 counts a math function
// the rule can't evaluate, such as one holding `var()`, as removal. The
// evaluator knows only `px` and unitless numbers, plus zero in any unit.
//
// The ring is a rule whose selector is the removing selector with
// `:focus-visible` added. It must set `outline` with a visible style, or
// `box-shadow`, from a `--focus-ring-*` token, with no literal colour and no
// removal of its own. A later declaration of the same property, or a later
// outline removal, on that selector cancels the ring. The rule trusts the token
// values in `tokens.css`. Inline `.tsx` styles are left to review (ADR-0027
// clause 5).

import valueParser from 'postcss-value-parser';
import stylelint from 'stylelint';
import { findLiteral } from './literalValues.mjs';

export const ruleName = 'repo-dashboard/focus-visible-ring';

export const messages = stylelint.utils.ruleMessages(ruleName, {
  rejected: (selector) =>
    `"${selector}" removes the focus outline, so add a "${ringSelector(selector)}" rule that sets outline or box-shadow from a --focus-ring-* token (ADR-0027)`,
});

const MATH_FUNCTIONS = new Set(['calc', 'min', 'max', 'clamp']);
const RING_PROPERTIES = new Set(['outline', 'box-shadow']);
const OUTLINE_STYLES = new Set(['auto', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset']);
// `initial` and `unset` reset `outline-style` to its initial value, `none`.
const NO_STYLE = new Set(['none', 'initial', 'unset']);
// These take the style from elsewhere, so the shorthand may still draw an outline.
const KEEPS_STYLE = new Set(['inherit', 'revert', 'revert-layer']);

class Unevaluable extends Error {}

/** A number from a word such as `2px`, `-1` or `0em`. Throws for any other unit or word. */
function numberOf(word) {
  const parsed = valueParser.unit(word);
  if (!parsed) throw new Unevaluable(word);
  const number = Number(parsed.number);
  if (number === 0) return 0;
  if (parsed.unit === '' || parsed.unit.toLowerCase() === 'px') return number;
  throw new Unevaluable(word);
}

/** Splits a function's arguments at top-level commas. */
function argumentsOf(nodes) {
  const args = [[]];
  for (const node of nodes) {
    if (node.type === 'div' && node.value === ',') args.push([]);
    else args.at(-1).push(node);
  }
  return args;
}

/** Evaluates `+`, `-`, `*` and `/` over numbers and nested math functions or brackets. */
function evaluateSum(nodes) {
  const tokens = [];
  for (const node of nodes) {
    if (node.type === 'space' || node.type === 'comment') continue;
    if (node.type === 'div' && node.value === '/') tokens.push('/');
    else if (node.type === 'word' && ['+', '-', '*', '/'].includes(node.value)) tokens.push(node.value);
    else if (node.type === 'word') tokens.push(numberOf(node.value));
    else if (node.type === 'function') tokens.push(evaluateFunction(node));
    else throw new Unevaluable(valueParser.stringify(node));
  }
  let index = 0;
  const operand = () => {
    const token = tokens[index++];
    if (typeof token !== 'number') throw new Unevaluable(String(token));
    return token;
  };
  const product = () => {
    let value = operand();
    while (tokens[index] === '*' || tokens[index] === '/') {
      const operator = tokens[index++];
      value = operator === '*' ? value * operand() : value / operand();
    }
    return value;
  };
  let value = product();
  while (tokens[index] === '+' || tokens[index] === '-') {
    const operator = tokens[index++];
    value = operator === '+' ? value + product() : value - product();
  }
  if (index !== tokens.length) throw new Unevaluable(String(tokens[index]));
  return value;
}

/** Evaluates a math function, or a bare bracket inside one. Throws for `var()` and every other function. */
function evaluateFunction(node) {
  const name = node.value.toLowerCase();
  if (name === '') return evaluateSum(node.nodes);
  if (!MATH_FUNCTIONS.has(name)) throw new Unevaluable(name);
  const args = argumentsOf(node.nodes).map(evaluateSum);
  if (name === 'calc' && args.length === 1) return args[0];
  if (name === 'min' && args.length > 0) return Math.min(...args);
  if (name === 'max' && args.length > 0) return Math.max(...args);
  if (name === 'clamp' && args.length === 3) return Math.max(args[0], Math.min(args[1], args[2]));
  throw new Unevaluable(name);
}

/** True for a zero length, or a math function that is zero or less, NaN, or can't be evaluated. */
function isZeroWidth(node) {
  if (node.type === 'word') {
    const parsed = valueParser.unit(node.value);
    return Boolean(parsed) && Number(parsed.number) === 0;
  }
  if (node.type !== 'function' || !MATH_FUNCTIONS.has(node.value.toLowerCase())) return false;
  try {
    return !(evaluateFunction(node) > 0);
  } catch (error) {
    if (error instanceof Unevaluable) return true;
    throw error;
  }
}

const wordsOf = (nodes) => nodes.filter((node) => node.type === 'word').map((node) => node.value.toLowerCase());

/** True when `prop: value` turns off the outline. */
function removesOutline(prop, value) {
  const property = prop.toLowerCase();
  if (property !== 'outline' && property !== 'outline-style' && property !== 'outline-width') return false;
  const { nodes } = valueParser(value);
  const words = wordsOf(nodes);
  if (property !== 'outline-width' && words.some((word) => NO_STYLE.has(word))) return true;
  if (property !== 'outline-style' && nodes.some(isZeroWidth)) return true;
  if (property !== 'outline') return false;
  // A shorthand with no style keyword resets the style to `none`, unless a
  // `var()` may hold the style.
  const namesStyle = words.some((word) => OUTLINE_STYLES.has(word) || KEEPS_STYLE.has(word));
  const usesVar = nodes.some((node) => node.type === 'function' && node.value.toLowerCase() === 'var');
  return !namesStyle && !usesVar;
}

function usesFocusRingToken(value) {
  let found = false;
  valueParser(value).walk((node) => {
    if (node.type === 'function' && node.value.toLowerCase() === 'var' && node.nodes[0]?.value.startsWith('--focus-ring-')) {
      found = true;
    }
  });
  return found;
}

/** True when `prop: value` draws a focus ring from the `--focus-ring-*` tokens. */
function drawsRing(prop, value) {
  const property = prop.toLowerCase();
  return (
    RING_PROPERTIES.has(property) &&
    usesFocusRingToken(value) &&
    findLiteral(property, value) === null &&
    !removesOutline(property, value) &&
    (property !== 'outline' || wordsOf(valueParser(value).nodes).some((word) => OUTLINE_STYLES.has(word)))
  );
}

// Whitespace around combinators and runs of whitespace don't change what a
// selector matches, so `.a>.b` and `.a > .b` share one ring. A single space is
// a descendant combinator, so it stays.
const normalise = (selector) =>
  selector
    .replace(/\s*([>+~,])\s*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

// `S:focus-visible:focus-visible` matches what `S:focus-visible` does, so a
// removal on a `:focus-visible` selector looks for its ring on that same selector.
function ringSelector(selector) {
  const base = normalise(selector);
  return base.endsWith(':focus-visible') ? base : `${base}:focus-visible`;
}

const rule = (primary) => (root, result) => {
  const valid = stylelint.utils.validateOptions(result, ruleName, {
    actual: primary,
    possible: [true],
  });
  if (!valid) return;

  // Source order stands in for the cascade: a ring counts only if no later
  // declaration on its selector sets its property again or removes the outline.
  let position = 0;
  const lastSet = new Map();
  const lastRemoval = new Map();
  const candidates = [];
  const removals = [];
  root.walkRules((cssRule) => {
    const selectors = cssRule.selectors.map(normalise);
    for (const decl of cssRule.nodes) {
      if (decl.type !== 'decl') continue;
      position += 1;
      const property = decl.prop.toLowerCase();
      const removes = removesOutline(property, decl.value);
      const draws = drawsRing(property, decl.value);
      for (const selector of selectors) {
        if (RING_PROPERTIES.has(property)) lastSet.set(`${selector} ${property}`, position);
        if (removes) lastRemoval.set(selector, position);
        if (draws) candidates.push({ selector, property, position });
      }
      if (removes) removals.push({ decl, selectors: cssRule.selectors });
    }
  });
  const rings = new Set(
    candidates
      .filter(
        ({ selector, property, position: at }) =>
          lastSet.get(`${selector} ${property}`) === at &&
          (property !== 'outline' || (lastRemoval.get(selector) ?? 0) < at),
      )
      .map(({ selector }) => selector),
  );

  for (const { decl, selectors } of removals) {
    for (const selector of selectors) {
      if (rings.has(ringSelector(selector))) continue;
      stylelint.utils.report({
        ruleName,
        result,
        node: decl,
        message: messages.rejected(normalise(selector)),
      });
    }
  }
};

rule.ruleName = ruleName;
rule.messages = messages;

export default stylelint.createPlugin(ruleName, rule);
