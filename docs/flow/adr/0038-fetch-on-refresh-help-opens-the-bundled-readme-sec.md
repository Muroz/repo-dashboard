# ADR-0038: Fetch on refresh help opens the bundled README section in an in-app dialog, rendered offline from one shared link component

Date: 2026-12-02
Applies to: src/renderer/components/FetchHelp*.tsx, src/renderer/components/fetchHelpBlocks.ts, src/main/ipc/openExternal.ts, scripts/build.mts, scripts/fetchHelpSection.mts

## Status
Accepted

## Relations
- Related to [ADR-0002](0002-the-app-makes-no-network-requests-any-future-fetch.md)
- Related to [ADR-0018](0018-inter-ships-as-local-font-files-inside-the-app-bun.md)
- Related to [ADR-0039](0039-every-fetch-error-on-a-card-carries-the-fetch-on-r.md)
- Related to [ADR-0049](0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md)

## Context
R-73 asks for a hint under the Fetch on refresh setting. The hint links to the README's "Set up git access before Fetch on refresh" section. R-74 asks every card fetch error to link to the same help. R-30 and ADR-0002 forbid network requests unless the user opts in, so the link cannot load the README from a remote host. The owner chose an in-app dialog that renders the bundled copy (Q1 option A) over handing README.md to another app with shell.openPath. Without a decision, three things can go wrong. A contributor could point the link at the online README. A second copy of the help text could drift from the README. The Settings hint and the card link could open different help. A README edit that renames the heading would also leave the dialog empty without anyone noticing.

## Decision
1. The help is the section of the repo's `README.md` headed "Set up git access before Fetch on refresh". `scripts/build.mts` bundles it into the renderer at build time. No hand-written copy of that text exists anywhere else under `src/` (enforced by `test/unit/fetchHelp.test.ts`, which task T-059 will create, comparing the bundled section with `README.md`).
2. `scripts/build.mts` fails the build when `README.md` has no heading with that exact text or the section is empty (enforced by `pnpm run build`).
3. The help shows only in one dialog component, `src/renderer/components/FetchHelpDialog.tsx`, which a task will create. The dialog opens only through one link component, `src/renderer/components/FetchHelpLink.tsx`, which a task will create. The Settings hint and every card fetch error use `FetchHelpLink` (enforced by `src/renderer/views/Settings.test.tsx` and `src/renderer/components/repoCard/RepoCard.test.tsx`).
4. Opening the help never calls `shell.openPath`, `shell.openExternal` or `window.open`, and never names a remote README URL (enforced by `scripts/check-renderer-boundaries.mts`, which reports these in `FetchHelpLink.tsx` and `FetchHelpDialog.tsx`, run as `pnpm run lint:renderer`).
5. The dialog uses the shared styles in `src/renderer/components/dialogStyles.ts`. It takes every colour and spacing value from semantic tokens, as ADR-0017 clauses 2 and 3 require (enforced by `pnpm run lint:styles`).
6. Opening the dialog with networking blocked makes no request (enforced by a new case in `e2e/readonly-offline.spec.ts`, run by `pnpm run test:e2e`).
7. Task T-059 will create `test/unit/fetchHelp.test.ts`, the unit test that R-73 and this ADR name. The test renders `FetchHelpDialog` with networking disabled, checks that the dialog shows the "Set up git access before Fetch on refresh" section from the copy bundled with the app, and checks that no network request is made (enforced by `pnpm test`).
8. The dialog does not render images from the section. A link in the section shows as text, or opens through the existing `src/main/ipc/openExternal.ts` path on a click. It never loads inside the app.
9. Trust: the bundled README is app code and is trusted. The dialog never receives fetch stderr, repo data or any other hostile text. The link opens the same fixed section whichever error it sits under.

## Consequences
Easier: the help text has one source, ships with every build and works offline. The Settings hint and the card errors can never point to different help. Harder: a README heading edit has to keep the exact title or the build fails. The build has to bundle a Markdown section, and the dialog can't show images.
