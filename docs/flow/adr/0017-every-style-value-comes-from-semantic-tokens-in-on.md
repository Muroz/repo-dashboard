---
status: accepted
date: 2026-11-30
applies-to: [src/renderer/**]
relations:
  - kind: related-to
    adr: ADR-0004
    clauses: [1]
  - kind: related-to
    adr: ADR-0018
  - kind: related-to
    adr: ADR-0019
  - kind: related-to
    adr: ADR-0023
    clauses: [1]
  - kind: amended-by
    adr: ADR-0025
    clauses: [9]
  - kind: amended-by
    adr: ADR-0027
    clauses: [7]
  - kind: related-to
    adr: ADR-0034
  - kind: amended-by
    adr: ADR-0035
    clauses: [4]
  - kind: related-to
    adr: ADR-0041
  - kind: related-to
    adr: ADR-0049
  - kind: related-to
    adr: ADR-0068
    clauses: [7]
  - kind: related-to
    adr: ADR-0070
  - kind: related-to
    adr: ADR-0073
  - kind: related-to
    adr: ADR-0076
  - kind: related-to
    adr: ADR-0074
---

# Every style value comes from semantic tokens in one file, and the theme is picked by nativeTheme.themeSource from a stored Light, Dark or System setting

## Context
R-49 requires all colours, type sizes, radii, shadows, motion durations and spacing to come from named semantic tokens on an indigo, cyan and slate palette, in every view. R-50 requires light and dark themes that follow macOS appearance live, with a Light, Dark or System override kept across relaunch (R-11). R-52 requires a dedicated token per project type badge (R-40) and per upstream state (R-42), meeting WCAG AA 4.5:1 in both themes. R-53 requires consistent hover and keyboard-focus states. Feedback items 1, 3, 4 and 5 call the styling outdated and inconsistent and point to the owner's portfolio theming. Owner answers Q2 A and Q4 A chose system-following with a toggle and dedicated per-type and per-state tokens. Without one rule, components keep hard-coding hex values and pixel sizes, a theme fixes one view but not the next, and a new badge colour can fail contrast in one theme without anyone noticing.

## Decision
1. All design tokens are defined in one file, `src/renderer/styles/tokens.css`, as CSS custom properties: semantic colours, the type scale, radii, shadows, motion durations and easings, and spacing.
2. Raw palette values (indigo, cyan, slate and the status hues) appear only in `tokens.css`. Components refer only to semantic tokens such as `--color-surface`, `--color-text-muted` or `--color-status-error`, never to a palette step.
3. No component stylesheet or inline style contains a literal colour, font size, radius, shadow, duration or spacing value. A stylelint rule enforces this for every file under `src/renderer` except `tokens.css`. Zero, `100%`, `auto` and layout values like `1fr` are allowed.
4. Each theme is a block in `tokens.css` that sets every semantic colour token: light under `:root` and dark under `@media (prefers-color-scheme: dark)`. No component checks the theme or holds per-theme values.
5. Each project type badge (R-40) has its own token pair, `--color-badge-<type>-fg` and `--color-badge-<type>-bg`, and each upstream state (R-42) maps to a status token: up to date to success, ahead only to the accent, behind only to warning, ahead and behind to error. A new type or state adds its tokens in both themes.
6. `test/unit/tokens.contrast.test.ts` parses `tokens.css` and checks every badge, status label and text-on-surface pair reaches 4.5:1 in both themes. A token change that fails it doesn't merge.
7. Hover and keyboard focus use the shared `--color-*-hover` tokens and a `:focus-visible` ring from `--focus-ring-*` tokens on every interactive control. No control removes the focus outline without that ring.
8. Settings gain `theme`, one of `system`, `light` or `dark`, defaulting to `system`, stored in the settings JSON file of ADR-0004 clause 1. No third file and no localStorage holds it.
9. The main process applies the setting only by assigning `nativeTheme.themeSource`, at startup before the first window shows and whenever the setting changes. With `system`, Chromium's `prefers-color-scheme` follows macOS appearance live, and the renderer adds no listener of its own.

## Consequences
A restyle or a new view needs only `tokens.css` and semantic names, both themes stay in step, and contrast regressions fail a test instead of reaching users. Theme switching needs no renderer code. It becomes harder to make a one-off visual tweak: a new colour or size first needs a named token in both themes and a passing contrast check, and the stylelint rule rejects quick literal values.
