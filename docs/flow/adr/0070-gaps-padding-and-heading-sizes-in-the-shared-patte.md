---
status: accepted
date: 2026-12-31
applies-to: [src/renderer/styles/tokens.css, src/renderer/components/patterns/**, src/renderer/plugins/**, src/renderer/views/**, src/renderer/components/repoCard/**, test/unit/tokens.layout.test.ts, test/unit/documentBlock.test.tsx]
relations:
  - kind: related-to
    adr: ADR-0017
  - kind: related-to
    adr: ADR-0023
  - kind: related-to
    adr: ADR-0049
  - kind: related-to
    adr: ADR-0071
  - kind: related-to
    adr: ADR-0073
  - kind: amended-by
    adr: ADR-0074
    clauses: [3]
  - kind: amended-by
    adr: ADR-0075
    clauses: [3, 4, 5, 7, 9]
  - kind: amended-by
    adr: ADR-0077
    clauses: [6]
---

# Gaps, padding and heading sizes in the shared patterns and the layout fixes come only from four semantic layout tokens and one heading ramp in tokens.css, document headings included

## Context
R-177 adds four semantic spacing tokens on top of the spacing scale:
- section gap, 24px
- group gap, 12px
- item gap, 4 to 8px
- panel padding, 16px

R-178 adds one app-owned heading ramp of page title, section heading and group label, drawn from the R-51 type scale. The ramp also holds document heading tokens `--font-size-doc-h1` to `--font-size-doc-h4`, with h5 and h6 using the h4 token. Doc h1 is no larger than the group label, and each later level is smaller than the one before. The shared page patterns (R-180) and the layout fixes in R-182 to R-193 must use these tokens and only this ramp. R-184 asks that Markdown headings inside a page never outrank the page's own headings, and that they render one level smaller using only the ramp's document heading tokens. R-185 asks for a 72-character line length and a looser line height in documents.

The owner chose a lint rule to keep the tokens in use (question 6, answer A). The owner's notes defer that rule (R-179, RD-204, RD-205, RD-219, RD-229) and the move of every other folder to the tokens (R-198, RD-217, RD-218) to later. The owner's note on the RD-205 conflict puts the document heading levels in the ramp as their own tokens, so the document heading work uses only ramp tokens and clause 4 holds unchanged.

ADR-0017 already keeps literal values out of component styles. It still lets a view pick any raw scale step such as `--space-5` or `--font-size-lg`, and the spacing and heading drift in the feedback came from that freedom. Without a decision, the new patterns and fixes would pick their own steps again. A document's H1 could also come out larger than the group label or the page title.

## Decision
1. `src/renderer/styles/tokens.css` declares four layout tokens: `--space-section` (24px), `--space-group` (12px), `--space-item` (from 4px to 8px) and `--space-panel` (16px). Each one refers to a spacing-scale step and is never a new literal (enforced by `test/unit/tokens.layout.test.ts`, which a task creates to parse `tokens.css`, and by `pnpm run lint:vars`).
2. `src/renderer/styles/tokens.css` declares the heading ramp's three levels as size and weight pairs: `--font-size-page-title` with `--font-weight-page-title`, `--font-size-section-heading` with `--font-weight-section-heading`, and `--font-size-group-label` with `--font-weight-group-label`. Each one refers to an R-51 type-scale step, and the sizes strictly decrease in that order (enforced by `test/unit/tokens.layout.test.ts`).
3. The stylesheets of the ADR-0071 pattern components set every `gap`, `row-gap`, `column-gap` and `padding*` value with a layout token, `0` or a component-size token. They set every heading `font-size` and `font-weight` with a ramp token.
4. The same rule as clause 3 binds every style that the R-182 to R-193 fixes add or change. Examples are the open Settings plugin row, plugin page primitives, the list component, the Mermaid box and the `repo.card` slot.
5. Views and rules that no kept task touches may keep their current raw scale steps until R-198 moves them. A change that touches such a rule's gap, padding or heading size moves that rule to the tokens.
6. The R-179 lint rule is deferred. When its task lands, it is one stylelint rule under `tools/stylelint/` that is registered in `stylelint.config.mjs` and runs in `pnpm run lint:styles`. It exempts files by folder only: `src/renderer/styles/` and `src/renderer/components/patterns/`. Until then, a reviewer checks clauses 3 to 5.
7. Inside a page, the document primitive under `src/renderer/plugins/` shifts every Markdown heading down one element level. H1 renders as `h2`, and the levels below stay one deeper, down to `h6`. The mapping is defined in one constant in that component. Markdown H1 to H4 take their size from `--font-size-doc-h1` to `--font-size-doc-h4`, and H5 and H6 take `--font-size-doc-h4`. The document primitive's stylesheet sets no other heading font size (enforced by `test/unit/documentBlock.test.tsx`, which a task creates, and `pnpm run lint:vars`).
8. Document body text uses `--measure-document` (about 72ch) and `--line-height-document`, which is looser than the body line height. Both are declared in `tokens.css`, and only the document primitive's stylesheet refers to them (enforced by `test/unit/tokens.layout.test.ts` for the values and `pnpm run lint:vars` for the names).
9. `src/renderer/styles/tokens.css` declares the ramp's document heading tokens `--font-size-doc-h1`, `--font-size-doc-h2`, `--font-size-doc-h3` and `--font-size-doc-h4`, each referring to an R-51 type-scale step. `--font-size-doc-h1` is no larger than `--font-size-group-label`, each later level is strictly smaller than the one before, and no `--font-size-doc-h5` or `--font-size-doc-h6` token exists (enforced by `test/unit/tokens.layout.test.ts`).

## Consequences
Easier:
- The new patterns and the fixed views share one spacing rhythm and one heading hierarchy.
- Changing a gap or a heading size app-wide is a one-line change in `tokens.css`.
- Document headings can no longer outrank the group label, section heading or page title, because their sizes come from the same ramp.

Harder:
- Until R-179 and R-198 land, untouched views still use raw steps, and a reviewer must enforce clauses 3 to 5 by hand.
- A layout that needs a spacing outside the four tokens needs a new semantic token first.
- Four document heading sizes below the group label need enough small steps in the R-51 type scale. A missing step must be added to the scale first.
