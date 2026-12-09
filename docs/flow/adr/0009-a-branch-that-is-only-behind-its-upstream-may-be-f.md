---
status: accepted
date: 2026-11-30
applies-to: [src/main/ipc/fastForward.ts, src/main/git/**]
relations:
  - kind: amends
    adr: ADR-0001
    clauses: [4]
    note: allows `git merge --ff-only`, only on an explicit click.
  - kind: amends
    adr: ADR-0006
    clauses: [10]
    note: adds the paths through which updating the work tree can start a program.
  - kind: related-to
    adr: ADR-0008
  - kind: amended-by
    adr: ADR-0015
    clauses: [2]
  - kind: amended-by
    adr: ADR-0015
    clauses: [6]
  - kind: amended-by
    adr: ADR-0016
    clauses: [5]
  - kind: related-to
    adr: ADR-0020
    clauses: [3]
  - kind: related-to
    adr: ADR-0032
    clauses: [3]
---

# A branch that is only behind its upstream may be fast-forwarded on the user's click, behind an opt-in setting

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
