# ADR-0022: The layout-shift test lives in the Playwright specs, at e2e/layoutShift.spec.ts

Date: 2026-11-30
Applies to: e2e/layoutShift.spec.ts, e2e/layoutShift.ts

## Status
Accepted

## Relations
- Amends [ADR-0019](0019-loading-placeholders-reserve-the-loaded-size-and-o.md) clause 8: names `e2e/layoutShift.spec.ts` as the layout-shift test, in place of `test/e2e/layoutShift.e2e.test.ts`.

## Context
ADR-0019 clause 8 puts the layout-shift test in `test/e2e/layoutShift.e2e.test.ts`. No `test/e2e/` folder exists. The app's end-to-end tests are Playwright specs in `e2e/`, which `pnpm run test:e2e` runs against a fresh build. Vitest runs `test/` and cannot launch the app. Task T-033 names `e2e/layoutShift.spec.ts` in its acceptance criteria, so the test lives there.

## Decision
1. `e2e/layoutShift.spec.ts` is the layout-shift test that ADR-0019 clause 8 names. It records the bounding boxes of every list entry and the Refresh control during a scan and a Refresh. It fails if any box changes by more than 0.5px when no section was toggled.
2. The test allows no other movement. A re-sort, such as last-commit order at the end of a scan, counts as a move like any other.

## Consequences
The layout-shift check runs with `pnpm run test:e2e`, not `pnpm test`, so it needs a build and a display. It shares the launcher the other Playwright specs use.
