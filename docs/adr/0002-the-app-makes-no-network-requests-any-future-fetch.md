# ADR-0002: The app makes no network requests; any future fetch is opt-in and off by default

## Status
Proposed

## Relations
- Related to [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md)
- Related to [ADR-0005](0005-scaling-upgrades-are-built-only-when-their-documen.md)

## Context
Every MVP feature must work with networking disabled, and the app must make no requests at all, including analytics, crash reporting and update checks (R-30). Electron and common libraries enable some of these by default. A future GitSource could add git fetch, which is both a network call and a state change (R-19).

## Decision
The shipped app has auto-update, crash reporting, telemetry and any remote content loading disabled. No code path issues a network request unless the user has explicitly enabled a setting for that feature, and that setting defaults to off. This applies in particular to git fetch, which is also barred by ADR-0001 unless the same opt-in exists.

## Consequences
The app is fully usable offline and is private by default. Bugs cannot be reported automatically and updates are manual. New dependencies must be checked for phone-home behaviour. A future fetch feature needs a settings toggle, a default of off, and an exception recorded against ADR-0001.
