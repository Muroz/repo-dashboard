---
status: accepted
date: 2026-12-01
applies-to: [src/renderer/**, scripts/check-css-vars.mts]
relations:
  - kind: related-to
    adr: ADR-0017
    clauses: [1]
  - kind: related-to
    adr: ADR-0027
  - kind: related-to
    adr: ADR-0070
---

# Every var(--name) in the renderer names a custom property that some stylesheet declares

## Context
R-58, feedback item 1. T-034 renamed `--motion-duration-normal` and missed some of the places that used it. Only review caught them, because a `var()` with an unknown name fails silently: the browser uses the fallback, or the initial value if there is none. The owner chose option A for question 1. Both CSS files and inline style strings in TSX are scanned. Only a stylesheet declaration defines a name. A fallback does not excuse an unknown name, and `style.setProperty` does not define one. Without a check, any later token rename can leave styles that quietly stop working.

## Decision
1. Every `var(--name)` in a `.css` file under `src/renderer` names a custom property that some `.css` file under `src/renderer` declares as `--name: ...` (enforced by `scripts/check-css-vars.mts`, run as `pnpm run lint:vars` from the `test` script).
2. Every `var(--name)` inside a string or template literal in a `.tsx` file under `src/renderer` meets the same rule (enforced by `scripts/check-css-vars.mts`).
3. A fallback, as in `var(--name, 4px)`, does not excuse an undeclared `--name`. The check reports the name whether or not a fallback is given (enforced by `scripts/check-css-vars.mts`).
4. A name that code sets only through `style.setProperty` does not count as declared. A property set that way also needs a declaration, with a default value, in a stylesheet, normally `src/renderer/styles/tokens.css` (enforced by `scripts/check-css-vars.mts`).
5. The check has no allowlist. A report is fixed by declaring the name or by changing the reference (enforced by `scripts/check-css-vars.mts`).

## Consequences
Easier: renaming or deleting a token is safe, because every stale use fails `pnpm test` with its file and line. Harder: a custom property computed at runtime now needs a declared default before any style can use it. Style objects in `.ts` files are not scanned, so reviewers still check those by hand.
