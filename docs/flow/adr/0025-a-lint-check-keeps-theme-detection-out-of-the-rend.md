---
status: accepted
date: 2026-12-01
applies-to: [src/renderer/**, scripts/check-renderer-boundaries.mts]
relations:
  - kind: amends
    adr: ADR-0017
    clauses: [9]
  - kind: related-to
    adr: ADR-0035
---

# A lint check keeps theme detection out of the renderer

## Context
R-60, feedback item 3. Under ADR-0017 clauses 4 and 9, the main process picks the theme through `nativeTheme.themeSource`, and the renderer adds no listener of its own. T-031 relied on that, but only `test/unit/rendererNoThemeLogic.test.ts` and review guarded it. A `matchMedia('(prefers-color-scheme: dark)')` call or a `nativeTheme` reference in the renderer would split the theme logic between two processes.

## Decision
1. No file under `src/renderer` calls `matchMedia` with an argument containing `prefers-color-scheme` (enforced by `scripts/check-renderer-boundaries.mts`, run as `pnpm run lint:renderer`).
2. No file under `src/renderer` contains the identifier `nativeTheme` (enforced by `scripts/check-renderer-boundaries.mts`).
3. The `@media (prefers-color-scheme: dark)` block in `src/renderer/styles/tokens.css` that ADR-0017 clause 4 requires is not a breach. The check matches only `matchMedia` calls and `nativeTheme`, never CSS media queries (enforced by `scripts/check-renderer-boundaries.mts`).

## Consequences
Easier: the theme stays a single main-process decision, and a regression fails `pnpm test`. Harder: a future feature that needs the current theme in the renderer must read it from CSS tokens or get it over IPC, and needs a new ADR.
