---
status: accepted
date: 2026-12-25
applies-to: [src/renderer/views/**, src/renderer/selectors/jobList.ts, src/renderer/App.tsx, e2e/readonly-offline.spec.ts]
relations:
  - kind: amends
    adr: ADR-0047
    clauses: [16]
  - kind: amends
    adr: ADR-0057
    clauses: [15]
  - kind: amends
    adr: ADR-0058
    clauses: [13]
  - kind: related-to
    adr: ADR-0063
  - kind: related-to
    adr: ADR-0069
    clauses: [6, 7]
  - kind: related-to
    adr: ADR-0071
---

# The Jobs nav entry always shows, and the Jobs view, the job page and the repo page are app-owned views navigated by breadcrumb

## Context
R-101, R-144, R-151 to R-153, R-155, R-158, R-159 and R-138 apply. The owner chose to show Jobs in the header whatever plugins are enabled. ADR-0047 clause 16 and ADR-0057 clause 15 forbid any nav entry or job UI with no version 1 plugin enabled, and T-142 and T-145 test that. With the entry always present, someone could start polling, write jobs.json or spawn a plugin just to fill it. The job page and the repo page replace Back controls with breadcrumbs. Both are opened by ids that can go stale.

## Decision
1. The header always renders a Jobs nav entry. No other plugin nav entry renders with no plugin enabled, and T-142 and T-145 expect the entry (enforced by `e2e/readonly-offline.spec.ts` and `e2e/layoutShift.spec.ts` with default settings).
2. Rendering Jobs, the Jobs view or its count spawns no plugin or shell process, starts no poller timer and writes no file. With no version 1 plugin enabled, the view lists only the records the app already holds and is otherwise empty (enforced by `e2e/readonly-offline.spec.ts`).
3. The Jobs view's groups (Waiting for you, Running and Finished), each repo's Jobs tab and the waiting count all come from `src/renderer/selectors/jobList.ts`. Newest comes first within each group, and the Jobs tab lists running and waiting jobs first, then the last 20 finished (enforced by `src/renderer/selectors/jobList.test.ts`).
4. The Jobs nav count and the Repos view's "N jobs are waiting for your answer" line use the same waiting count. No count or line shows when it is 0 (enforced by `src/renderer/selectors/jobList.test.ts`).
5. The job page renders its parts in the R-155 order. A successful answer removes the question panel rather than disabling it. This amends ADR-0058 clause 7: a sent answer keeps the decision's buttons disabled until the answer call returns or the job's next event arrives, whichever comes first. An answer error other than `STALE` shows the error and enables the question's buttons again, and a `STALE` answer shows the error card and enables nothing (enforced by `test/unit/decisionBlock.test.tsx`).
6. The repo page, at `src/renderer/views/RepoPage.tsx` which a task will create, shows one tab per enabled plugin `repo.page` and a Jobs tab. Plugin pages, the job list and the job page show a breadcrumb and no Back control (enforced by `test/unit/pluginPage.test.tsx`).
7. A job page's breadcrumb records the view it was opened from, Repos or Jobs, and the repo. Clicking the repo returns to that repo page.
8. Identifiers: the repo page is opened by realpath, and a realpath missing from the latest scan shows a not-found message and calls no plugin. Its plugin tabs open pages through ADR-0049 clause 14, so a stale plugin path or page id returns `STALE` without spawning (enforced by `test/unit/pluginRunner.test.ts`).

## Consequences
Users always find their jobs in one place, and navigation is the same on every page. The default-settings e2e baselines change once. Any future nav entry still has to meet ADR-0047 clause 16, and the Jobs view may never be used as a reason to start polling.
