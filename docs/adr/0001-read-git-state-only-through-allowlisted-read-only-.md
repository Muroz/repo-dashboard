# ADR-0001: Read git state only through allowlisted read-only system git commands with GIT_OPTIONAL_LOCKS=0

## Status
Proposed

## Relations
- Related to [ADR-0002](0002-the-app-makes-no-network-requests-any-future-fetch.md)
- Related to [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md)
- Related to [ADR-0005](0005-scaling-upgrades-are-built-only-when-their-documen.md)

## Context
Branch, dirty counts, ahead/behind, last commit, remotes and worktrees must match what `git status` and `git worktree list` report (R-13 to R-18). Scanning must never change repo state or file modification times (R-19). Parsing git's own porcelain output gives exact parity with no native modules. Git's index refresh during status would otherwise write to .git and change mtimes.

## Decision
Every git invocation goes through one main-process helper that spawns the system `git` binary with GIT_OPTIONAL_LOCKS=0 in its environment. The helper rejects any subcommand outside a read-only allowlist: status --porcelain=v2 --branch, log -1, remote -v, worktree list --porcelain, and rev-parse. fetch, pull, checkout, commit and any other state-changing command are never run, and no git library such as libgit2, isomorphic-git or simple-git is used.

### Exception: reading config files to find filter drivers
A filter driver is a `[filter "<name>"]` config section that names a command. `git status` runs that command on changed files, and a scanned repo can define both the driver and the `.gitattributes` line that selects it. To switch these drivers off, the helper must know their names before it runs `git status`.

`src/main/git/repoFilters.ts` reads the repo's `config` and `config.worktree` files, and every file they include, with `fs.readFile`. It reads them only to collect filter driver names, and never writes them. The helper then passes `-c filter.<name>.clean=` and the matching `smudge`, `process` and `required` overrides to `git status`. `git config --get-regexp` would give the same names through git, but it is not on the allowlist, and the allowlist stays as listed above.

## Consequences
Displayed state matches the git CLI exactly, and repos are left untouched. Each detail costs a process spawn, which is acceptable at about 100 repos but becomes the bottleneck at larger scale (see ADR-0005). Adding a command means extending the allowlist and confirming it is read-only. Ahead and behind counts reflect only the last fetch the user ran themselves, so the UI must show that hint (R-15).
