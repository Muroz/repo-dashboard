---
status: accepted
date: 2026-12-31
applies-to: [src/renderer/**/*.css, src/renderer/components/patterns/**, src/renderer/plugins/DecisionBlock.tsx, scripts/check-renderer-boundaries.mts, test/renderer-boundaries.test.ts]
relations:
  - kind: amends
    adr: ADR-0071
    clauses: [1]
    note: The pattern components keep their styles in a stylex.create object in the component file, not in a stylesheet of their own.
  - kind: related-to
    adr: ADR-0017
  - kind: related-to
    adr: ADR-0027
  - kind: amends
    adr: ADR-0070
    clauses: [3]
    note: The rules for the pattern components' stylesheets bind their stylex.create objects instead.
  - kind: related-to
    adr: ADR-0075
  - kind: related-to
    adr: ADR-0076
  - kind: related-to
    adr: ADR-0077
---

# Renderer styles are StyleX objects, and only four CSS files remain under src/renderer

## Context
The project styles the renderer with StyleX. Four plain CSS files broke that rule: the stylesheets of `PageHeader`, `SectionHeading` and `EmptyState`, and the decision block's stylesheet. ADR-0071 clause 1 gave each pattern component its own stylesheet, and ADR-0070 clause 3 sets rules for those stylesheets, so moving the styles to StyleX changes both clauses.

Four CSS files can't move to StyleX. `styles/tokens.css` declares the custom properties every style reads (ADR-0017 clause 1). `styles/base.css` styles `:root` and `body`, which no component renders. `assets/fonts/fonts.css` holds the `@font-face` rules (ADR-0024). `notes/noteContent.css` styles the checkboxes that Tiptap draws outside React, where `stylex.props` can't reach. Without a check, a new stylesheet could appear beside them unnoticed.

## Decision
1. `PageHeader`, `SectionHeading`, `EmptyState` and `DataTable` in `src/renderer/components/patterns/` each keep their styles in a `stylex.create` object in the component's own `.tsx` file, applied with `stylex.props`, and import no `.css` file. These objects are the pattern files of ADR-0070, and ADR-0070 clause 3 binds them where it says "the stylesheets of the ADR-0071 pattern components". This replaces "each with its own stylesheet" in ADR-0071 clause 1 (enforced by `test/unit/patterns.test.tsx`).
2. The only `.css` files under `src/renderer` are `styles/tokens.css`, `styles/base.css`, `assets/fonts/fonts.css` and `notes/noteContent.css`. `scripts/check-renderer-boundaries.mts` names every other `.css` file and fails `pnpm run lint:renderer` (enforced by `test/renderer-boundaries.test.ts`). Adding a fifth needs a new ADR.
3. A StyleX style takes every value from a semantic token as a `var(--…)` string, as ADR-0017 clauses 2 and 3 require (names enforced by `pnpm run lint:vars`). A hover colour and a focus ring are pseudo-class value maps, and a control that removes its outline sets a `:focus-visible` ring from the `--focus-ring-*` tokens, normally through `controlStyles.focusRing`. ADR-0027 clause 5 applies: a reviewer judges these, since stylelint reads only `.css` files.

## Consequences
Easier:
- One way to style a component, so a reader never has to look for a stylesheet beside it.
- Each style sits next to the element that uses it, and an unused style is visible in the file.

Harder:
- Tests can't find an element by a readable class name, since StyleX class names are generated. The components set `data-testid` or `data-variant` attributes for tests instead.
- Styles that must reach markup React doesn't render, such as Tiptap's, still need one of the four CSS files, and a new case needs a new ADR.
