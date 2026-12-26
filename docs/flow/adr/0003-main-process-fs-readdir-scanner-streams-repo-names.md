---
status: accepted
date: 2026-11-08
applies-to: [src/main/scan/**]
relations:
  - kind: related-to
    adr: ADR-0001
  - kind: related-to
    adr: ADR-0004
  - kind: related-to
    adr: ADR-0005
  - kind: related-to
    adr: ADR-0006
  - kind: amended-by
    adr: ADR-0007
    clauses: [1]
  - kind: related-to
    adr: ADR-0019
    clauses: [5, 6]
  - kind: related-to
    adr: ADR-0020
    clauses: [6]
  - kind: related-to
    adr: ADR-0043
  - kind: related-to
    adr: ADR-0047
  - kind: related-to
    adr: ADR-0051
  - kind: related-to
    adr: ADR-0054
  - kind: related-to
    adr: ADR-0059
---

# Main-process fs.readdir scanner streams repo names first, then fills git details through a pool capped at about 8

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
