---
status: accepted
date: 2026-12-31
applies-to: [e2e/visual.spec.ts, e2e/fixtures/contrast.ts, package.json, README.md]
relations:
  - kind: related-to
    adr: ADR-0017
  - kind: related-to
    adr: ADR-0035
  - kind: related-to
    adr: ADR-0046
  - kind: related-to
    adr: ADR-0061
  - kind: related-to
    adr: ADR-0070
  - kind: related-to
    adr: ADR-0075
---

# One e2e visual spec checks text contrast and macOS-only screenshot baselines for every main view in both themes, reached by page clicks and waiting only on page conditions

## Context
R-195 asks for an e2e spec that opens these views in the light and dark themes:
- the Repos list
- the repo page
- a plugin page
- the job page
- the Jobs view
- Settings

It runs at a fixed window size, offline, with the example plugin. It fails on any visible text, SVG text included, with contrast under 4.5:1. R-196 adds `toHaveScreenshot` baselines and a documented command to update them. R-197 requires page clicks only and no fixed waits. The spec must pass lint:e2e without changing it, and it must produce no real load (R-167).

The owner chose macOS-only baselines with hidden-window runs (T-182) and a small maxDiffPixelRatio (question 5, answer A). The owner allowed no fixed waits at all (question 4, answer B).

`test/unit/tokens.contrast.test.ts` (ADR-0017 clause 6) checks token pairs, not rendered pixels, so a layered surface or an SVG label can still fail contrast. A screenshot spec breaks easily in several ways:
- fixed sleeps or URL shortcuts make it flaky
- flow-engine runs make it depend on another program
- font rendering differs per platform
- a loose tolerance lets drift through

## Decision
1. The visual check lives in `e2e/visual.spec.ts`, which a task creates. It launches the built app with networking blocked and only the example plugin under `protocol/examples/example-plugin/` enabled, never flow-engine or dev-env.
2. The spec sets the window size from one constant in the spec. It switches themes by clicking the Light and Dark cards of the Settings theme picker (ADR-0035 clause 4), and never emulates `prefers-color-scheme` or writes the settings file.
3. The spec reaches each view only by clicking page controls, starting from the Repos list. It never calls `page.goto`, sends IPC from `evaluate` or writes app state files to jump to a view.
4. The spec has no fixed waits. It waits only on page conditions: `document.fonts.ready`, every Mermaid block holding a drawn `svg`, and no skeleton from `src/renderer/components/skeletons/` visible (enforced by the existing wall-time wait check in `pnpm run lint:e2e`, which the spec passes without an exemption).
5. The contrast check lives in `e2e/fixtures/contrast.ts`, which a task creates. It visits every visible text node and SVG `text` element and resolves the effective background by compositing ancestor backgrounds. It fails with the element's text and ratio when the ratio is under the constant `MIN_TEXT_CONTRAST = 4.5`.
6. Each view and theme has a `toHaveScreenshot` assertion with animations disabled and the caret hidden. Its maxDiffPixelRatio comes from one constant in the spec and is at most 0.01. The baselines in the spec's Playwright snapshot folder are committed.
7. Screenshot assertions run only when `process.platform` is `darwin`, and baselines exist only for macOS. The contrast check runs on every platform.
8. The spec runs with hidden windows (T-182). Baselines are never recorded through `test:e2e:headed`.
9. Baselines are updated only by the `test:e2e:update-visual` script, which a task adds to `package.json` and documents in `README.md`. It runs only `e2e/visual.spec.ts` with `--update-snapshots`. A baseline change is reviewed as an image diff in the same change.
10. The spec emulates job progress only through the example plugin's time scale or state file and produces no real CPU, disk or network load, as ADR-0061 clause 11 says (enforced by `pnpm run lint:e2e`).
11. Trust: the built app, the example plugin and the committed baselines are trusted app code. The spec reads nothing from a network, and its fixture repos come only from `e2e/fixtures/buildFixtures.ts`.

## Consequences
Easier:
- Contrast regressions on layered surfaces and in SVG text fail on every task without a manual pass.
- Visual drift in the six main views fails the same way.
- The waits are deterministic, so the spec stays stable.

Harder:
- Every intentional visual change needs a baseline update through the documented command, reviewed as an image diff.
- Screenshots cover only macOS, so a rendering issue on another platform is caught only by the contrast half.
- A view whose readiness has no observable page condition needs one added before the spec can cover it.
