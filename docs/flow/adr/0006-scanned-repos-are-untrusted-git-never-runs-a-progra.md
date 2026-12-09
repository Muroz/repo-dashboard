---
status: accepted
date: 2026-11-15
applies-to: [src/main/git/**, src/main/ipc/fastForward.ts]
relations:
  - kind: amends
    adr: ADR-0001
    clauses: [6]
    note: allows reading a repo's config files, only to find filter drivers to switch off.
  - kind: related-to
    adr: ADR-0003
  - kind: amended-by
    adr: ADR-0008
    clauses: [10]
  - kind: amended-by
    adr: ADR-0009
    clauses: [10]
  - kind: related-to
    adr: ADR-0010
  - kind: amended-by
    adr: ADR-0011
    clauses: [10]
  - kind: amended-by
    adr: ADR-0012
    clauses: [9]
  - kind: amended-by
    adr: ADR-0013
    clauses: [10]
  - kind: amended-by
    adr: ADR-0014
    clauses: [7]
  - kind: amended-by
    adr: ADR-0014
    clauses: [10]
  - kind: amended-by
    adr: ADR-0015
    clauses: [10]
  - kind: amended-by
    adr: ADR-0016
    clauses: [7]
  - kind: amended-by
    adr: ADR-0016
    clauses: [10]
  - kind: related-to
    adr: ADR-0020
    clauses: [1, 2]
  - kind: related-to
    adr: ADR-0036
  - kind: related-to
    adr: ADR-0041
  - kind: related-to
    adr: ADR-0042
  - kind: related-to
    adr: ADR-0044
  - kind: related-to
    adr: ADR-0047
  - kind: related-to
    adr: ADR-0053
---

# Scanned repos are untrusted, so git never runs a program that a repo's own config names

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
