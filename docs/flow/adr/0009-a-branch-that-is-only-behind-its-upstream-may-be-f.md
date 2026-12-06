# ADR-0009: A branch that is only behind its upstream may be fast-forwarded on the user's click, behind an opt-in setting

Date: 2026-11-30
Applies to: src/main/ipc/fastForward.ts, src/main/git/**

## Status
Accepted

## Relations
- Amends [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md) clause 4: allows `git merge --ff-only`, only on an explicit click.
- Amends [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) clause 10: adds the paths through which updating the work tree can start a program.
- Related to [ADR-0008](0008-git-fetch-runs-only-when-the-user-turns-on-fetch-o.md)
- Amended by [ADR-0015](0015-the-fast-forward-drops-no-recurse-submodules-and-swi.md) clause 2
- Amended by [ADR-0015](0015-the-fast-forward-drops-no-recurse-submodules-and-swi.md) clause 6
- Amended by [ADR-0016](0016-the-fast-forward-is-refused-when-the-repo-s-config-could-steer-a-global-filter-or-move-the-work-tree.md) clause 5
- Related to [ADR-0020](0020-worktree-rows-reuse-the-repo-card-s-detail-pipelin.md) clause 3
- Related to [ADR-0032](0032-the-fast-forward-is-refused-when-the-work-tree-is-.md) clause 3

## Context
QA asked for a way to update a repo that is behind. Until now the app never changed a repo (R-19). A fast-forward is the one update that can't conflict or create a commit: the branch moves to its upstream's commit and the work tree follows. It still writes files, so it runs only when the user asks, and only where git can't lose their work.

## Decision
1. Settings gain `allowFastForward`, a boolean that defaults to `false`. With it off, no Update button shows and no code path runs `git merge`.
2. The only shape `runGit` accepts is `merge --ff-only --quiet --no-recurse-submodules @{upstream}`.
3. The Update button shows only when the branch is not detached, has an upstream, is 0 ahead and at least 1 behind, and has no staged or modified files. Untracked files are allowed; git refuses the merge when one would be overwritten, and the card shows git's message.
4. It runs only on a click, after a confirmation that names the branch, the upstream and the number of commits. A scan, a Refresh or a fetch never runs it.
5. The app refuses to update a repo that defines its own filter driver (the ADR-0006 clause 6 list is not empty) and says why on the card, because switching the driver off would write files in a form the repo doesn't expect.
6. Program paths, added to ADR-0006 clause 10's list. Every merge also passes `-c core.hooksPath=/dev/null` (no `post-merge`, `post-checkout` or `reference-transaction` hook), `-c gc.auto=0` and `-c maintenance.auto=false`, plus every option ADR-0006 clauses 4, 5 and 9 add.
7. After the merge, the app reloads that repo's details. A failure leaves the repo as git left it and shows git's message on the card.

## Consequences
R-19's "never changes a repo" now has one exception, which the user turns on and triggers per repo. Repos with their own filter drivers, such as some LFS setups defined in the repo's config rather than the user's, can't be updated from the app.
