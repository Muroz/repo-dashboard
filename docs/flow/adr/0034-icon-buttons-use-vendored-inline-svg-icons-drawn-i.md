# ADR-0034: Icon buttons use vendored inline SVG icons drawn in currentColor, with a required accessible label and the shared R-41 tooltip

Date: 2026-12-01
Applies to: src/renderer/**, scripts/check-renderer-boundaries.mts

## Status
Accepted

## Relations
- Related to [ADR-0002](0002-the-app-makes-no-network-requests-any-future-fetch.md)
- Related to [ADR-0017](0017-every-style-value-comes-from-semantic-tokens-in-on.md)
- Related to [ADR-0018](0018-inter-ships-as-local-font-files-inside-the-app-bun.md)

## Context
R-67 and R-68 (feedback items 1 and 2) turn the repo card, worktree row and header text buttons into icon buttons. R-69, R-30 and R-51 require icons to render offline from the bundle with no icon request, and R-49 requires colours to come from the semantic tokens. The owner chose vendored Lucide-style SVG components (Q1) and the existing R-41 tooltip (Q2). The native title attribute does not appear on keyboard focus, so it falls short of R-53. Without a decision, a contributor could add an icon font, a CDN sprite or an icon npm package. They could also hard-code a fill colour, or ship an icon-only button with no name for screen readers.

## Decision
1. Every icon is a React component under `src/renderer/components/icons/` that returns an inline `<svg>`. Its paths are copied from a permissively licensed set such as Lucide, and the set's licence file sits beside them as `src/renderer/components/icons/LICENSE.txt`.
2. No icon is loaded from an icon font, an `<img>`, a CSS `url()`, a sprite file or a remote host (enforced by `scripts/check-renderer-boundaries.mts`, which reports `<img`, `url(` and `@font-face` in files under `src/renderer/components/icons/`).
3. No icon package such as `lucide-react`, `react-icons` or `@fortawesome/*` is a dependency (enforced by `scripts/check-forbidden-deps.mts`).
4. Every `fill` and `stroke` attribute in an icon component is `currentColor` or `none`, so the icon takes its colour from the semantic token on its button (enforced by `scripts/check-renderer-boundaries.mts`).
5. Every icon-only control renders through one `IconButton` component in `src/renderer/components/IconButton.tsx`. Its `label` prop is a required string and is used as both the `aria-label` and the tooltip text (enforced by `pnpm run typecheck`).
6. `IconButton` shows its label through the shared R-41 tooltip on hover and on keyboard focus, and never sets a `title` attribute (enforced by `test/unit/iconButton.test.tsx`).
7. The repo card's Reveal in Finder and Open Terminal buttons are 32px and the worktree row's Finder and Terminal buttons are 28px. The sizes come from tokens in `src/renderer/styles/tokens.css` (enforced by `pnpm run lint:styles`).
8. The header's Settings button uses a gear icon and its Legend button an info-circle icon, each with a label that names its action.
9. `e2e/readonly-offline.spec.ts` checks that the header and card icons render with networking blocked and that no request is made (enforced by `pnpm run test:e2e`).

## Consequences
Icons work offline, follow both themes without per-theme code and get a focus-visible tooltip for free. Adding an icon now means copying its SVG into `src/renderer/components/icons/` by hand, not importing it from a package. Every icon-only control must go through `IconButton`, so a one-off button with its own tooltip or title attribute fails review and the tests.
