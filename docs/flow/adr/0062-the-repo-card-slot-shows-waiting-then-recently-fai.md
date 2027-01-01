---
status: accepted
date: 2026-12-25
applies-to: [src/renderer/components/repoCard/**, src/renderer/plugins/**, src/renderer/selectors/jobList.ts, src/renderer/store/jobsStore.ts]
relations:
  - kind: amends
    adr: ADR-0058
    clauses: [4, 5, 12]
  - kind: amends
    adr: ADR-0049
    clauses: [9]
  - kind: related-to
    adr: ADR-0061
  - kind: related-to
    adr: ADR-0063
  - kind: related-to
    adr: ADR-0068
    clauses: [8]
  - kind: related-to
    adr: ADR-0071
  - kind: related-to
    adr: ADR-0076
  - kind: related-to
    adr: ADR-0077
---

# The repo.card slot shows waiting, then recently failed, then running jobs, then a plugin badge with up to two buttons, and every action opens one combined dialog and then the job page

## Context
R-102, R-134, R-160 and feedback item 12 replace ADR-0058 clause 12's rule that a waiting decision wins the slot. The owner fixed the slot order: waiting, then failed since last opened, then running, then the plugin badge, with the rest under "N more". The owner also kept the second card action as a secondary button. R-124 and item 13 merge ADR-0058 clause 4's two steps, confirmation then form, into one dialog. R-150 draws page-status actions above the primitives. R-154 opens the job page as soon as `run` returns. Without one ordering function, different components would rank jobs differently. Without fixed slot sizes, the badge, Watch and Open states would move the card and break ADR-0019 and R-54.

## Decision
1. The slot's content is chosen in one function in `src/renderer/selectors/jobList.ts`, and no component ranks jobs itself (enforced by `src/renderer/selectors/jobList.test.ts`). It picks the first match in this order: a job on the repo waiting for the user, from any enabled plugin; a job that failed after its record's last-opened time; a running job; the first applicable plugin's badge.
2. A waiting job shows as a warning badge naming the job and its decision, with an Answer button that opens the job page. Its card gets the same amber edge token a behind repo uses (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx`).
3. A recently failed job shows a red badge with an Open button, and a running job shows a Watch button. Both open the job page (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx`).
4. A plugin badge shows that plugin's first `repo.card` action as the main button. Its second action, if any, shows as a secondary button beside it (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx`).
5. Every other applicable plugin and every other waiting, failed-since-opened and running job goes under one control labelled "N more". Done jobs, cancelled jobs and failed jobs already opened since they failed stay out of it. They are reached through the card's Jobs control, which reads "Jobs (N)" with the repo's job count (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx`).
6. Every slot state takes its height from the existing slot token. Switching between badge, waiting, failed and running states never changes the card's height (enforced by `e2e/layoutShift.spec.ts` with the example plugin's sample job).
7. A `repo.page` or `nav.page` status's actions render as buttons above the page's primitives, through the same action button component as the card. A `done` event's next steps render under the job's result through that component too (enforced by `test/unit/pluginPage.test.tsx`).
8. Pressing an action with confirmation text, input fields or both opens one dialog. The dialog holds the confirmation text above the form and one Run button. Preset input values show in it as read-only label and value pairs. `run` is requested only when Run is pressed, and closing the dialog requests nothing (enforced by `test/unit/pluginActions.test.tsx`).
9. A `select` field with a `default` starts at that value. Run stays disabled until every field has a value (enforced by `test/unit/pluginActions.test.tsx`).
10. When `run` returns a job id, the renderer opens that job's page at once. When it returns `DUPLICATE`, the renderer opens the existing job's page and starts nothing (enforced by `test/unit/pluginActions.test.tsx`).
11. Identifiers: the failed-since-opened test compares the app-clock time of the job's App end entry with the record's last-opened time (ADR-0063). A job whose record is gone or unknown is skipped and never counted. A slot button whose job returns `STALE` shows the error card in the slot's reserved space (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx`).

## Consequences
The user sees the most urgent job on each card, and starting an action needs one dialog and lands on the job page. The slot logic now depends on the jobs file's last-opened time and on all enabled plugins' jobs. Changing the ranking means changing this ADR and its tests, and every new slot state must fit the fixed height.
