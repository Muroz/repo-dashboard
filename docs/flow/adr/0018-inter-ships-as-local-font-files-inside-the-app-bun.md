# ADR-0018: Inter ships as local font files inside the app bundle, and the renderer may load fonts only from the app itself

Date: 2026-11-30
Applies to: src/renderer/assets/fonts/**, src/renderer/styles/**

## Status
Accepted

## Relations
- Related to [ADR-0002](0002-the-app-makes-no-network-requests-any-future-fetch.md) clauses 1, 2
- Related to [ADR-0017](0017-every-style-value-comes-from-semantic-tokens-in-on.md)
- Amended by [ADR-0021](0021-the-offline-font-check-lives-in-the-playwright-offl.md) clause 5
- Amended by [ADR-0024](0024-font-face-rules-live-only-in-src-renderer-assets-f.md) clause 2
- Related to [ADR-0034](0034-icon-buttons-use-vendored-inline-svg-icons-drawn-i.md)
- Related to [ADR-0038](0038-fetch-on-refresh-help-opens-the-bundled-readme-sec.md)

## Context
R-51 requires text in Inter at sizes and weights from a defined type scale, loading with networking disabled and making no font request (R-30). Feedback item 5 asks for the portfolio's Inter type scale, which a website would normally load from a web font service. ADR-0002 bans network requests, and owner answer Q3 A chose to bundle Inter. Without a rule, a contributor copying the portfolio's setup adds a Google Fonts link or `@import`, which breaks ADR-0002 silently on every launch, or the app falls back to the system font when the bundle path is wrong.

## Decision
1. Inter is shipped as `.woff2` files under `src/renderer/assets/fonts/`, with its OFL licence file beside them, and is packaged inside the app bundle.
2. The only `@font-face` rules live in `src/renderer/styles/fonts.css` and every `src` points to a relative bundled file. No `@import`, `<link>` or `url()` names a font on a remote host.
3. The renderer's Content-Security-Policy sets `font-src 'self'`, so a remote font URL fails instead of loading.
4. Only the weights the type scale uses are bundled. The type scale in `tokens.css` (ADR-0017 clause 1) names `Inter` first in its font family, followed by the system font stack as a fallback.
5. `test/integration/offline.integration.test.ts` launches the app with networking blocked and checks that no request is made and that `document.fonts.check` reports Inter loaded.

## Consequences
Text renders the same on every machine and offline, and ADR-0002 still holds. The app bundle grows by the size of the font files. Adding a weight or a font means committing files and updating `fonts.css`, never pointing at a hosted font.
