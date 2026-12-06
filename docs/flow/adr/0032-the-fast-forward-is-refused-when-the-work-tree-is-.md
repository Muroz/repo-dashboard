# ADR-0032: The fast-forward is refused when the work tree is any folder other than the repo's own, including a subfolder of the scanned folder

Date: 2026-12-01
Applies to: src/main/ipc/fastForward.ts

## Status
Accepted

## Relations
- Amends [ADR-0016](0016-the-fast-forward-is-refused-when-the-repo-s-config-could-steer-a-global-filter-or-move-the-work-tree.md) clause 3
- Related to [ADR-0009](0009-a-branch-that-is-only-behind-its-upstream-may-be-f.md) clause 3
- Related to [ADR-0033](0033-a-refused-fetch-still-runs-rev-parse-and-the-fast-forward-tests-name-their-rows.md) clause 2

## Context
Reworded R-43, feedback items 25 to 27, and the owner's answer A to question 5. ADR-0016's title and its consequences say the fast-forward is refused when the work tree is outside the scanned folder. The code is stricter: like ADR-0016 clause 3, it refuses any folder whose realpath differs from the scanned repo's. A contributor following the title could loosen the code to allow a subfolder. A `core.worktree` pointing at a subfolder still makes a merge write files into a place the user didn't choose.

## Decision
1. Before reading status, `src/main/ipc/fastForward.ts` runs `rev-parse --show-toplevel` through `runGit`. It refuses with `WORK_TREE` unless that folder's realpath equals the scanned repo's realpath, and names the folder on the card.
2. A subfolder of the scanned folder, a parent folder or any unrelated folder is refused the same way (enforced by a subfolder row in `test/integration/fastForward.integration.test.ts`).
3. Comments in `src/main/ipc/fastForward.ts` describe the rule as any folder other than the repo's own, never as outside the scanned folder.
4. Trust: the output of `rev-parse --show-toplevel` comes from the hostile repo's config (ADR-0006 clause 1). It is compared only after `fs.realpath` and is shown only as text.

## Consequences
Easier: the wording now matches the code, so nobody loosens the check by mistake. Harder: a repo that deliberately sets `core.worktree` to a subfolder can never be updated from the app.
