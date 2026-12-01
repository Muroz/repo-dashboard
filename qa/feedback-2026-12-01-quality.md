# Quality feedback, 2026-12-01

From the delivery runs for T-033 to T-038.

## Feedback

- A stylesheet can use a design token that no longer exists, and nothing catches it. T-034 renamed `--motion-duration-normal` and missed some of the places that use it; only the review found them. Add a check that fails when any `var(--name)` in `src/renderer` names a custom property no stylesheet defines, and run it with the other lint scripts.
- Some rules the plan states over many files have no check, so only the review enforces them. Add a check for each:
  - Only `src/renderer/assets/fonts/` declares `@font-face` (ADR-0018).
  - No file under `src/renderer` detects the theme itself: no `matchMedia` with `prefers-color-scheme`, no `nativeTheme` (T-031).
  - Only `src/main/git/remoteUrl.ts` parses a remote URL (ADR-0004 clause 7).
  - No stylesheet removes an outline without a `:focus-visible` ring. T-035 wrote a checker for this in a unit test; move it to a lint rule if that fits better.
- A repo's worktree section stays marked open after its worktrees go away, so it opens again by itself when worktrees come back. The T-033 run declined this as beyond its task.
