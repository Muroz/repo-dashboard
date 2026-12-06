# ADR-0054: The git detail pool size is one constant from 4 to 8, chosen by the fastest loaded bench:scan run, and plugin launch and Refresh calls keep sharing it

Date: 2026-12-05
Applies to: src/main/scan/**

## Status
Accepted

## Relations
- Related to [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md)
- Related to [ADR-0047](0047-plugins-are-added-only-by-hand-start-disabled-run-.md)
- Related to [ADR-0051](0051-the-scanner-upgrade-is-measured-first-by-a-committ.md)
- Related to [ADR-0052](0052-the-scanner-upgrade-s-acceptance-target-is-scan-en.md)
- Amended by [ADR-0057](0057-job-calls-go-through-the-one-runner-in-their-own-s.md) clause 4

## Context
R-120 and owner's answer 5 let the upgrade tune the git detail pool within ADR-0003 clause 6's 'about 8', and only from 4 to 8. The size is the one that gives the fastest `pnpm bench:scan --load` run. Under load, more concurrent git processes can be slower than fewer.

R-99 and ADR-0047 clause 14 require plugin launch and Refresh calls to share the same limit. ADR-0008 clause 2 runs fetches in the same pool.

Without this decision, a contributor could:
- pick a size from an idle run;
- move outside the range, which R-116 and ADR-0051 clause 6 reserve for a further ADR;
- split the limit, giving plugins their own pool.

## Decision
1. The pool size is defined once, as an exported constant in `src/main/scan/pool.ts`. Every git detail, worktree status, fetch and plugin launch or Refresh job takes its limit from that constant (enforced by `src/main/scan/__tests__/orchestrator.test.ts`).
2. The constant is an integer from 4 to 8 inclusive (enforced by a case in `src/main/scan/__tests__/orchestrator.test.ts` that imports the constant and asserts the range).
3. The chosen value is the one with the lowest scan-end time among `pnpm bench:scan --load` runs at each size the task tried. The task records each size's result in `docs/perf/scan-100.md`, next to the ADR-0052 figures.
4. Plugin launch and Refresh calls still run in that pool and count against the same limit, as ADR-0047 clause 14 says. No separate limit or pool exists for plugins (enforced by `src/main/scan/__tests__/orchestrator.test.ts` asserting that git and plugin jobs together never exceed the constant).
5. A size below 4 or above 8 needs a new ADR that amends ADR-0003 clause 6 and quotes the loaded benchmark output, as ADR-0051 clause 6 requires.

## Consequences
Easier: the pool size is tuned on evidence from the conditions that failed, in one place, and the range test stops accidental drift.

Harder: the best size depends on the benchmark machine and load, so a size that is fastest in CI may not be fastest for every user. Changing it means re-running the loaded benchmark. Plugins and fetch still compete with git details for the same slots.
