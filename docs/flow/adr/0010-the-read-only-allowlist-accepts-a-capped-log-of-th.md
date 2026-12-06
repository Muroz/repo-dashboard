# ADR-0010: The read-only allowlist accepts a capped log of the commits between HEAD and its upstream

Date: 2026-11-30
Applies to: src/main/git/allowlist.ts, src/main/git/commitsBetween.ts, src/main/git/runGit.ts

## Status
Accepted

## Relations
- Amends [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md) clause 3: adds one `log` shape.
- Related to [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md)
- Related to [ADR-0011](0011-rungit-blocks-every-transport-so-a-promisor-remote-c.md)

## Context
A card shows "1 ahead, 2 behind" but not which commits those are. QA asked to see them. ADR-0001 clause 3 allows only `log -1`.

## Decision
1. The allowlist accepts `log --no-show-signature --format=<format> --max-count=<n> <range>`, where `<n>` is at most 100 and `<range>` is exactly `@{upstream}..HEAD` or `HEAD..@{upstream}`.
2. `<format>` is a fixed string defined next to the allowlist, with the hash, subject, author name and ISO date, separated by NUL. It has no `%G` placeholder (ADR-0006 clause 5).
3. The app runs it only when the user opens the commit list on a card, never during a scan.

## Consequences
Opening the list costs two git calls for that repo. With more than 100 commits on a side, the list shows the newest 100 and says how many more there are.
