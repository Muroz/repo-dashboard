# ADR-0024: @font-face rules live only in src/renderer/assets/fonts/, beside the bundled font files

Date: 2026-12-01
Applies to: src/renderer/**/*.css, src/renderer/assets/fonts/**, scripts/check-renderer-boundaries.mts

## Status
Accepted

## Relations
- Amends [ADR-0018](0018-inter-ships-as-local-font-files-inside-the-app-bun.md) clause 2

## Context
R-59, feedback item 2. The requirement allows `@font-face` only under `src/renderer/assets/fonts/`. ADR-0018 clause 2 puts the rules in `src/renderer/styles/fonts.css`, so a check written to R-59 would fail on the file ADR-0018 requires. Keeping the face declarations next to the `.woff2` files and `OFL.txt` also keeps every relative `src` short and local. Without a check, a component stylesheet could add its own face, or a remote one, unnoticed.

## Decision
1. The `@font-face` rules move from `src/renderer/styles/fonts.css` to `src/renderer/assets/fonts/fonts.css`, and `src/renderer/styles/fonts.css` is deleted.
2. No file under `src/renderer` outside `src/renderer/assets/fonts/` contains `@font-face`, whatever its extension (enforced by `scripts/check-renderer-boundaries.mts`, run as `pnpm run lint:renderer` from the `test` script).
3. Every `src` in `src/renderer/assets/fonts/fonts.css` points to a relative file in that folder. ADR-0018 clauses 2 to 4 still apply otherwise: no remote font URL, and the CSP sets `font-src 'self'` (enforced by `test/unit/fonts.local.test.ts`).

## Consequences
Easier: one folder holds the font files, their licence and their declarations, and a stray `@font-face` fails lint. Harder: the move touches the import of `fonts.css` and every test that names its old path, such as `test/unit/helpers/fontSources.ts`.
