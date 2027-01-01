---
status: accepted
date: 2026-12-31
applies-to: [src/renderer/components/patterns/**, src/renderer/views/**, src/renderer/plugins/**, src/renderer/selectors/jobList.ts, scripts/check-renderer-boundaries.mts, test/unit/pageHeader.test.tsx, test/unit/pluginPage.test.tsx, test/unit/pluginList.test.tsx, test/unit/dataTable.test.tsx]
relations:
  - kind: related-to
    adr: ADR-0070
  - kind: related-to
    adr: ADR-0049
  - kind: related-to
    adr: ADR-0058
  - kind: related-to
    adr: ADR-0062
  - kind: related-to
    adr: ADR-0064
  - kind: related-to
    adr: ADR-0072
  - kind: amended-by
    adr: ADR-0074
    clauses: [1]
  - kind: amended-by
    adr: ADR-0076
    clauses: [1, 10, 11]
---

# Page titles, section headings, app-owned empty states and plugin tables render only through shared PageHeader, SectionHeading, EmptyState and DataTable components, and plugin pages never gain an empty state

## Context
R-180 adds four shared components: PageHeader, SectionHeading, EmptyState and DataTable.
- R-181 puts the title of the job page, the repo page, the Jobs view and Settings in the PageHeader. Settings gains its first title. The owner's notes say the page title heading belongs to the PageHeader.
- R-184 draws page section titles with SectionHeading.
- R-186 sends every table primitive through DataTable, with content-sized columns and right-aligned tabular numbers.
- R-189 makes a plugin page's first action primary and its other actions secondary.
- R-190 keeps titles out of the tab panel, gives stats fixed-width columns, and makes list titles, group labels and rows three distinct levels. Each group label is one element with role heading and aria-level 3. The owner's notes say one task owns that element and RD-214 does not set it.
- R-151 and R-138 use EmptyState in the Jobs view and in a repo's Jobs tab.

The owner chose to show empty states only in app-owned views (question 3, answer A). R-142 and ADR-0058 clause 14 stay as they are. The owner deferred ActionList, the shared Button component, the at-most-one-primary rule and quiet row buttons (R-199, R-201, RD-224, RD-227, RD-228). ADR-0062 clause 4 and R-189 keep the card slot buttons and the Update button as they are.

Without one home for these patterns, each view keeps its own title, heading and table markup, and the drift returns. A contributor who reaches for EmptyState could add it to a plugin page and break ADR-0058 clause 14. Two components could also each render the group label and disagree on its role.

## Decision
1. `PageHeader`, `SectionHeading`, `EmptyState` and `DataTable` live in `src/renderer/components/patterns/`, which a task creates, each with its own stylesheet. These stylesheets are the pattern files of ADR-0070. No `ActionList` or `Button` component is added under this ADR.
2. Each of `src/renderer/views/Settings.tsx`, `src/renderer/views/RepoPage.tsx`, the Jobs view and the job page renders exactly one `PageHeader` as its first child. It has a title, at most one line of context and an optional actions slot. The page-title heading element comes only from `PageHeader` (enforced by `test/unit/pageHeader.test.tsx`, which a task creates, rendering each view).
3. A plugin page's tab panel renders no heading element of its own and no page title or repo name, because the `PageHeader` already shows them (enforced by `test/unit/pluginPage.test.tsx`).
4. Page section titles on the job page and on plugin pages, such as Deliveries or Related tasks, render through `SectionHeading` (enforced by `test/unit/pluginPage.test.tsx`).
5. A list's group label is rendered by the list component under `src/renderer/plugins/` alone, as one element with `role="heading"` and `aria-level="3"`. No other component sets that role or level on a group label (enforced by `test/unit/pluginList.test.tsx`, which a task creates).
6. No `.tsx` file under `src/renderer/plugins/` renders a `table`, `thead`, `tbody`, `tr`, `th` or `td` element except through `DataTable`. The document primitive's Markdown tables also render through `DataTable` (enforced by a parsed-code case a task adds to `scripts/check-renderer-boundaries.mts`, run by `pnpm run lint:renderer`).
7. `DataTable` sizes each column to its content, and one column per table, the longest text column, takes the remaining width. A column marked numeric aligns right and uses tabular figures. Only `DataTable` sets column widths (enforced by `test/unit/dataTable.test.tsx`, which a task creates).
8. `EmptyState` renders one muted line and an optional action. It is used in the Jobs view's Waiting for you, Running and Finished groups and in the repo page's Jobs tab when that list from `src/renderer/selectors/jobList.ts` is empty (enforced by `test/unit/pageHeader.test.tsx`).
9. No file under `src/renderer/plugins/` imports `EmptyState`, and ADR-0058 clause 14 holds: a plugin page draws exactly what the plugin returns (enforced by a case a task adds to `scripts/check-renderer-boundaries.mts`, and by `test/unit/pluginPage.test.tsx` rendering an empty result).
10. The ADR-0062 clause 7 page action buttons render a page status's first action with the existing primary button style and every later action with the secondary style (enforced by `test/unit/pluginPage.test.tsx`).
11. The `repo.card` slot buttons (ADR-0062 clause 4) and the Update button (R-189) keep their current styles under this ADR.
12. Trust: titles, context lines, cell values, labels and action labels that come from a plugin are hostile. They reach these components only as React text children, as ADR-0049 clause 3 says (enforced by `pnpm run lint:renderer` and `test/unit/pluginPage.test.tsx`).

## Consequences
Easier:
- Views get consistent titles, section headings, empty states and tables by composing four components.
- Plugin tables size sensibly without per-table styling.
- Plugin pages stay a faithful drawing of plugin output.

Harder:
- A variation on a pattern means extending the shared component instead of writing local markup.
- Until ActionList and Button land (R-199, R-201), row actions and button weights outside plugin page actions keep their current markup.
- Views get no automatic guard on primary button count.
