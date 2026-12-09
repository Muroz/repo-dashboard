---
status: accepted
date: 2026-11-08
applies-to: [src/**, scripts/check-network-boundaries.mts, e2e/readonly-offline.spec.ts]
relations:
  - kind: related-to
    adr: ADR-0001
  - kind: related-to
    adr: ADR-0005
  - kind: related-to
    adr: ADR-0008
  - kind: related-to
    adr: ADR-0018
    clauses: [1, 2]
  - kind: related-to
    adr: ADR-0034
  - kind: related-to
    adr: ADR-0038
  - kind: related-to
    adr: ADR-0042
  - kind: amended-by
    adr: ADR-0043
    clauses: [1, 2]
  - kind: amended-by
    adr: ADR-0048
    clauses: [1, 2]
---

# The app makes no network requests; any future fetch is opt-in and off by default

## Context
Every MVP feature must work with networking disabled, and the app must make no requests at all, including analytics, crash reporting and update checks (R-30). Electron and common libraries enable some of these by default. A future GitSource could add git fetch, which is both a network call and a state change (R-19).

## Decision
1. The shipped app has auto-update, crash reporting, telemetry and any remote content loading disabled.
2. No code path issues a network request unless the user has turned on a setting for that feature.
3. Every such setting defaults to off.
4. git fetch counts as a network request. It runs only under the same opt-in, and only after an ADR amends ADR-0001 clause 4 to allow it.

## Consequences
The app is fully usable offline and is private by default. Bugs cannot be reported automatically and updates are manual. New dependencies must be checked for phone-home behaviour. A future fetch feature needs a settings toggle, a default of off, and an ADR that amends ADR-0001 clause 4.
