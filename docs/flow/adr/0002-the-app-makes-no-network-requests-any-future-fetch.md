# ADR-0002: The app makes no network requests; any future fetch is opt-in and off by default

Date: 2026-11-08
Applies to: src/**, scripts/check-network-boundaries.mts, e2e/readonly-offline.spec.ts

## Status
Accepted

## Relations
- Related to [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md)
- Related to [ADR-0005](0005-scaling-upgrades-are-built-only-when-their-documen.md)
- Related to [ADR-0008](0008-git-fetch-runs-only-when-the-user-turns-on-fetch-o.md)
- Related to [ADR-0018](0018-inter-ships-as-local-font-files-inside-the-app-bun.md) clauses 1, 2
- Related to [ADR-0034](0034-icon-buttons-use-vendored-inline-svg-icons-drawn-i.md)
- Related to [ADR-0038](0038-fetch-on-refresh-help-opens-the-bundled-readme-sec.md)
- Related to [ADR-0042](0042-a-card-s-web-page-link-is-built-only-by-remoteurl-.md)
- Amended by [ADR-0043](0043-issue-and-pull-request-counts-contact-only-github-.md) clauses 1, 2
- Amended by [ADR-0048](0048-the-network-and-read-only-lockdowns-bind-the-app-s.md) clauses 1, 2

## Context
Every MVP feature must work with networking disabled, and the app must make no requests at all, including analytics, crash reporting and update checks (R-30). Electron and common libraries enable some of these by default. A future GitSource could add git fetch, which is both a network call and a state change (R-19).

## Decision
1. The shipped app has auto-update, crash reporting, telemetry and any remote content loading disabled.
2. No code path issues a network request unless the user has turned on a setting for that feature.
3. Every such setting defaults to off.
4. git fetch counts as a network request. It runs only under the same opt-in, and only after an ADR amends ADR-0001 clause 4 to allow it.

## Consequences
The app is fully usable offline and is private by default. Bugs cannot be reported automatically and updates are manual. New dependencies must be checked for phone-home behaviour. A future fetch feature needs a settings toggle, a default of off, and an ADR that amends ADR-0001 clause 4.
