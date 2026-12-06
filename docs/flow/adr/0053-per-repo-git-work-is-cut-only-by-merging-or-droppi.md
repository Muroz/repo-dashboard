# ADR-0053: Per-repo git work is cut only by merging or dropping redundant allowlisted read-only calls, and every detail field is read fresh on every refresh

Date: 2026-12-05
Applies to: src/main/git/**, src/main/scan/**

## Status
Accepted

## Relations
- Related to [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md)
- Related to [ADR-0005](0005-scaling-upgrades-are-built-only-when-their-documen.md)
- Related to [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md)
- Related to [ADR-0052](0052-the-scanner-upgrade-s-acceptance-target-is-scan-en.md)

## Context
R-119 and feedback item 2 call for fewer git calls per repo, the upgrade that ADR-0005 clause 3 triggers when process spawning dominates refresh time. Owner's answer 6 allows only one way to get there: merge or drop redundant read-only calls. Examples:
- take branch, upstream and ahead/behind from the one `status --porcelain=v2 --branch` call;
- fold the commit and remote reads together.

The answer rules out reusing results keyed on HEAD or ref changes.

Without this decision, there are shortcuts that would cut spawns but break existing decisions:
- adding a new git shape to the allowlist, which breaks ADR-0001 clause 3;
- reading `.git/HEAD` or refs directly, which breaks ADR-0001 clause 6;
- caching an earlier refresh's result, which breaks ADR-0005 clause 7 and R-119;
- dropping an ADR-0006 option to save work.

## Decision
1. Each repo's details are read by the per-repo detail function in `src/main/git/repoDetails.ts`. It gets branch, upstream and ahead/behind only by parsing one `status --porcelain=v2 --branch` call with `src/main/git/parseStatus.ts`, and runs no separate call for any of them (enforced by a case in `src/main/scan/__tests__/orchestrator.test.ts` that counts `fakeGit` calls by shape per repo).
2. The upgrade uses only shapes the allowlist in `src/main/git/allowlist.ts` already accepts. It adds, widens or removes no shape (enforced by `test/unit/allowlistUnchanged.test.ts` and `test/git-allowlist.test.ts`).
3. The number of `runGit` calls per repo for a default-settings refresh is fixed by a test. A change that raises it fails, and a change that lowers it updates the expected count in the same diff (enforced by `src/main/scan/__tests__/orchestrator.test.ts`).
4. A call is dropped only when its fields come from another call in the same refresh of the same repo. Every field the card showed before the upgrade (branch, upstream state, changes, last commit, remote and worktree list) is still shown (enforced by `src/main/git/getStatus.integration.test.ts` and `src/main/scan/orchestrator.integration.test.ts`).
5. No file under `src/main/git/` or `src/main/scan/` reads `HEAD`, `refs`, `packed-refs`, `index` or any other file under a repo's `.git` folder to get detail values. `src/main/git/repoFilters.ts` keeps its ADR-0006 clause 7 and ADR-0014 reads for config files only (enforced by a parsed-code rule added to `scripts/check-git-boundaries.mts` that reports `fs` read calls in those folders outside `repoFilters.ts`, run as `pnpm run lint:git`).
6. Every call still goes through `runGit` in `src/main/git/runGit.ts` with `GIT_OPTIONAL_LOCKS=0` and every ADR-0006, ADR-0011 and ADR-0012 option and environment value. Merging calls never removes an option from a call (enforced by `test/run-git.test.ts`).
7. No detail result, parsed value or git output is kept in the main process between refreshes. Every detail command for every repo runs again on each refresh (enforced by a case in `src/main/scan/__tests__/orchestrator.test.ts` that runs two refreshes with `fakeGit` and asserts the full per-repo call set on the second). The renderer's display of a card's last details while a refresh reads them again (clause 9) does not count as reusing a result.
8. Building the git-result cache of ADR-0005 clause 7 is not part of this upgrade. It still needs the ADR-0005 clause 4 trigger and its own ADR.
9. Identifiers: a detail result is tagged with the scan it belongs to and the repo realpath. The renderer's `src/renderer/store/scanStore.ts` drops a result whose scan is not the current one or whose realpath is not in the current scan. When the current scan finds an entry again, the store does not clear that entry's current details or mark it loading. The card keeps showing its last details, with the same rows and sizes, until this scan's result for it arrives, and then shows that result whole (R-54, ADR-0019 clause 5). The store never fills a field that is missing from the new result with the previous refresh's value (enforced by `src/renderer/store/scanStore.test.ts`).
10. Trust: scanned repos stay hostile (ADR-0006 clause 1). Output of a merged call is parsed as data only, by `src/main/git/parseStatus.ts` and the existing readers, and shown as text. The system git and the app's code are trusted.

## Consequences
Easier: each refresh spawns fewer processes, which attacks the measured cost directly. A call-count test makes a later regression visible at once.

Harder: per-repo details now depend on parsing richer output from fewer calls, so parser bugs affect more fields. The savings stop at what the existing allowlist can express. A bigger cut, such as a new combined shape or a cache, needs another ADR.
