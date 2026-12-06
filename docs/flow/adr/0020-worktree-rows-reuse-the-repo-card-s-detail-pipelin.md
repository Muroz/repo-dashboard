# ADR-0020: Worktree rows reuse the repo card's detail pipeline and component, load details only on expand, and treat worktree paths from git as hostile data

Date: 2026-11-30
Applies to: src/renderer/components/WorktreeSection.tsx, src/renderer/components/repoCard/**, src/main/ipc/worktreeDetails.ts, src/main/git/worktrees.ts

## Status
Accepted

## Relations
- Related to [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md) clauses 1, 3
- Related to [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md) clause 6
- Related to [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) clauses 1, 2
- Related to [ADR-0009](0009-a-branch-that-is-only-behind-its-upstream-may-be-f.md) clause 3
- Related to [ADR-0019](0019-loading-placeholders-reserve-the-loaded-size-and-o.md)
- Related to [ADR-0028](0028-when-a-repo-s-last-linked-worktree-goes-away-its-w.md) clause 4

## Context
R-56 supersedes R-47: a card's "Current worktrees" section lists each worktree as one aligned row with path, branch or Detached, a change summary, upstream state and Open, Finder and Terminal actions, with prunable or missing worktrees labelled instead. R-57 requires expanding a row to show the same details a card shows for a repo, with at most one row per card expanded. Owner answer Q6 asked for the worktree view to be reworked rather than only restyled. Worktree paths come from `git worktree list --porcelain` output in a scanned repo, which ADR-0006 clause 1 treats as attacker-controlled, and those paths may lie outside any scanned root. Without a decision, contributors write a second detail component that drifts from the card, run git in every worktree during the scan and blow the pool budget, or pass a planted path to a shell.

## Decision
1. A worktree row's expanded details render with the same `RepoDetails` component the card uses, fed by the same main-process detail function. No worktree-specific copy of the branch, change, upstream or last-commit display exists.
2. Git commands for a worktree's details run through `runGit` (ADR-0001 clause 1) with only the existing allowlisted read-only shapes and every ADR-0006 option, with the worktree path as the working directory.
3. The collapsed row shows its change summary and upstream state from one `status --porcelain=v2 --branch` per worktree, run in the ADR-0003 clause 6 pool after the repo's own details. Last commit and commit lists load only when the user expands the row.
4. At most one worktree row per card is expanded. Expanding one collapses the other, and its in-flight detail request is cancelled.
5. A worktree that `worktree list` marks prunable, or whose path doesn't exist, shows that label in place of its change summary and upstream state, and no git command runs for it.
6. The path column shows the path relative to the repo's realpath when it is inside it, otherwise with the home directory replaced by `~`. The column layout uses one CSS grid per card so rows align.
7. Fast-forward (ADR-0009) is not offered in worktree rows. The Update button stays on the repo card only.
8. Trust: worktree paths, branch names and every other field from `git worktree list` and the per-worktree commands are hostile data from the repo. The app shows them as text only, passes a path to Open, Finder and Terminal as one argv element through `shell.openPath` or `spawn` without a shell, and first checks it with `fs.realpath` and an absolute-path test. The user's own git config and the app's code are trusted.

## Consequences
Repo and worktree details look and behave the same and change together, and expanding a worktree costs a few git calls only when asked. Scans run one extra status per worktree, so repos with many worktrees take longer to fill in. Updating a worktree's branch still needs the user to work outside the app, and any future worktree action must keep paths out of shells.
