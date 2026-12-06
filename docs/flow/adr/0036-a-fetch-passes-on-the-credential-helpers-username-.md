# ADR-0036: A fetch passes on the credential helpers, username and useHttpPath that the user's own config resolves for the remote's URL, and never a repo's

Date: 2026-12-01
Applies to: src/main/git/fetch.ts, src/main/git/repoFilters.ts

## Status
Accepted

## Relations
- Amends [ADR-0008](0008-git-fetch-runs-only-when-the-user-turns-on-fetch-o.md) clause 6
- Amends [ADR-0014](0014-a-fetch-is-refused-when-the-repo-s-config-sets-an-http.md) clause 1
- Related to [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md)
- Related to [ADR-0013](0013-a-fetch-sets-git-allow-protocol-and-git-proxy-comma.md)
- Related to [ADR-0044](0044-counts-requests-get-credentials-from-git-credentia.md)

## Context
R-71 (feedback item 4) reports a bug: ADR-0008 clause 6 passes on only the unscoped `credential.helper`. As a result, a site-specific helper such as `credential.https://github.com.helper osxkeychain` is dropped, and private HTTPS fetches fail once a cached credential expires. ADR-0006 and ADR-0008 treat the scanned repo's config as hostile, and a URL-matched credential key can also come from that repo's local config. The owner chose `git config --get-urlmatch` against the system, global and XDG config only (Q4 A), passing on the helper list plus `username` and `useHttpPath` (Q5 A). Without a decision, a contributor could use git's full effective config and let a repo choose the program or account that serves the user's credentials.

## Decision
1. Before each fetch, `src/main/git/fetch.ts` resolves the user's credential keys for the remote's URL. It runs `git config --system --get-urlmatch credential <url>` and `git config --global --get-urlmatch credential <url>` through `runGit`, with its working directory outside any repo. `--global` reads both `~/.gitconfig` and the XDG config.
2. Of the resolved keys, only `credential.helper` values, `credential.username` and `credential.useHttpPath` are passed on. Other `credential.*` keys are dropped.
3. Every fetch passes `-c credential.helper=` first, then one `-c credential.helper=<value>` per resolved helper in system-then-global order. It always passes `-c credential.useHttpPath=<value>`, using the user's value or `false` when the user sets none, and `-c credential.username=<value>` when the user sets one. This replaces the helper list in ADR-0008 clause 6 (enforced by `src/main/git/fetch.test.ts`).
4. `collectConnectionKeys` in `src/main/git/repoFilters.ts` also counts a `username` or `useHttpPath` key in any `credential` section of the repo's config. When it finds one, the fetch is refused with `git fetch skipped:` as ADR-0014 clause 2 says, because `-c` cannot clear a repo's username (enforced by `test/repo-filters.test.ts`).
5. The `git config` calls never pass `--local`, `--worktree`, `--file` or `--includes` against the repo, and never run with the repo as their working directory (enforced by `test/integration/fetch.integration.test.ts`).
6. Trust: the user's system, global and XDG git config are trusted, including helper values that start with `!`. The remote URL comes from the hostile repo, so it is passed as one argv element. A URL that starts with `-` or does not match `https://` makes the app skip the lookup and pass only `-c credential.helper=`.
7. Identifiers: the resolved keys are looked up again on every fetch and never cached across fetches or scans. A remote URL that changes between scans gets the helpers for its new URL.
8. `test/integration/fetch.integration.test.ts` has three rows. A site-specific helper in the user's global config is run. A site-specific helper in the repo's config is not run, after the row first shows that plain git runs it. A repo-set `credential.username` refuses the fetch (enforced by `pnpm test`).

## Consequences
Private HTTPS repos keep fetching with keychain and site-scoped helpers once a cached credential expires. Each fetch costs two extra short git processes. A repo whose own config sets a credential username or useHttpPath can no longer be fetched until the user removes the key.
