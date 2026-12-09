---
status: accepted
date: 2026-11-08
applies-to: [src/main/git/**, src/main/scan/**, src/main/ipc/fastForward.ts, scripts/check-git-boundaries.mts]
relations:
  - kind: related-to
    adr: ADR-0002
  - kind: related-to
    adr: ADR-0003
  - kind: related-to
    adr: ADR-0005
  - kind: amended-by
    adr: ADR-0006
    clauses: [6]
  - kind: amended-by
    adr: ADR-0008
    clauses: [3, 4]
  - kind: amended-by
    adr: ADR-0009
    clauses: [4]
  - kind: amended-by
    adr: ADR-0010
    clauses: [3]
  - kind: related-to
    adr: ADR-0020
    clauses: [1, 3]
  - kind: related-to
    adr: ADR-0031
    clauses: [1]
  - kind: amended-by
    adr: ADR-0044
    clauses: [3]
  - kind: amended-by
    adr: ADR-0048
    clauses: [4]
  - kind: related-to
    adr: ADR-0051
  - kind: related-to
    adr: ADR-0053
---

# Read git state only through allowlisted read-only system git commands with GIT_OPTIONAL_LOCKS=0

## Context
Branch, dirty counts, ahead/behind, last commit, remotes and worktrees must match what `git status` and `git worktree list` report (R-13 to R-18). Scanning must never change repo state or file modification times (R-19). Parsing git's own porcelain output gives exact parity with no native modules. Git's index refresh during status would otherwise write to .git and change mtimes.

## Decision
1. Every git invocation goes through one main-process helper, `runGit` in `src/main/git/runGit.ts`.
2. The helper spawns the system `git` binary with `GIT_OPTIONAL_LOCKS=0` in its environment.
3. The helper rejects any invocation outside a read-only allowlist: `status --porcelain=v2 --branch`, `log -1`, `remote -v`, `worktree list --porcelain` and `rev-parse`.
4. fetch, pull, checkout, commit and any other state-changing command are never run.
5. No git library such as libgit2, isomorphic-git or simple-git is used.
6. Branch, status, commit, remote and worktree details come only from the helper's output. The app never parses git's internal files to get them.

## Consequences
Displayed state matches the git CLI exactly, and repos are left untouched. Each detail costs a process spawn, which is acceptable at about 100 repos but becomes the bottleneck at larger scale (see ADR-0005). Adding a command means extending the allowlist, confirming it is read-only, and checking it against ADR-0006. Ahead and behind counts reflect only the last fetch the user ran themselves, so the UI must show that hint (R-15).
