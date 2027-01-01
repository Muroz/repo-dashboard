---
status: proposed
date: 2027-01-01
applies-to: [src/renderer/**/*.tsx, src/renderer/components/patterns/**, src/renderer/components/repoCard/**, test/unit/button.test.tsx, test/unit/pluginPage.test.tsx]
relations:
  - kind: amends
    adr: ADR-0071
    clauses: [1, 10, 11]
  - kind: related-to
    adr: ADR-0017
  - kind: related-to
    adr: ADR-0034
  - kind: related-to
    adr: ADR-0045
  - kind: related-to
    adr: ADR-0062
  - kind: related-to
    adr: ADR-0068
  - kind: related-to
    adr: ADR-0072
  - kind: related-to
    adr: ADR-0074
  - kind: related-to
    adr: ADR-0075
  - kind: related-to
    adr: ADR-0077
---

# Every action text button renders through one shared StyleX Button pattern with primary, secondary and quiet variants in two sizes, toggles stay native, and each view shows at most one primary

## Context
R-205 and R-206 replace R-201. ADR-0071 clause 1 lists PageHeader, SectionHeading, EmptyState and DataTable as the only shared patterns and adds no Button. Today each view styles its own text buttons, so hover colours, focus rings and heights drift, and some views show several primary-styled buttons. Owner answer 3A sets two sizes. The default size matches today's page, dialog and toolbar buttons, and the small size matches today's worktree-row and Settings-row buttons. Owner answer 4A sets emphasis. The view's main action stays primary, other primary-styled buttons become secondary, and actions repeated on every row, such as each plugin's Remove in Settings, become quiet. The owner's note limits Button to action buttons. A toggle is any button element with `aria-expanded` or `aria-pressed`, such as disclosure arrows, the list group fold, the notes editor toolbar including Link, the Select toggle, the section and type filter toggles and folder error toggles. A toggle stays a native button with its current styles. Radix `DropdownMenu.Trigger`, `AlertDialog.Trigger` and `AlertDialog.Cancel` render Button through `asChild`, so Button must forward its ref and pass through the attributes and handlers Radix merges. Only two controls keep their own look: the row-sized list target button (R-175, ADR-0068) and the `repo.card` slot controls of ADR-0062 clause 4. `SlotActionButton` in `CardSlotButtons.tsx` today borrows `controlStyles.quiet`, so moving `controlStyles.ts` onto the layout tokens would silently change the card slot. The owner's note gives it its own StyleX style holding today's exact computed values instead. The owner's latest note settles naming: `PluginActionButton` picks its card-slot path through one optional boolean prop, `inCardSlot`, and no `slotStyle` prop exists. The plugin page actions (R-189) now use Button, first action primary and the rest secondary. ADR-0017 clause 7 requires shared hover tokens and a `:focus-visible` ring, and ADR-0074 requires StyleX. Icon-only controls already go through `IconButton` under ADR-0034. Without this decision a new view would hand-roll a button again and could drop the focus ring or add a second primary. A toggle could also be forced into Button and lose its pressed or expanded styling, and a second card-slot prop could split the slot path in two.

## Decision
1. `Button` lives in `src/renderer/components/patterns/Button.tsx`, which a task creates, beside the ADR-0071 patterns. Its styles are one `stylex.create` object in that file, as ADR-0074 requires. This adds Button to the ADR-0071 clause 1 patterns and lifts that clause's "no `Button`" limit.
2. `Button` takes a required `variant` prop of exactly `'primary' | 'secondary' | 'quiet'` and a `size` prop of exactly `'default' | 'small'`, defaulting to `'default'` (enforced by `pnpm run typecheck`).
3. The `default` size matches the height, padding and font of today's page, dialog and toolbar buttons. The `small` size matches today's worktree-row and Settings-row buttons. Both take every value from tokens in `src/renderer/styles/tokens.css` (names enforced by `pnpm run lint:vars`; a reviewer compares sizes with the visual baselines).
4. Each variant sets its hover colour from the shared `--color-*-hover` tokens as a pseudo-class value map. Every variant sets a `:focus-visible` ring from the `--focus-ring-*` tokens, normally through `controlStyles.focusRing`, and never removes the outline without that ring (enforced by `test/unit/button.test.tsx`, which a task creates, checking the rendered class set for each variant; ADR-0027 clause 5 review applies).
5. `Button` renders a native `<button>`, defaulting to `type="button"`, with its label as React children. It forwards its ref to that element and spreads every other prop onto it, including `aria-*` and `data-*` attributes and event handlers. It adds no `tabIndex` or key handler of its own (enforced by `pnpm run typecheck` and `test/unit/button.test.tsx`, which checks the ref and a passed `aria-label`, `data-state` and `onKeyDown`).
6. Every action `<button>` with a text child under `src/renderer` renders through `Button`. The only exceptions are code inside `src/renderer/components/patterns/`, the toggles of clause 8 and the two allowlisted controls of clause 9 (enforced by the ADR-0077 button rule in `pnpm run lint:renderer`).
7. A Radix `DropdownMenu.Trigger`, `AlertDialog.Trigger` or `AlertDialog.Cancel` with a text label sets `asChild` and has a `Button` as its only child. It never renders its own text button (enforced by the ADR-0077 button rule in `pnpm run lint:renderer`).
8. A toggle is any button element with an `aria-expanded` or `aria-pressed` attribute. Examples are disclosure arrows, the list group fold of ADR-0072, the notes editor toolbar including Link, the Select toggle of ADR-0045, the section and type filter toggles and the folder error toggles. A toggle stays a native `<button>` with its current styles, never renders through `Button`, and is exempt as a class, not through the allowlist (enforced by the ADR-0077 button rule in `pnpm run lint:renderer`).
9. Two controls keep their current look and do not use `Button`. One is the row-sized list target button of ADR-0068 in the list component under `src/renderer/plugins/`. The other is the `repo.card` slot controls of ADR-0062 clause 4, including `SlotActionButton` in `CardSlotButtons.tsx`. No other action button is exempt.
10. The ADR-0062 clause 7 plugin page actions render through `Button`. A page status's first action uses `variant="primary"`, and every later action uses `variant="secondary"` (enforced by `test/unit/pluginPage.test.tsx`).
11. The card's Update button (R-189) is no longer exempt under ADR-0071 clause 11. It renders through `Button` like any other action button, under the emphasis rules of clauses 12 and 13.
12. Icon-only controls stay on `IconButton` under ADR-0034 clause 5 and are not text buttons under this ADR.
13. Each view shows at most one `variant="primary"` Button. The primary is the view's main action, and every other formerly primary-styled button becomes `secondary`. A reviewer judges which action is main.
14. An action repeated on every row of a list, such as each plugin's Remove in Settings or a per-worktree action, renders as `variant="quiet"`, usually with `size="small"`. A reviewer judges whether an action is repeated per row.
15. A task that moves a button onto `Button`, or changes its variant under clauses 10, 13 and 14, re-records only the affected views' baselines with `pnpm run test:e2e:update-visual`. The `e2e/fixtures/contrast.ts` check keeps passing for every variant in both themes (enforced by `pnpm run test:e2e`).
16. `SlotActionButton` in `CardSlotButtons.tsx` takes its styles from its own `stylex.create` object in that file. The object holds today's exact computed values of `controlStyles.quiet`: padding, font, colours, the hover value map and the `:focus-visible` ring from the `--focus-ring-*` tokens. The file never references `controlStyles.quiet` (enforced by the ADR-0077 clause 13 case in `pnpm run lint:renderer`; a reviewer checks the copied values against the unchanged card baselines).
17. `PluginActionButton` selects its card-slot path through exactly one optional boolean prop, `inCardSlot`, and has no `slotStyle` or other card-slot styling prop. When `inCardSlot` is true it renders `SlotActionButton`. Otherwise it renders `Button` with its required `variant` (prop types enforced by `pnpm run typecheck`; the two paths enforced by `src/renderer/components/repoCard/RepoCard.test.tsx` for the card slot and `test/unit/pluginPage.test.tsx` for page actions).

## Consequences
Easier: one place sets action button height, hover and focus, so focus rings can't be forgotten and emphasis stays consistent across views. Radix menus and dialogs get the same buttons through `asChild`. New views get correct buttons by default, and toggles keep their state-specific styling without special cases. `controlStyles.ts` can change without touching the card slot, and `PluginActionButton` has one obvious switch between the slot and the page. Harder: a view that needs a third size or a new emphasis must amend this ADR. Several views visibly demote buttons, which changes baselines and may surprise users. The two exempt controls must be kept in line with Button's look by hand, and `SlotActionButton`'s copied values no longer follow later changes to `controlStyles.quiet`. Toggles still carry their own hover and focus styles, which review must keep on ADR-0017 clause 7.
