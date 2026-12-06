# ADR-0003: Main-process fs.readdir scanner streams repo names first, then fills git details through a pool capped at about 8

Date: 2026-11-08
Applies to: src/main/scan/**

## Status
Accepted

## Relations
- Related to [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md)
- Related to [ADR-0004](0004-settings-and-notes-live-in-two-atomically-written-.md)
- Related to [ADR-0005](0005-scaling-upgrades-are-built-only-when-their-documen.md)
- Related to [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md)
- Amended by [ADR-0007](0007-the-scanner-resolves-symlinks-in-a-configured-root.md) clause 1
- Related to [ADR-0019](0019-loading-placeholders-reserve-the-loaded-size-and-o.md) clauses 5, 6
- Related to [ADR-0020](0020-worktree-rows-reuse-the-repo-card-s-detail-pipelin.md) clause 6
- Related to [ADR-0043](0043-issue-and-pull-request-counts-contact-only-github-.md)
- Related to [ADR-0047](0047-plugins-are-added-only-by-hand-start-disabled-run-.md)
- Related to [ADR-0051](0051-the-scanner-upgrade-is-measured-first-by-a-committ.md)
- Related to [ADR-0054](0054-the-git-detail-pool-size-is-one-constant-from-4-to.md)

## Context
Repos must be found recursively, including nested repos and .git files (R-1, R-4). The scan must skip .git, node_modules, build output and user ignore globs (R-3, R-10), must not follow symlinks, and must list each repo once (R-5, R-9). Names must appear within 3 seconds for about 100 repos, with details filling in per entry (R-6). Errors must stay local to the affected entry (R-7), and only one scan may run at a time (R-2).

## Decision
1. The scanner walks each root with Node's fs.readdir in the main process and never follows symbolic links.
2. It dedupes repos by realpath.
3. It never descends into .git, the built-in skip list or folders matching picomatch ignore globs relative to the root.
4. It keeps descending into working trees to find nested repos.
5. It sends each repo's name and path to the UI over IPC as soon as it finds the repo, before running any git command.
6. Git detail jobs run in a pool of no more than about 8 concurrent processes, and each entry's result, or its error, goes to the UI as soon as that entry finishes.
7. A scan request is ignored while a scan is in progress.

## Consequences
The listing appears quickly, and slow or broken repos do not block other entries. A single unreadable folder produces an inline error and does not abort the scan. Symlinked repos outside the roots are not found. The scanner runs on the main thread, which is fine at about 100 repos but must move to fdir in a worker thread when the scaling triggers are hit (see ADR-0005). Linked worktrees are attached to their main repo rather than listed as separate entries. The scanner runs git in every repo it finds, including ones the user didn't write, so ADR-0006 applies to every detail job.
