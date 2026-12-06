# ADR-0021: The offline font check lives in the Playwright offline test, e2e/readonly-offline.spec.ts

Date: 2026-11-30
Applies to: e2e/readonly-offline.spec.ts

## Status
Accepted

## Relations
- Amends [ADR-0018](0018-inter-ships-as-local-font-files-inside-the-app-bun.md) clause 5: names `e2e/readonly-offline.spec.ts` as the offline test, in place of `test/integration/offline.integration.test.ts`.

## Context
ADR-0018 clause 5 puts the offline font check in `test/integration/offline.integration.test.ts`. That file does not exist. The offline test is `e2e/readonly-offline.spec.ts` (task T-017 in `docs/flow/tasks.yaml`), a Playwright test that launches the built app with every non-local request blocked and logged. `pnpm run test:e2e` builds the app and runs it. Vitest, which runs `test/integration/`, skips `e2e/` and cannot launch the app. A second launcher under `test/integration/` would copy that harness and run against a build that `pnpm test` never makes.

## Decision
1. `e2e/readonly-offline.spec.ts` is the offline test ADR-0018 clause 5 names. It launches the built app with networking blocked and checks that no request is made and that `document.fonts.check` reports Inter loaded.
2. The same test asserts that the page holds one loaded `Inter` face for each bundled weight, because `document.fonts.check` also returns true when no `Inter` face exists.

## Consequences
The font check runs with `pnpm run test:e2e`, not `pnpm test`, so it needs a build and a display. There is one offline harness to keep up.
