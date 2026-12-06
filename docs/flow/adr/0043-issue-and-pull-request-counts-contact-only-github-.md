# ADR-0043: Issue and pull request counts contact only github.com and gitlab.com, from one main-process module, and only while the off-by-default counts setting is on

Date: 2026-12-02
Applies to: src/main/hosts/**, src/main/network.ts, scripts/check-network-boundaries.mts

## Status
Accepted

## Relations
- Amends [ADR-0002](0002-the-app-makes-no-network-requests-any-future-fetch.md) clauses 1, 2
- Related to [ADR-0042](0042-a-card-s-web-page-link-is-built-only-by-remoteurl-.md)
- Related to [ADR-0044](0044-counts-requests-get-credentials-from-git-credentia.md)
- Related to [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md)
- Related to [ADR-0048](0048-the-network-and-read-only-lockdowns-bind-the-app-s.md)

## Context
R-81 adds a Show issue and pull request counts setting, off by default and stored with the other settings. It is the only thing that lets the app contact a repo's host for counts, under a new ADR that amends ADR-0002 and names the supported hosts. R-82 shows open issue and open pull request counts on cards whose remote is on a supported host. Each count links to that list on the host. Failures and timeouts show an unavailable label without blocking the scan or other cards. Reworded R-30 makes this setting the second exception to the no-network rule, and says counts show as unavailable when networking is disabled. ADR-0002 clause 1 disables remote content loading, and clause 2 only allows requests behind a setting. Without a decision, a contributor could request counts from the renderer, ask any host the remote names, send credentials to an API host other than the remote's own, read more than a count from a hostile response, or let slow requests hold up the scan.

## Decision
1. Settings gain `showHostCounts`, a boolean that defaults to `false`, stored in the settings JSON file of ADR-0004 clause 1 through `src/main/persistence/settingsStore.ts` (enforced by `src/main/persistence/settingsStore.test.ts`). Settings shows it with a line saying it contacts each repo's host.
2. Every counts request is made by one module, `src/main/hosts/hostCounts.ts`, which a task will create. No other file under `src/` calls `net.request`, `net.fetch`, `fetch(`, `https.request` or `http.request` (enforced by `scripts/check-network-boundaries.mts`, which a task will add, run as `pnpm run lint:net` from the `test` script). This amends ADR-0002 clause 1 for counts alone. The renderer's Content-Security-Policy keeps blocking remote connections.
3. `src/main/hosts/hostCounts.ts` reads `showHostCounts` from the settings store before each request. With it off, it returns `OFF` and makes no request (enforced by `test/unit/hostCounts.test.ts`, which a task will create, and by `e2e/readonly-offline.spec.ts` checking that a default launch makes no request).
4. The supported hosts are exactly `github.com`, queried at `https://api.github.com`, and `gitlab.com`, queried at `https://gitlab.com/api/v4`. Host and API base are fixed constants in `src/main/hosts/hostCounts.ts`. Any other host, including a self-hosted server, gets `UNSUPPORTED` and no request (enforced by `test/unit/hostCounts.test.ts`). Adding a host takes a new ADR that amends this clause.
5. The host, owner and repo name come from a function exported from `src/main/git/remoteUrl.ts` (enforced by `pnpm run lint:git`). Owner and name must match `^[A-Za-z0-9._-]+$` (GitHub) or be a slash-separated path of such segments (GitLab), and are URL-encoded into a fixed endpoint template. Anything else returns `UNSUPPORTED` with no request (enforced by `test/unit/hostCounts.test.ts`).
6. Requests use `https:` only, follow no redirect to another host, run at most 4 at a time and stop after 10 seconds. A timeout, a non-2xx status, a body that isn't the expected JSON, or a blocked network returns `UNAVAILABLE` for that card only (enforced by `test/unit/hostCounts.test.ts`).
7. Counts are requested after a repo's git details arrive, outside the ADR-0003 clause 6 git pool. A scan ends and other cards render whether or not any count has returned (enforced by `src/main/scan/__tests__/orchestrator.test.ts`).
8. The count slot on the card reserves its loaded size from a token, and a count, an unavailable label or no count fills it without changing the card's height (enforced by `e2e/layoutShift.spec.ts`).
9. The issue and pull request list links are built by `src/main/git/remoteUrl.ts` and opened through `src/main/ipc/openExternal.ts` as ADR-0042 clauses 5 and 6 say (enforced by `src/main/ipc/openExternal.test.ts`).
10. Identifiers: a count result is tagged with the repo realpath and the normalized remote URL it was requested for, and is kept only for the current scan. The renderer drops a result whose realpath is not in the latest scan or whose remote URL no longer matches. A rescan or Refresh requests counts again and never shows the previous scan's numbers (enforced by `src/renderer/store/scanStore.test.ts`).
11. Trust: the two API hosts are trusted to receive the user's credentials for their own host, and nothing more. Responses are hostile: the app reads only a non-negative integer count from each and shows it as text, never rendering any other field. The remote URL is hostile and reaches a request only through clause 5.

## Consequences
Easier: one module, one setting and one lint check cover every host request, so the no-network promise stays checkable. Counts never slow the scan. Harder: users on GitHub Enterprise, self-hosted GitLab, Bitbucket or other hosts see no counts until an ADR adds their host. The API shapes of two hosts have to be kept up to date, and rate limits show as unavailable.
