---
status: accepted
date: 2026-11-30
applies-to: [src/main/git/fetch.ts, test/integration/fetch.integration.test.ts]
relations:
  - kind: amends
    adr: ADR-0008
    clauses: [6]
    note: adds `-c core.alternateRefsCommand=` to the options every fetch passes.
  - kind: amends
    adr: ADR-0008
    clauses: [7]
    note: adds `GIT_ALLOW_PROTOCOL=https:ssh:git` and an empty `GIT_PROXY_COMMAND` to a fetch's environment.
  - kind: amends
    adr: ADR-0006
    clauses: [10]
    note: "adds three paths to the list: a repo's own `protocol.<name>.allow`, which turns `ext::`, `file://` and remote helpers back on; the `core.gitProxy` a repo sets ahead of `-c`; and `core.alternateRefsCommand`."
  - kind: related-to
    adr: ADR-0011
  - kind: related-to
    adr: ADR-0014
  - kind: related-to
    adr: ADR-0036
---

# A fetch sets GIT_ALLOW_PROTOCOL and GIT_PROXY_COMMAND and switches off core.alternateRefsCommand, because ADR-0008's options alone let a repo run a program

## Context
T-025 built the fetch ADR-0008 allows and tested it against real git 2.39 with repos whose config names a marker script. Plain git ran every marker, which proves each path is real. With only ADR-0008 clause 6's options, a fetch through `runGit` still ran four of them:

- `protocol.allow=never` is only a default. A repo's own `protocol.ext.allow=always`, `protocol.file.allow=always` or `protocol.<helper>.allow=always` beats it. So an `ext::` remote, a local-path remote with its own `remote.<name>.uploadpack`, and a remote helper named by `remote.<name>.vcs` all ran. On git 2.39 the `-c remote.<remote>.uploadpack=git-upload-pack` option does not beat the repo's value either.
- git keeps the first `core.gitProxy` it reads. Repo config comes before `-c`, so `-c core.gitProxy=` does not override it.

A fifth path is new: a fetch runs `core.alternateRefsCommand` for each repo listed in `objects/info/alternates`. A hostile repo can write both, and ADR-0008 does not list this path.

## Decision
1. Every fetch's environment sets `GIT_ALLOW_PROTOCOL=https:ssh:git`. git then refuses every other transport and remote helper, whatever any `protocol.*` setting says.
2. Every fetch's environment sets `GIT_PROXY_COMMAND` to the empty string. git then reads no `core.gitProxy` and connects to `git://` hosts directly.
3. Every fetch also passes `-c core.alternateRefsCommand=`. git fails to start the empty command and lists no alternate refs.
4. The `-c` options in ADR-0008 clause 6 stay, so a fix in one place does not depend on the other.
5. `test/integration/fetch.integration.test.ts` keeps one row per path in ADR-0008 clause 6 and this ADR. Each row first shows that plain git runs the planted program.

## Consequences
A remote reached through a third-party remote helper, such as `codecommit::`, no longer fetches. A `core.gitProxy` in the user's own global config is ignored for a fetch as well, so a `git://` remote that needs that proxy fails with an error on the card. A repo with alternates fetches the objects it would otherwise borrow.

Not covered: a repo can set `http.<url>.cookieFile` with `http.<url>.saveCookies=true`, and curl then writes a cookie file at a path the repo picks. That breaks ADR-0008 clause 4, which says a fetch writes only under `.git`. A URL-scoped `http.<url>.*` setting beats a plain `-c http.*` option, so `runGit` can't override it without knowing the final URL. Closing it needs its own decision.
