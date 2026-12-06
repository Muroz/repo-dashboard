# ADR-0015: The fast-forward drops `--no-recurse-submodules`, which git merge lacks, and switches off signature checks, autostash and submodule recursion with `-c`

Date: 2026-11-30
Applies to: src/main/ipc/fastForward.ts

## Status
Accepted

## Relations
- Amends [ADR-0009](0009-a-branch-that-is-only-behind-its-upstream-may-be-f.md) clause 2: the merge shape loses `--no-recurse-submodules`.
- Amends [ADR-0009](0009-a-branch-that-is-only-behind-its-upstream-may-be-f.md) clause 6: every merge passes three more `-c` options.
- Amends [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) clause 10: adds `merge.verifySignatures` with `gpg.program` to the list of paths.

## Context
Building the Update button (ADR-0009) on git 2.39 turned up three gaps.

- `git merge` has no `--no-recurse-submodules` option. Every merge in the ADR-0009 clause 2 shape fails with "unknown option", so no update can ever run.
- A repo can set `merge.verifySignatures=true` and `gpg.program` to a script of its own. `git merge --ff-only` then runs that script on each upstream commit that carries a signature header, before it moves the branch. A scanned repo controls both its config and the commits its upstream holds, so this breaks ADR-0006 clause 2.
- A repo can set `merge.autoStash=true`. git then stashes local changes before the merge and applies them after, which can leave a stash entry behind. The app checks for staged and modified files just before it merges, but a file can change in between. ADR-0009 allows a fast-forward only when the branch has no staged or modified files, and a stash writes the user's changes somewhere they did not ask for.

The integration test `test/integration/fastForward.integration.test.ts` shows that plain git runs the planted `gpg.program` and stashes with `merge.autoStash`.

## Decision
1. The only merge shape `runGit` accepts is `merge --ff-only --quiet @{upstream}`.
2. Every merge also passes `-c merge.verifySignatures=false`, so git never runs `gpg.program` during the update. This path joins ADR-0006 clause 10's list.
3. Every merge also passes `-c merge.autoStash=false`, so git refuses to update over local changes instead of stashing them.
4. Every merge also passes `-c submodule.recurse=false`, in place of the missing flag, so no git version updates a submodule's work tree during the update.
5. The options in ADR-0009 clause 6 stay as they are.

## Consequences
The Update button works with the git that ships with macOS. Signature checks a user turned on in a repo's config don't apply to updates from the app. After an update that moves a submodule pointer, the submodule's work tree stays where it was and the card shows it as modified, until the user runs `git submodule update`.
