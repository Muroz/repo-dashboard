# ADR-0045: Every dropdown in the renderer uses one shared Select component built on Radix Select, never a native select

Date: 2026-12-03
Applies to: src/renderer/**

## Status
Accepted

## Relations
- Related to [ADR-0019](0019-loading-placeholders-reserve-the-loaded-size-and-o.md) clauses 5, 6
- Related to [ADR-0040](0040-repo-groups-live-in-the-settings-file-keyed-by-rea.md) clauses 7, 10

## Context
The Sort control and each card's Group control are native selects, so macOS draws the open list as a system menu that ignores the app's tokens and dark theme (feedback item 1). R-83 to R-86 ask for one shared control with themed options, full keyboard use, typeahead and screen-reader labels, and R-54 forbids the open list from changing a card's height. Without a decision, a contributor could add another native select, wrap Radix a second time with different behaviour, or render the list inside the card and make it grow. ADR-0019 clause 6 bans overlays for expanding sections, so it also needs to be clear that a dropdown list is not one. Radix Select rejects an option whose value is an empty string, which affects the Ungrouped option. Styling follows the existing StyleX controls and token rules and needs no new decision.

## Decision
1. Every dropdown under `src/renderer` renders through `src/renderer/components/Select.tsx`, which a task will create. No other `.tsx` file there contains a `<select>` element (enforced by a new rule in `scripts/check-renderer-boundaries.mts` that reads the parsed TSX, run as `pnpm run lint:renderer`).
2. Only `src/renderer/components/Select.tsx` imports `@radix-ui/react-select` (enforced by a new rule in `scripts/check-renderer-boundaries.mts`).
3. A native select that Radix itself renders, visually hidden, for form support is not a breach of clause 1.
4. `src/renderer/components/Select.tsx` leaves opening, closing, option movement, typeahead and focus return to Radix and adds no key handlers of its own.
5. The `label` prop of `Select` is a required string and is used as the trigger's accessible name (enforced by `pnpm run typecheck` for the required prop).
6. The open list renders through Radix's `Select.Portal`, outside the card, so opening or closing it never changes a card's height (enforced by `src/renderer/components/repoCard/groupSelect.layout.test.tsx`).
7. Only a dropdown's option list may use this overlay. Expanding sections still open inline, as ADR-0019 clause 6 says.
8. The Group control's Ungrouped option uses a fixed, non-empty constant that is never a valid group id. The control converts it to no group before it calls the main process, so the constant is never stored (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx`).
9. Identifiers: a card whose group id matches no current group shows Ungrouped. Choosing a group that was deleted while the list was open returns the ADR-0040 clause 7 error and leaves the card's group unchanged (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx`).

## Consequences
Dropdowns look and behave the same in both themes, and a new one gets keyboard use, typeahead and a label by using the shared component. The app takes on `@radix-ui/react-select` as a dependency, and upgrades to it can change every dropdown at once. Tests must open the list and pick an option instead of setting a native select's value.
