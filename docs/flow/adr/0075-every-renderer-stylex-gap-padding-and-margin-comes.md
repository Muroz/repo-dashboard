---
status: proposed
date: 2027-01-01
applies-to: [src/renderer/**/*.tsx, src/renderer/**/*.ts, src/renderer/styles/tokens.css, src/renderer/notes/noteContent.css, test/unit/tokens.layout.test.ts, test/unit/documentBlock.test.tsx, e2e/visual.spec.ts-snapshots/**]
relations:
  - kind: amends
    adr: ADR-0070
    clauses: [3, 4, 5, 7, 9]
  - kind: related-to
    adr: ADR-0074
  - kind: related-to
    adr: ADR-0073
  - kind: related-to
    adr: ADR-0076
  - kind: related-to
    adr: ADR-0077
---

# Every renderer StyleX gap, padding and margin comes from a layout token, every heading size and weight from the ramp including Markdown heading weight tokens, and raw values with no equal token snap to the nearest token

## Context
R-203 replaces R-198 and widens ADR-0070. ADR-0070 is still proposed and binds only the pattern stylesheets and the R-182 to R-193 fixes (clauses 3 and 4). Its clause 5 lets every other view keep raw scale steps until R-198 moves them. Clause 3 omits margins and reaches heading weights only inside patterns. Clauses 7 and 9 give Markdown headings size tokens but no weight tokens, so document heading weights have no ramp source. R-204 moves `App.tsx`, `components/`, `notes/`, `views/` and the unfinished `plugins/` files onto the tokens. Feedback item 1 asks for no other visual change. Owner answer 1A: a raw value with no equal token snaps to the nearest layout token. Owner answer 2A: the only other allowed values are the cases ADR-0070 already names. The owner's note adds `--font-weight-doc-h1` to `--font-weight-doc-h4` beside the `--font-size-doc-h*` tokens, and `DocumentView.tsx` uses both sets. The owner's later note lets `controlStyles.ts` move onto the layout tokens freely, because `SlotActionButton` in `CardSlotButtons.tsx` holds its own copy of today's quiet style (R-206) and stays on the card-slot allowlist (R-209). R-210 and feedback item 4 limit baseline churn to views that really move, and the R-195 contrast check must keep passing. ADR-0074 puts styles in StyleX objects in TSX, so the rule reads style objects in `.tsx`, not `.css`. Without this ADR, contributors migrating a folder would pick their own steps and keep 20px or 2px values as silent special cases. Margins and heading weights would drift off the system, document heading weights could be hard-coded, and no check would catch any of it.

## Decision
1. Every StyleX style object in a file under `src/renderer` outside `src/renderer/styles/` and `src/renderer/components/patterns/` sets each `gap`, `rowGap`, `columnGap`, `padding*` and `margin*` value with `var(--space-section)`, `var(--space-group)`, `var(--space-item)` or `var(--space-panel)`. The only other exemptions are the ADR-0077 clause 8 allowlist entries for the row-sized list target button and the ADR-0062 clause 4 card slot controls, including `SlotActionButton` in `CardSlotButtons.tsx` (enforced by the ADR-0077 spacing rule in `scripts/check-renderer-boundaries.mts`, run by `pnpm run lint:renderer`).
2. The only other values allowed in clause 1's properties are the cases ADR-0070 clause 3 already names: `0` and a component-size token from `src/renderer/styles/tokens.css`. A raw length, a raw spacing-scale step, or a spacing-scale token used directly, is refused (enforced by the ADR-0077 spacing rule in `pnpm run lint:renderer`).
3. Adding any new named case, such as an icon-to-label gap or an inline badge padding, needs a new ADR that amends this one. A new case is never added by editing the lint script alone.
4. `src/renderer/styles/tokens.css` declares `--font-weight-doc-h1`, `--font-weight-doc-h2`, `--font-weight-doc-h3` and `--font-weight-doc-h4` beside the `--font-size-doc-h*` tokens of ADR-0070 clause 9. Each one refers to a weight the R-51 type scale bundles (ADR-0018 clause 4) and is never a new literal. No `--font-weight-doc-h5` or `--font-weight-doc-h6` token exists (enforced by `test/unit/tokens.layout.test.ts`).
5. Every `fontSize` and `fontWeight` in a style applied to an `h1` to `h6` element, or to an element with `role="heading"`, in a file covered by clause 1 comes from a ramp pair: `--font-size-page-title` with `--font-weight-page-title`, `--font-size-section-heading` with `--font-weight-section-heading`, or `--font-size-group-label` with `--font-weight-group-label` (enforced by the ADR-0077 heading rule in `pnpm run lint:renderer`).
6. The document heading tokens `--font-size-doc-h*` and `--font-weight-doc-h*` are used only in `DocumentView.tsx`, the document primitive under `src/renderer/plugins/` (enforced by the ADR-0077 heading rule in `pnpm run lint:renderer`).
7. In `DocumentView.tsx`, Markdown H1 to H4 take their size from `--font-size-doc-h1` to `--font-size-doc-h4` and their weight from `--font-weight-doc-h1` to `--font-weight-doc-h4`. H5 and H6 take `--font-size-doc-h4` and `--font-weight-doc-h4`. The component sets no other heading font size or weight, and the ADR-0070 clause 7 level shift stays (enforced by `test/unit/documentBlock.test.tsx` and the ADR-0077 heading rule).
8. When a current raw gap, padding or margin has no equal layout token, it is replaced by the layout token nearest in pixels. The view's look changes only by that snap. A reviewer judges the chosen token against the old value.
9. The migration covers `src/renderer/App.tsx`, `src/renderer/components/`, `src/renderer/notes/`, `src/renderer/views/` and the `src/renderer/plugins/` files the polish batch didn't reach. No colour, size, font or layout value changes, apart from a snap under clause 8 or an action button moving onto the Button component (ADR-0076). A reviewer checks this against the visual spec diff.
10. No deferral remains. ADR-0070 clause 5's allowance for untouched views to keep raw steps ends. A file stays out of clauses 1 and 5 only if it sits in one of the two folders that clause 1 names, or holds a control on the ADR-0077 clause 8 allowlist.
11. A task changes `e2e/visual.spec.ts-snapshots/` baselines only for views where a gap moves or snaps onto a token or an action button moves onto a Button variant. It records them only with `pnpm run test:e2e:update-visual`, and the contrast check in `e2e/fixtures/contrast.ts` keeps passing (enforced by `pnpm run test:e2e`; a reviewer matches each changed baseline to a changed view).
12. `src/renderer/notes/noteContent.css` is the one remaining component `.css` file under ADR-0074 clause 2. It follows the same token rule for its spacing and heading values. A reviewer judges it, since the ADR-0077 rules read only TSX.
13. `controlStyles.ts` moves onto the layout tokens like any other file under clause 1, with no card-slot exception of its own. The `repo.card` slot's look does not change with it, because `SlotActionButton` no longer borrows `controlStyles.quiet` (ADR-0076 clause 16).

## Consequences
Easier: every renderer view shares one spacing rhythm and one heading ramp, and document headings get their weight from tokens like their size. A folder migration becomes mechanical, and review no longer re-argues spacing steps. `controlStyles.ts` can be retokenised without side effects on the card slot. Harder: small intentional spacings such as 2px icon gaps are lost until a new ADR names them. Each folder task must re-record the affected baselines and explain each changed snapshot. Margins now count as spacing, so a layout trick using a raw negative or odd margin needs an ADR. Moving document rendering out of `DocumentView.tsx` needs this ADR amended.
