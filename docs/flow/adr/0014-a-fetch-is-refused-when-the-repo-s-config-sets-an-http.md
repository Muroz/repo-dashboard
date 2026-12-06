# ADR-0014: A fetch is refused when the repo's config sets an http or proxy key, so the repo can't reshape the connection that carries the user's credentials

Date: 2026-11-30
Applies to: src/main/git/fetch.ts, src/main/git/repoFilters.ts

## Status
Accepted

## Relations
- Amends [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) clause 7: `repoFilters.ts` may also read the repo's config files to find the keys in clause 1 below.
- Amends [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) clause 10: adds the https connection settings a repo's config names to the list.
- Amends [ADR-0008](0008-git-fetch-runs-only-when-the-user-turns-on-fetch-o.md) clause 2: a repo whose config sets one of these keys gets no fetch.
- Related to [ADR-0013](0013-a-fetch-sets-git-allow-protocol-and-git-proxy-comma.md), whose Consequences leave the cookie file path open. This ADR closes it.
- Amended by [ADR-0033](0033-a-refused-fetch-still-runs-rev-parse-and-the-fast-forward-tests-name-their-rows.md) clause 2: `rev-parse` still runs before a refused fetch, as ADR-0033 clause 1 records.
- Amended by [ADR-0036](0036-a-fetch-passes-on-the-credential-helpers-username-.md) clause 1

## Context
A fetch over https passes the user's own credential helpers (ADR-0008 clause 6). A scanned repo's config can still change the connection those credentials travel over:

- `http.sslVerify=false`, `http.sslCAInfo` or `http.curloptResolve` let a machine in the middle, or a host the repo picks, pose as the real remote and receive the user's password or token.
- `http.proxy` or `remote.<name>.proxy` sends the fetch through a proxy the repo picks.
- `http.cookieFile` with `http.saveCookies=true` makes curl write a file at a path the repo picks, which breaks ADR-0008 clause 4.

A URL-scoped key such as `http.<url>.sslVerify` beats a plain `-c http.sslVerify` option, so `runGit` can't override these keys without knowing the final URL after every `insteadOf` rewrite. The `http` section also holds many keys, and git adds more over time, so a list of `-c` overrides would always lag behind.

## Decision
1. Before a fetch, `runGit` reads the repo's `config` and `config.worktree`, and every file they include, with `collectConnectionKeys` in `src/main/git/repoFilters.ts`. It looks for any key in an `http` section, with or without a URL, and any `proxy` or `proxyAuthMethod` key in any section.
2. If it finds one, `runGit` refuses the fetch before it reads the credential helpers or starts git. The card shows `git fetch skipped:` and the first key found. The scan then reads the repo's details as usual.
3. The reader errs toward refusing: it counts a key even where git would read the line as the rest of a value, and it counts a second section header on the same line.
4. The user's own global and system config may set these keys. They stay trusted (ADR-0006 clause 1).
5. `test/integration/fetch.integration.test.ts` has one row each for `cookieFile` with `saveCookies`, `sslVerify`, `sslCAInfo`, `proxy` and `curloptResolve`. Each row first shows that plain git uses the repo's setting.

## Consequences
A repo that sets its own `http.*` key, for example a company CA file or a proxy, never fetches. Its card says which key stopped the fetch, and you can move the key to your global config. ADR-0008 clause 4 holds again: a fetch writes nothing outside `.git`. `repoFilters.ts` now reads repo config for two purposes, so a change to its parser affects both the filter list and the fetch check.
