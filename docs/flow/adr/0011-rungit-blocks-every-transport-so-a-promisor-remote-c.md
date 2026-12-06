# ADR-0011: runGit blocks every transport, so a promisor remote can't make a read-only command fetch

Date: 2026-11-30
Applies to: src/main/git/runGit.ts

## Status
Accepted

## Relations
- Amends [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) clause 10: adds promisor lazy fetch to the list of known paths.
- Related to [ADR-0008](0008-git-fetch-runs-only-when-the-user-turns-on-fetch-o.md)
- Related to [ADR-0010](0010-the-read-only-allowlist-accepts-a-capped-log-of-th.md)
- Related to [ADR-0012](0012-rungit-sets-git-no-lazy-fetch-so-a-remote-helper-c.md)
- Related to [ADR-0013](0013-a-fetch-sets-git-allow-protocol-and-git-proxy-comma.md)

## Context
A repo's config can set `extensions.partialClone` and `remote.<name>.promisor=true`, which marks it as a partial clone. When any git command needs an object the repo lacks, git then fetches it from that remote on demand. This is a lazy fetch. A hostile repo can delete a commit object that `log -1` or the ranged log of ADR-0010 reads, and point the remote at a transport that runs a program it names: `core.sshCommand` for ssh, the command in an `ext::` URL, or `remote.<name>.uploadpack` for a local path. ADR-0006 clause 10 does not list this path.

`GIT_NO_LAZY_FETCH=1` turns lazy fetch off, but only from git 2.45. The `protocol.allow` options work in every version the app supports. A repo's `protocol.<name>.allow` takes precedence over `protocol.allow`, so the default alone is not enough.

## Decision
1. Promisor lazy fetch: every call passes `-c protocol.allow=never` and `-c protocol.<name>.allow=never` for `ext`, `file`, `ssh`, `git`, `http`, `https`, `ftp` and `ftps`, so a lazy fetch fails before git connects or starts a transport program.
2. A fetch that ADR-0008 allows replaces these options with the ones ADR-0008 clause 6 lists. No other call is exempt.

## Consequences
A read-only command in a partial clone that lacks an object now fails with git's error instead of fetching it, so a card for such a repo may show an error. Every git call carries nine more `-c` options. A custom remote helper (`<name>::<url>`) is still allowed by name only through the repo's own `protocol.<name>.allow`, but git finds that helper as `git-remote-<name>` on `PATH`, which the repo does not control.
