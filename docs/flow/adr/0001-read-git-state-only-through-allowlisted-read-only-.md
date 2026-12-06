# ADR-0001: Read git state only through allowlisted read-only system git commands with GIT_OPTIONAL_LOCKS=0

Date: 2026-11-08
Applies to: src/main/git/**, src/main/scan/**, src/main/ipc/fastForward.ts, scripts/check-git-boundaries.mts

## Status
Accepted

## Relations
- Related to [ADR-0002](0002-the-app-makes-no-network-requests-any-future-fetch.md)
- Related to [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md)
- Related to [ADR-0005](0005-scaling-upgrades-are-built-only-when-their-documen.md)
- Amended by [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) clause 6
- Amended by [ADR-0008](0008-git-fetch-runs-only-when-the-user-turns-on-fetch-o.md) clauses 3 and 4
- Amended by [ADR-0009](0009-a-branch-that-is-only-behind-its-upstream-may-be-f.md) clause 4
- Amended by [ADR-0010](0010-the-read-only-allowlist-accepts-a-capped-log-of-th.md) clause 3
- Related to [ADR-0020](0020-worktree-rows-reuse-the-repo-card-s-detail-pipelin.md) clauses 1, 3
- Related to [ADR-0031](0031-an-unaccepted-xcode-licence-on-the-git-shim-is-rep.md) clause 1
- Amended by [ADR-0044](0044-counts-requests-get-credentials-from-git-credentia.md) clause 3
- Amended by [ADR-0048](0048-the-network-and-read-only-lockdowns-bind-the-app-s.md) clause 4
- Related to [ADR-0051](0051-the-scanner-upgrade-is-measured-first-by-a-committ.md)
- Related to [ADR-0053](0053-per-repo-git-work-is-cut-only-by-merging-or-droppi.md)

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
