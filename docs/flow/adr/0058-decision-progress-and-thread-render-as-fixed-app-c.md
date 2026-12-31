---
status: accepted
date: 2026-12-06
applies-to: [src/renderer/plugins/**, src/renderer/components/repoCard/**, src/renderer/selectors/**, src/renderer/store/**, protocol/schemas/**]
relations:
  - kind: amends
    adr: ADR-0049
    clauses: [1, 9, 11]
  - kind: related-to
    adr: ADR-0019
  - kind: related-to
    adr: ADR-0055
  - kind: related-to
    adr: ADR-0057
  - kind: amended-by
    adr: ADR-0061
    clauses: [3]
  - kind: amended-by
    adr: ADR-0062
    clauses: [4, 5, 12]
  - kind: amended-by
    adr: ADR-0064
    clauses: [13]
  - kind: related-to
    adr: ADR-0066
    clauses: [3]
  - kind: related-to
    adr: ADR-0071
---

# Decision, progress and thread render as fixed app components, a version 1 card action may run a declared action, and a waiting decision always wins the repo.card slot

## Context
R-103 (reworded) lets a version 1 plugin's `repo.card` action target `{ "run": "<action id>" }`. ADR-0049 clause 11 allows only page targets. R-102 (reworded) and owner answer 5A let a job waiting at a decision take the fixed-height slot ahead of other plugins' badges, while ADR-0049 clause 9 shows the first applicable plugin. R-124 starts an action only after the user's press, its confirmation and its input form. R-132 and R-133 define the decision primitive and forbid sending an answer twice. R-135 keeps the progress log box at a fixed height (ADR-0019). R-136 and R-137 define the thread and its reply box. R-131 adds cancel. R-134 adds the waiting badge. R-138 adds job lists. R-142 forbids an app-made empty state. Without a decision, plugin text could be rendered as markup, answers could be re-sent after a re-render, logs could shift the layout, and the waiting badge could hide behind +N.

## Decision
1. The `decision`, `progress` and `thread` primitives render only through components under `src/renderer/plugins/`, which a task will create, one per primitive. They take every style value from semantic tokens, and ADR-0049 clauses 2 to 4 apply to them (enforced by `pnpm run lint:styles`, `pnpm run lint:vars` and `pnpm run lint:renderer`).
2. A decision's summary and detail document are parsed only by `src/renderer/plugins/documentBlocks.ts`. Titles, option labels, log lines, phase labels and message text render as React text children (enforced by `test/unit/pluginDocumentBlocks.test.ts` and `pnpm run lint:renderer`).
3. In a version 1 plugin, a `repo.card` action's target is either a `page` id or a `run` id that the same `describe` declares with repo scope. A `run` id that is undeclared or has no-repo scope, and any target in a version 0 plugin other than a page, fails validation (enforced by `test/unit/protocolSchemas.test.ts` and `test/unit/pluginRegistry.test.ts`).
4. Pressing an action shows its confirmation text first, when it has some, and then its input form, when it has fields, built from the same field components as plugin settings fields (R-105). `run` is requested only after the user confirms and submits. Cancelling either step requests nothing (enforced by `test/unit/pluginActions.test.tsx`, which a task will create).
5. When main returns `DUPLICATE`, the renderer starts nothing and offers Open on the existing job. An action without inputs that already has a running or waiting job on that repo shows Open in place of its button (enforced by `test/unit/pluginActions.test.tsx`).
6. A decision draws its first option as the main button, with a notes field. A discarding option asks for confirmation before it is sent. An option that requires notes stays disabled while the trimmed notes are empty (enforced by `test/unit/decisionBlock.test.tsx`, which a task will create).
7. A sent answer is held in `src/renderer/store/jobsStore.ts`, which a task will create, keyed by plugin path, job id and decision id. The decision's buttons stay disabled until the job's next event, also after a remount or after leaving and reopening the thread (enforced by `test/unit/decisionBlock.test.tsx`).
8. A Cancel control shows only for actions declared cancellable. It asks for confirmation, and the job shows as cancelling until a `done` event or a stopped state arrives (enforced by `test/unit/progressBlock.test.tsx`, which a task will create).
9. The progress log box keeps the last 200 lines, a constant in its component. Its height comes from a token. It follows the newest line unless the user has scrolled up, and its height never changes as lines arrive (enforced by `e2e/layoutShift.spec.ts`, running the example plugin's sample job).
10. A thread appends new messages below the existing ones without moving what is on screen. A thread message's body never holds another thread (enforced by `test/unit/protocolSchemas.test.ts`).
11. A thread with `acceptsText: true` has a reply box fixed at the bottom that sends `message`. A thread with `acceptsText: false` renders no reply box, only the open decision's buttons and notes field (enforced by `test/unit/threadBlock.test.tsx`, which a task will create).
12. In the `repo.card` slot, a job on that repo that is waiting at a decision, from any enabled plugin, takes the slot ahead of every status badge. It shows as a warning badge naming the job and the decision, with an Open action to the job's thread, and the others go behind +N. The slot's height never changes (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx` and `e2e/layoutShift.spec.ts`).
13. Job lists for a repo page and for the no-repo nav page are built in one place, `src/renderer/selectors/jobList.ts`, which a task will create: running and waiting jobs first, then finished jobs, newest first within each group (enforced by `src/renderer/selectors/jobList.test.ts`, which the same task creates).
14. A plugin page draws exactly the primitives the plugin returns. No file under `src/renderer/plugins/` adds an empty-state message or placeholder of its own (enforced by `test/unit/pluginPage.test.tsx`, which a task will create, rendering an empty result).
15. Identifiers: the renderer opens a thread or sends an answer, cancel or message by plugin path, job id and, for an answer, decision id. A `STALE` reply shows an error card in place and re-enables nothing. A decision event that is not the job's latest open decision renders without active buttons (enforced by `test/unit/decisionBlock.test.tsx`).
16. Trust: every value in these primitives comes from a plugin and is hostile. It reaches the user only as text or as ADR-0049 restricted Markdown. The user's notes and reply text are sent to main as plain strings and are never rendered as markup.

## Consequences
Jobs get a consistent, layout-stable UI that can't be tricked into markup or duplicate answers. A pending decision is always visible on its card. Card actions can start work directly. The slot logic now ranks across plugins rather than by plugin order. The decision and progress components carry state that must live in a store, not in local component state. Version 0 schemas must keep rejecting `run` targets.
