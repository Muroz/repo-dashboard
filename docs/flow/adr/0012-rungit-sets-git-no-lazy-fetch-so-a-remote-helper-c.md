# ADR-0012: runGit sets GIT_NO_LAZY_FETCH, so a remote helper can't serve a promisor lazy fetch

Date: 2026-11-30
Applies to: src/main/git/runGit.ts

## Status
Accepted

## Relations
- Amends [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) clause 9: adds `GIT_NO_LAZY_FETCH=1` to the environment `runGit` sets.
- Related to [ADR-0011](0011-rungit-blocks-every-transport-so-a-promisor-remote-c.md)

## Context
A promisor remote is a remote that git trusts to supply the objects a partial clone lacks. A lazy fetch is the fetch git starts on its own when a command needs one of those objects. ADR-0011 blocks lazy fetch by turning off each built-in transport with `-c protocol.<name>.allow=never`. A hostile repo config (ADR-0006 clause 1) can still point the promisor remote at a remote helper, a `<name>::<url>` URL that git serves through a `git-remote-<name>` program. ADR-0011 does not name those transports, and the repo can turn them on with its own `protocol.<name>.allow`.

From git 2.45, `GIT_NO_LAZY_FETCH=1` makes git refuse every lazy fetch, whatever the transport. Older git ignores it, so the ADR-0011 options stay.

## Decision
1. `runGit` sets `GIT_NO_LAZY_FETCH=1` in the environment of every call, beside `GIT_TERMINAL_PROMPT=0`.
2. The ADR-0011 protocol options stay on every call, for git older than 2.45.

## Consequences
With git 2.45 or later, a read-only command in a partial clone that lacks an object fails for any remote, including a remote helper. With older git, a remote helper the repo turns on by name stays open, as ADR-0011's Consequences describe. Explicit fetches are not lazy fetches, so ADR-0008's fetch is unaffected. An ADR-0009 fast-forward is not exempt: in a partial clone that lacks a blob the merge must check out, the merge fails instead of fetching the blob. ADR-0011's protocol options already cause this with any git version. `gitEnv` also sets the variable for the scripts and tests that call it to build scratch repos; none of them needs a lazy fetch.
