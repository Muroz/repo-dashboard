# ADR-0026: The git boundary check finds remote URL parsing outside remoteUrl.ts, and allows exemptions only for URL constructor calls

Date: 2026-12-01
Applies to: src/main/**, scripts/check-git-boundaries.mts

## Status
Accepted

## Relations
- Amends [ADR-0004](0004-settings-and-notes-live-in-two-atomically-written-.md) clause 7
- Related to [ADR-0040](0040-repo-groups-live-in-the-settings-file-keyed-by-rea.md)
- Related to [ADR-0042](0042-a-card-s-web-page-link-is-built-only-by-remoteurl-.md)

## Context
R-61, feedback item 4, and the owner's note on T-043. ADR-0004 clause 7 makes `src/main/git/remoteUrl.ts` the only module that parses remote URLs, so credential stripping and normalization happen in one place. Nothing checks this. The owner chose option A for question 3. `new URL(` and `url.parse(` are flagged, but some files use them legitimately on non-remote values, such as `src/shared/externalUrl.ts`, so those two forms may be allowlisted. An scp-style `user@host:path` regex has no use except parsing a remote, so it is never exempt.

## Decision
1. Under `src/`, no file other than `src/main/git/remoteUrl.ts` contains `new URL(` or `url.parse(` unless the file is on the allowlist in `scripts/check-git-boundaries.mts` (enforced by `scripts/check-git-boundaries.mts`, run as `pnpm run lint:git`).
2. Each allowlist entry names one file and gives a one-line reason why that file never receives a git remote value. Whether the reason is true is judged in review.
3. The allowlist exempts only `new URL(` and `url.parse(` matches. A regex that matches scp-style `user@host:path` remotes is reported in every file under `src/` except `src/main/git/remoteUrl.ts`, including allowlisted files (enforced by `scripts/check-git-boundaries.mts`).
4. Code that needs a host, path or normalized form of a remote calls a function exported from `src/main/git/remoteUrl.ts` and never re-derives it.

## Consequences
Easier: a second, inconsistent remote parser, which could leak credentials into notes or the UI, fails lint. Harder: any new use of `new URL(` under `src/` needs an allowlist entry with a reason, and an scp-style regex has to move into `remoteUrl.ts`.
