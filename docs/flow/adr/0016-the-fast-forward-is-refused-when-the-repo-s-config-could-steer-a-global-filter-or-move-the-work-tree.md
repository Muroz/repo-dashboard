# ADR-0016: The fast-forward is refused when the repo's config could steer a filter from the user's own config, or puts the work tree outside the scanned folder

Date: 2026-11-30
Applies to: src/main/ipc/fastForward.ts, src/main/git/repoFilters.ts

## Status
Accepted

## Relations
- Amends [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) clause 7: `repoFilters.ts` also reads the repo's config files to find the update keys in clause 1.
- Amends [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) clause 10: adds a filter from the user's own config, such as git-lfs, that reads the repo's config during the fast-forward's checkout.
- Amends [ADR-0009](0009-a-branch-that-is-only-behind-its-upstream-may-be-f.md) clause 5: the app also refuses a repo that sets an update key or names another work tree.
- Amended by [ADR-0032](0032-the-fast-forward-is-refused-when-the-work-tree-is-.md) clause 3
- Amended by [ADR-0033](0033-a-refused-fetch-still-runs-rev-parse-and-the-fast-forward-tests-name-their-rows.md) clause 4: ADR-0033 clause 2 names the filter, work-tree and subfolder rows, and its Consequences list every kind of update key that blocks a fast-forward.
- Related to [ADR-0033](0033-a-refused-fetch-still-runs-rev-parse-and-the-fast-forward-tests-name-their-rows.md) clause 1

## Context
ADR-0009 clause 5 refuses a repo whose own config defines a filter driver. A filter the user's global config defines still runs on every file the fast-forward checks out. git-lfs is the common one: `git lfs install` adds `filter.lfs.process` to the user's global config, and an upstream commit only needs a `.gitattributes` line to send files through it.

git-lfs then reads the scanned repo's config. A repo can set `lfs.standalonetransferagent` and `lfs.customtransfer.<name>.path`, and git-lfs runs that path to download each file. It also reads `remote.<name>.lfsurl` and the `http` and proxy keys, passes `core.sshCommand` to ssh, and starts `git credential`, which runs the repo's `credential.helper` and `core.askPass`. Each of these breaks ADR-0006 clause 2.

Switching the global filter off, with `GIT_LFS_SKIP_SMUDGE=1` or an empty `-c filter.lfs.process=`, would check pointer files out in place of the real ones. ADR-0009 clause 5 gives that as its reason to refuse.

Separately, the handler runs `git merge` with the scanned folder as its working folder, but git writes the checkout into the work tree the repo's `core.worktree` names. A hostile repo can point that at any folder the user can write to.

## Decision
1. Before a fast-forward, `runGit` reads the repo's `config` and `config.worktree`, and every file they include, with `collectUpdateKeys` in `src/main/git/repoFilters.ts`. It refuses the merge if it finds any of these update keys:
   - any key in an `lfs` section, with or without a subsection;
   - `remote.<name>.lfsurl` and `remote.<name>.lfspushurl`;
   - `core.sshCommand` and `core.askPass`;
   - any key in a `credential` section, with or without a URL;
   - every key ADR-0014 clause 1 lists.
2. The reader errs toward refusing, as ADR-0014 clause 3 says. The `repo:fastForward` handler checks first and shows `CONFIG_KEY` with the first key found on the card.
3. Before it reads status, the handler runs `rev-parse --show-toplevel` through `runGit`. It refuses with `WORK_TREE`, and names the folder on the card, unless that folder's realpath equals the scanned realpath.
4. `test/integration/fastForward.integration.test.ts` has a row for each. The filter row puts a stand-in for git-lfs in the user's global config, which reads `lfs.standalonetransferagent` and `lfs.customtransfer.<name>.path` the way git-lfs does, and first shows that plain `git merge --ff-only` runs the planted program. The work tree row first shows that plain git writes into the folder `core.worktree` names.

## Consequences
A repo that sets any git-lfs key in its own config, or a per-repo credential helper, can't be updated from the app. The user updates it in a terminal. Repos that use git-lfs with only the global setup still update, and git-lfs downloads their files as usual.

A `.lfsconfig` file in the work tree can also set the git-lfs URL keys. git-lfs reads only a short list of keys from it, none of which names a program, so the app doesn't read it.
