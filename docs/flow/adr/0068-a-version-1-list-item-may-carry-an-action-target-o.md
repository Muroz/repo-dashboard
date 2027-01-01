---
status: accepted
date: 2026-12-30
applies-to: [protocol/**, src/renderer/plugins/**, e2e/pluginPageInput.spec.ts, test/unit/pluginList.test.tsx]
relations:
  - kind: amends
    adr: ADR-0049
    clauses: [1]
  - kind: related-to
    adr: ADR-0017
    clauses: [7]
  - kind: related-to
    adr: ADR-0034
  - kind: related-to
    adr: ADR-0062
    clauses: [8]
  - kind: related-to
    adr: ADR-0066
  - kind: related-to
    adr: ADR-0069
  - kind: related-to
    adr: ADR-0076
---

# A version 1 list item may carry an action target, outside the repo.card slot, and such a row renders as one row-sized button with text children, the token focus ring and a chevron

## Context
R-169 and reworded R-107 add an optional `target` to a version 1 list item. It has the same shape as an action target (R-103, R-168) and is allowed in lists on `repo.page` and `nav.page` statuses and in job page content, but never in the fixed-height `repo.card` slot (owner answer 6). R-175 fixes how such a row renders and how keyboard users reach and open it. ADR-0049 clause 1 fixes the list primitive and clause 3 requires text-only plugin strings, and ADR-0017 clause 7 requires the focus ring. R-176 and R-167 require offline e2e coverage with no real load. Without a decision, a contributor could nest a link inside a row, render a target in the card slot and break ADR-0049 clause 9's fixed height, or change rows without targets.

## Decision
1. In a version 1 plugin, a list item may carry `target` with one of the ADR-0066 clause 2 shapes. The schemas under `protocol/schemas/v1/` allow it in lists on `repo.page` and `nav.page` statuses and in job page content. A list item `target` in a `repo.card` status, or in any version 0 output, fails validation (enforced by `test/unit/protocolSchemas.test.ts`, with invalid fixtures for a card list target, a version 0 list target and a malformed target).
2. `protocol/validate.mjs` applies the same describe checks to a list item target as to an action target: ADR-0061 clauses 4 and 5 for `run` targets and ADR-0066 clause 6 for page input (enforced by `test/unit/protocolSchemas.test.ts`).
3. A list row with a target renders in the list component under `src/renderer/plugins/` as exactly one `<button>` filling the row. The title, detail and meta are React text children of that button, and nothing inside it is interactive (enforced by `test/unit/pluginList.test.tsx`, which a task will create).
4. The row button shows a chevron icon from `src/renderer/components/icons/` at its end (enforced by `test/unit/pluginList.test.tsx`).
5. The row button uses the `:focus-visible` ring of ADR-0017 clause 7 and takes every style value from tokens (enforced by `pnpm run lint:styles` and `pnpm run lint:vars`).
6. The row button is in the Tab order and opens with Enter or Space, because it is a native button with no `tabIndex` override and no key handler of its own (enforced by `test/unit/pluginList.test.tsx`).
7. Pressing a row's page target opens that page as ADR-0069 describes. Pressing a row's `run` target goes through the same action path as an action button, including the ADR-0062 clause 8 dialog and the ADR-0061 clause 8 re-check (enforced by `test/unit/pluginList.test.tsx` and `test/unit/pluginJobs.test.ts`).
8. A row without a target renders the same markup as before this ADR, with no button, chevron or focus stop (enforced by `test/unit/pluginList.test.tsx`).
9. Identifiers: a row target is sent to main as the target plugin output gave it, never as a list position. A target that main's re-check no longer accepts returns `STALE` and shows the error card in place of the page or dialog, spawning nothing (enforced by `test/unit/pluginRunner.test.ts`).
10. The example plugin under `protocol/examples/example-plugin/` declares a page with `inputs` and a list whose rows open it with input (enforced by `test/unit/pluginCheck.test.ts`, asserting coverage).
11. `e2e/pluginPageInput.spec.ts`, which a task will create, opens a row, checks the input page, goes back, and opens it again, using page clicks only with networking blocked. It never uses flow-engine or dev-env and produces no real CPU, disk or network load (enforced by `pnpm run lint:e2e` and `pnpm run test:e2e`).
12. The addition has valid and invalid fixtures under `protocol/fixtures/v1/`, its own section in `protocol/SPEC.md`, and a changelog entry stating that version 1 plugins without it are unaffected (fixtures enforced by `test/unit/protocolSchemas.test.ts`; a reviewer judges the prose).

## Consequences
Plugins can build browsable lists, such as tasks that open their own walkthrough pages, with no new primitive. The card slot keeps its fixed height because the schema refuses row targets there. The list component now has two render paths that must stay visually aligned, and every clickable-row change must keep the single-button structure.
