---
status: proposed
date: 2027-01-01
applies-to: [scripts/check-renderer-boundaries.mts, test/unit/rendererBoundaries.test.ts, test/unit/helpers/**, src/renderer/**/*.tsx]
relations:
  - kind: amends
    adr: ADR-0070
    clauses: [6]
  - kind: related-to
    adr: ADR-0075
  - kind: related-to
    adr: ADR-0076
  - kind: related-to
    adr: ADR-0074
  - kind: related-to
    adr: ADR-0027
  - kind: related-to
    adr: ADR-0062
---

# The spacing, heading and action-button rules run in lint:renderer on TypeScript-parsed TSX, exempt toggles as a class, and recognise other exceptions only through a fixed allowlist in the script

## Context
R-207 replaces R-179, and R-208 and R-209 add to it. Feedback item 3 asks for lint on parsed code, with a failing-sample test per rule. ADR-0070 clause 6 placed the deferred R-179 rule in stylelint under `tools/stylelint/`, exempting files by folder. ADR-0074 moved styles into StyleX objects in `.tsx`, while `lint:styles` reads only `.css`. Owner answer 5A moves the rules into `scripts/check-renderer-boundaries.mts` on the TypeScript parser. Owner answer 6A allows exceptions only through a fixed allowlist in the script, never inline disable comments. The owner's note sets three more limits. The allowlist holds only the token and pattern files, the row-sized list target button and the ADR-0062 clause 4 card slot controls. Toggles with `aria-expanded` or `aria-pressed` are exempt as a class. The document heading tokens are accepted only in `DocumentView.tsx`. The owner's later note keeps `SlotActionButton` in `CardSlotButtons.tsx` on the card-slot entries of both the spacing and button checks, with its own style rather than a borrowed `controlStyles.quiet`. Feedback item 5 and the hardware safety rule (R-167) forbid real CPU, disk or network load in tests. Without this decision several things could go wrong. A contributor could exempt a file with a comment or a folder glob, or list a toggle or any button in the allowlist. Text matching could let a string in a comment trip or hide a violation. An allowlist entry could outlive the file it names and silently exempt a future file at that path. `SlotActionButton` could quietly start borrowing `controlStyles.quiet` again and change look when `controlStyles.ts` moves.

## Decision
1. The ADR-0075 spacing and heading rules and the ADR-0076 action-button rule are implemented in `scripts/check-renderer-boundaries.mts` and run by `pnpm run lint:renderer` from the `test` script. No stylelint rule under `tools/stylelint/` implements them, and `lint:styles` keeps reading `.css` only.
2. The script reads each `.tsx` and `.ts` file under `src/renderer` with the TypeScript compiler API and judges only syntax nodes. It reads property names and values in `stylex.create` arguments, JSX element names, JSX attributes and JSX children. It never matches raw source text (enforced by `test/unit/rendererBoundaries.test.ts`, which a task creates or extends, including a case where a violating string inside a comment or a plain string literal is not reported).
3. The spacing rule reports a `gap`, `rowGap`, `columnGap`, `padding*` or `margin*` value that is not a layout-token `var()`, `0` or a component-size token `var()`, as ADR-0075 clauses 1 and 2 define.
4. The heading rule reports a `fontSize` or `fontWeight` outside the ramp pairs of ADR-0075 clause 5. It applies to a style the same file sets on an `h1` to `h6` element or on an element with `role="heading"`. A style the parser can't resolve to a `stylex.create` key in the same file counts as a violation.
5. The heading rule accepts `--font-size-doc-h*` and `--font-weight-doc-h*` only in `DocumentView.tsx` under `src/renderer/plugins/`, and reports either token family in any other file.
6. The button rule reports a JSX `<button>` whose children include a JSX text node or a string expression, outside `src/renderer/components/patterns/` and the clause 8 allowlist. It also reports a `DropdownMenu.Trigger`, `AlertDialog.Trigger` or `AlertDialog.Cancel` with a text child and no `asChild`.
7. The button rule treats any `<button>` with an `aria-expanded` or `aria-pressed` JSX attribute as a toggle and never reports it. This exemption comes from the attribute alone and is not an allowlist entry.
8. Exceptions other than toggles come only from one exported constant in `scripts/check-renderer-boundaries.mts`. It lists the exempt folders `src/renderer/styles/` and `src/renderer/components/patterns/`. It also lists file path and component name pairs for the ADR-0068 row target button and the ADR-0062 clause 4 card slot controls, including `SlotActionButton` in `CardSlotButtons.tsx`, and nothing else. A pair exempts, in the button rule, only `<button>` elements inside that named component in that file, and in the spacing rule, only the `stylex.create` keys that only that component applies (enforced by `test/unit/rendererBoundaries.test.ts`, which asserts the constant's exact contents).
9. No inline disable comment, glob outside the two exempt folders or per-file pragma exempts code from these rules. Adding an allowlist entry needs an ADR that names the control (enforced by `test/unit/rendererBoundaries.test.ts`, which shows a violation carrying a disable comment is still reported).
10. Identifiers: an allowlist entry whose file no longer exists, or whose component name is not declared in that file, fails `pnpm run lint:renderer` with the stale entry named and exempts nothing (enforced by `test/unit/rendererBoundaries.test.ts`).
11. `test/unit/rendererBoundaries.test.ts` has, for each of the three rules, a sample violation that fails and a compliant sample that passes. It also has a case where an unlisted file holding an otherwise allowlisted component is refused, and a case where a text `<button>` with `aria-expanded` and one with `aria-pressed` pass. It also has a case where a document heading token outside `DocumentView.tsx` is refused, and a case where a reference to `controlStyles.quiet` in `CardSlotButtons.tsx` is refused (enforced by `pnpm test`).
12. The unit tests feed the checker in-memory source strings or small fixtures under `test/unit/helpers/`. They spawn no process, walk no real tree beyond those fixtures, open no network socket and produce no real CPU, disk or network load. A reviewer checks this.
13. The script reports any property access to `quiet` on `controlStyles`, or an import of `controlStyles`, in `CardSlotButtons.tsx`, so `SlotActionButton` keeps its own style (enforced by `pnpm run lint:renderer` and the clause 11 test case).

## Consequences
Easier: every rule runs on every task through `pnpm test`, so spacing, heading and button drift never costs another review round. Exceptions are visible in one small constant and tied to ADRs, and toggles need no bookkeeping. Parsed checks avoid false hits in comments and strings. The card slot can't start borrowing the shared quiet style again unnoticed. Harder: the checker must follow StyleX usage inside a file and fails closed on styles it can't resolve, which may force simpler style code. Styles imported from another file are judged there, not at the use site. An action button that wrongly carries `aria-pressed` would slip past the rule and needs review. Renaming an exempt component or file, `CardSlotButtons.tsx` or `DocumentView.tsx` breaks lint until the script is updated.
