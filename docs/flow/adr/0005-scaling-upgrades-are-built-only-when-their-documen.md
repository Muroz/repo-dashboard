---
status: accepted
date: 2026-11-08
applies-to: [src/main/scan/**, src/main/git/**]
relations:
  - kind: related-to
    adr: ADR-0001
  - kind: related-to
    adr: ADR-0002
  - kind: related-to
    adr: ADR-0003
  - kind: related-to
    adr: ADR-0004
  - kind: amended-by
    adr: ADR-0050
    clauses: [2]
  - kind: related-to
    adr: ADR-0051
  - kind: related-to
    adr: ADR-0052
  - kind: related-to
    adr: ADR-0053
---

# Scaling upgrades are built only when their documented trigger is hit, and the git cache never skips status

## Context
The MVP design of a main-thread scanner, one git process per command and JSON storage covers about 100 repos and hundreds of notes. A documented scaling path lists each upgrade and its trigger: fdir with a worker-thread scanner, fewer git calls per repo, a git-result cache, SQLite with migrations, and a zod-typed IPC contract with a GitSource interface. Building these early adds complexity. Some upgrades also carry correctness traps: index and HEAD mtimes do not change on working-tree edits, and fetch would break R-19 and R-30.

## Decision
1. No scaling-path upgrade is built until its trigger is met.
2. The scanner upgrade is triggered by repos reaching the thousands, or by the 3-second listing target being missed.
3. Fewer git calls per repo are triggered by process spawning dominating refresh time.
4. The git-result cache is triggered by repeat refreshes at that scale.
5. SQLite is triggered by notes reaching the thousands, or by a feature needing queries or history.
6. The typed IPC contract and GitSource are triggered by adding file watching or opt-in fetch.
7. A git-result cache keyed on the mtimes of .git/index, HEAD and refs may skip log, remote and worktree calls, but always re-runs status unless file watching is also in place.

## Consequences
The MVP stays small and simple, but contributors must measure performance before they optimize. A cache that skips status would show stale dirty counts and violate R-14, so review must enforce clause 7. A move to SQLite must import the existing JSON notes without changing their keys (ADR-0004). Any fetch added through GitSource must follow ADR-0001 and ADR-0002.
