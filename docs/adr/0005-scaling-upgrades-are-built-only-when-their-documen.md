# ADR-0005: Scaling upgrades are built only when their documented trigger is hit, and the git cache never skips status

## Status
Proposed

## Relations
- Related to [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md)
- Related to [ADR-0002](0002-the-app-makes-no-network-requests-any-future-fetch.md)
- Related to [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md)
- Related to [ADR-0004](0004-settings-and-notes-live-in-two-atomically-written-.md)

## Context
The MVP design of a main-thread scanner, one git process per command and JSON storage covers about 100 repos and hundreds of notes. A documented scaling path lists each upgrade and its trigger: fdir with a worker-thread scanner, fewer git calls per repo, a git-result cache, SQLite with migrations, and a zod-typed IPC contract with a GitSource interface. Building these early adds complexity. Some upgrades also carry correctness traps: index and HEAD mtimes do not change on working-tree edits, and fetch would break R-19 and R-30.

## Decision
No scaling-path upgrade is built until its trigger is met. The scanner upgrade is triggered by repos reaching the thousands or the 3-second listing target being missed. Fewer git calls are triggered by process spawning dominating refresh time. The git cache is triggered by repeat refreshes at that scale. SQLite is triggered by notes reaching the thousands or a feature needing queries or history. The typed IPC contract and GitSource are triggered by adding file watching or opt-in fetch. Any git-result cache keyed on .git/index, HEAD and refs mtimes may skip log, remote and worktree calls, but must always re-run status unless file watching is also in place.

## Consequences
The MVP stays small and simple, but contributors must measure performance before they optimize. A cache that skips status would show stale dirty counts and violate R-14, so this rule must be enforced in review. A move to SQLite must import the existing JSON notes without changing their keys (ADR-0004). Any fetch added through GitSource must follow ADR-0001 and ADR-0002.
