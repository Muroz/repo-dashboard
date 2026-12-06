# ADR-0035: Theme preview swatches read fixed --theme-preview-* tokens that hold the same value in both themes

Date: 2026-12-01
Applies to: src/renderer/styles/tokens.css, src/renderer/views/Settings.tsx, src/renderer/theme/**

## Status
Accepted

## Relations
- Amends [ADR-0017](0017-every-style-value-comes-from-semantic-tokens-in-on.md) clause 4
- Related to [ADR-0025](0025-a-lint-check-keeps-theme-detection-out-of-the-rend.md)

## Context
R-70 (feedback item 3) asks for Light, Dark and System cards that each show a swatch of their theme, all at once. ADR-0017 clause 4 has each theme block set every semantic colour token, so only the active theme's values exist at any moment. ADR-0017 clause 9 and ADR-0025 forbid theme detection in the renderer. The owner chose named preview tokens with the same values in both themes (Q3 A). These tokens break the rule that every colour token changes with the theme. Without a decision, a contributor could copy colours into the component, add a forced-theme subtree, or let a preview value drift from the real theme it shows.

## Decision
1. Preview colours are custom properties named `--theme-preview-light-<name>` and `--theme-preview-dark-<name>`, declared only once under `:root` in `src/renderer/styles/tokens.css`. The `@media (prefers-color-scheme: dark)` block never redeclares them. This is an exception to ADR-0017 clause 4.
2. Each preview token holds the exact value that the semantic token `--color-<name>` resolves to in the named theme (enforced by `test/unit/tokens.themes.test.ts`, which parses `tokens.css` with `test/unit/helpers/parseTokens.ts` and compares the values).
3. A `--theme-preview-*` token is referenced only by the theme picker in `src/renderer/views/Settings.tsx` or a component it alone renders (enforced by `scripts/check-renderer-boundaries.mts`).
4. The theme picker is a radio group of three cards, Light, Dark and System. System's swatch is split between the light and dark preview tokens, and the chosen card is ringed with the accent semantic token.
5. The theme picker never reads the current theme from the system. It shows the stored `theme` setting as the chosen card, and the ADR-0025 checks still apply to it (enforced by `scripts/check-renderer-boundaries.mts`).

## Consequences
Both palettes can be shown side by side without the renderer knowing the active theme or changing how the tokens file is structured. A change to a theme colour now also needs the matching preview token changed, and the token test fails until it is. Preview tokens are a new class of colour token that ignores the theme, and only the theme picker may use it.
