# ADR-0042: A card's web page link is built only by remoteUrl.ts as a credential-free https URL and opened in the default browser by the main process

Date: 2026-12-02
Applies to: src/main/git/remoteUrl.ts, src/main/ipc/openExternal.ts, src/renderer/components/repoCard/**

## Status
Accepted

## Relations
- Related to [ADR-0004](0004-settings-and-notes-live-in-two-atomically-written-.md)
- Related to [ADR-0026](0026-the-git-boundary-check-finds-remote-url-parsing-ou.md)
- Related to [ADR-0002](0002-the-app-makes-no-network-requests-any-future-fetch.md)
- Related to [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md)
- Related to [ADR-0043](0043-issue-and-pull-request-counts-contact-only-github-.md)
- Related to [ADR-0049](0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md)

## Context
R-80 asks each card whose remote URL (R-17) maps to a web page to link to that page in the user's default browser. The link is built by `src/main/git/remoteUrl.ts` (R-61, ADR-0004 clause 7, ADR-0026). Embedded credentials are removed, and an SSH or scp-style remote opens its https page. Building the link must make no network request (R-30, ADR-0002). The remote URL comes from a hostile repo (ADR-0006 clause 1). Without a decision, a contributor could parse the remote in the renderer, keep the credentials in the link, or pass a `file:`, `ext::` or `javascript:` value to the browser. A link built for one scan could also open after the repo's remote changed.

## Decision
1. The web page URL is built only by a function exported from `src/main/git/remoteUrl.ts`. No other file parses a remote to build it (enforced by `pnpm run lint:git`).
2. The function returns an `https://` URL with no user name, password or token, or returns nothing. It maps `https://`, `http://`, `ssh://` and scp-style `user@host:path` remotes whose host is a DNS name, drops a trailing `.git`, and returns nothing for `file://`, `ext::`, local paths, `git://` with no host, or a path with `..` or empty segments (enforced by `test/remoteUrl.test.ts`, with one row per shape).
3. A repo with no remote, or whose remote maps to nothing, shows no web page link and no placeholder control (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx`).
4. Building the URL is pure string work. It never resolves DNS, never requests the page and never checks that the page exists (enforced by a case in `e2e/readonly-offline.spec.ts` that renders cards with links while networking is blocked, run by `pnpm run test:e2e`).
5. The page opens only through `src/main/ipc/openExternal.ts`, which calls `shell.openExternal` with an `https:` URL and refuses any other scheme (enforced by `src/main/ipc/openExternal.test.ts`). The renderer never calls `window.open` or `shell` for it (enforced by `scripts/check-renderer-boundaries.mts`, run as `pnpm run lint:renderer`).
6. Identifiers: the renderer asks to open a repo's page by the repo's realpath, never by passing a URL. `src/main/ipc/openExternal.ts` rebuilds the URL from the remote of the latest scan in `src/main/scannedRepos.ts`. A realpath missing from the latest scan, or whose remote now maps to nothing, returns `STALE` and opens nothing (enforced by `src/main/ipc/openExternal.test.ts`).
7. Trust: the remote URL is hostile input from the repo. Its host and path reach the browser only through the clause 2 function, as one https URL with no credentials. The user's default browser and `shell.openExternal` are trusted.

## Consequences
Easier: every card gets its web page link with no network access, and credentials can't leak into a link. Remote parsing stays in one module. Harder: a remote shape the function does not know shows no link until a row is added to it and to `test/remoteUrl.test.ts`. A self-hosted server whose web path differs from its git path may open the wrong page.
