# ADR-0006: Scanned repos are untrusted, so git never runs a program that a repo's own config names

Date: 2026-11-15
Applies to: src/main/git/**, src/main/ipc/fastForward.ts

## Status
Accepted

## Relations
- Amends [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md) clause 6: allows reading a repo's config files, only to find filter drivers to switch off.
- Related to [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md)
- Amended by [ADR-0008](0008-git-fetch-runs-only-when-the-user-turns-on-fetch-o.md) clause 10
- Amended by [ADR-0009](0009-a-branch-that-is-only-behind-its-upstream-may-be-f.md) clause 10
- Related to [ADR-0010](0010-the-read-only-allowlist-accepts-a-capped-log-of-th.md)
- Amended by [ADR-0011](0011-rungit-blocks-every-transport-so-a-promisor-remote-c.md) clause 10
- Amended by [ADR-0012](0012-rungit-sets-git-no-lazy-fetch-so-a-remote-helper-c.md) clause 9
- Amended by [ADR-0013](0013-a-fetch-sets-git-allow-protocol-and-git-proxy-comma.md) clause 10
- Amended by [ADR-0014](0014-a-fetch-is-refused-when-the-repo-s-config-sets-an-http.md) clause 7
- Amended by [ADR-0014](0014-a-fetch-is-refused-when-the-repo-s-config-sets-an-http.md) clause 10
- Amended by [ADR-0015](0015-the-fast-forward-drops-no-recurse-submodules-and-swi.md) clause 10
- Amended by [ADR-0016](0016-the-fast-forward-is-refused-when-the-repo-s-config-could-steer-a-global-filter-or-move-the-work-tree.md) clause 7
- Amended by [ADR-0016](0016-the-fast-forward-is-refused-when-the-repo-s-config-could-steer-a-global-filter-or-move-the-work-tree.md) clause 10
- Related to [ADR-0020](0020-worktree-rows-reuse-the-repo-card-s-detail-pipelin.md) clauses 1, 2
- Related to [ADR-0036](0036-a-fetch-passes-on-the-credential-helpers-username-.md)
- Related to [ADR-0041](0041-project-types-are-detected-from-a-fixed-marker-fil.md)
- Related to [ADR-0042](0042-a-card-s-web-page-link-is-built-only-by-remoteurl-.md)
- Related to [ADR-0044](0044-counts-requests-get-credentials-from-git-credentia.md)
- Related to [ADR-0047](0047-plugins-are-added-only-by-hand-start-disabled-run-.md)
- Related to [ADR-0053](0053-per-repo-git-work-is-cut-only-by-merging-or-droppi.md)

## Context
The scanner runs git in every repo under the user's roots (ADR-0003), including repos cloned from strangers or unpacked from an archive. Git reads each repo's own config, attributes and submodules, and some settings there name a program that even a read-only command such as `git status` or `git log` then runs. A planted repo could use that to run code as the user the moment the dashboard scans it.

T-002 took five review rounds partly because no decision said whether a scanned repo can be hostile, so the security reviewer found one of these paths per round. This ADR states the trust model and keeps the list of known paths in one place, so a review checks a new git command against the list rather than rediscovering it.

## Decision
1. The app treats every scanned repo as hostile: its `.git/config` and the files it includes, its `.gitattributes` and its submodules may all be written by an attacker. The user's global and system git config are trusted.
2. No git command the app runs may start a program that a scanned repo's config, attributes or submodules name.
3. Only `runGit` adds the options that close these paths. Callers still can't pass `-c` or any other global option (ADR-0001 clause 3).
4. `core.fsmonitor`: every call passes `-c core.fsmonitor=`, which turns the hook off.
5. `log.showSignature` with `gpg.program`: every call passes `-c log.showSignature=false`, and the allowlist refuses log formats that use a `%G` placeholder.
6. Filter drivers: before `git status`, `runGit` collects every `[filter "<name>"]` section the repo defines and passes `-c filter.<name>.clean=`, `smudge=`, `process=` and `required=false` for each. A name that `-c` can't express makes the call fail instead of running.
7. To find those names, `src/main/git/repoFilters.ts` may read the repo's `config` and `config.worktree` files, and every file they include, with `fs.readFile`. It reads them for that purpose alone and never writes them.
8. Submodules: `git status` runs with `--ignore-submodules=dirty`, so git never checks a submodule's work tree and never runs that submodule's filters.
9. Environment: `runGit` drops every inherited `GIT_*` variable and sets `GIT_TERMINAL_PROMPT=0`.
10. Clauses 4 to 9 are the complete list of known paths. A path missing from the list breaks clause 2. Closing it means a change to `runGit` and an ADR that amends this clause to add the path.

## Consequences
Scanning a repo can't run code from it through any listed path. Every git call carries a few extra `-c` options, and `git status` costs one extra `rev-parse` plus a read of the repo's config files. A submodule with uncommitted changes inside its own work tree shows as clean. A moved submodule commit still shows. Each git command or flag added to the ADR-0001 allowlist needs a check against this list. Findings that assume a stronger attacker, such as one who controls the user's global config or the `git` binary, are beyond the app's trust model.
