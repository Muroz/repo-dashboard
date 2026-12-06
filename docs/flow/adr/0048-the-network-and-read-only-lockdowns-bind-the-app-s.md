# ADR-0048: The network and read-only lockdowns bind the app's own processes, and an enabled plugin is a separate program outside them

Date: 2026-12-05
Applies to: src/main/plugins/**, src/main/network.ts, src/main/sessionLockdown.ts, scripts/check-network-boundaries.mts, protocol/examples/**

## Status
Accepted

## Relations
- Amends [ADR-0002](0002-the-app-makes-no-network-requests-any-future-fetch.md) clauses 1, 2
- Amends [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md) clause 4
- Related to [ADR-0043](0043-issue-and-pull-request-counts-contact-only-github-.md)
- Related to [ADR-0047](0047-plugins-are-added-only-by-hand-start-disabled-run-.md)

## Context
R-113 (feedback item 5), reworded R-30 and reworded R-19 keep the existing guarantees but state their scope. A plugin the user enabled may use the network or run its own commands in repos, as its review screen declares (R-92). Without this decision, ADR-0002 and ADR-0001 clause 4 read as if plugins break them. Contributors could then weaken the app's own lockdown to make room for plugins, or promise users an enforcement the app can't deliver.

## Decision
1. ADR-0002 clauses 1 and 2, as ADR-0043 amends them, apply to the main process, the renderer, and every git and shell-environment process the app starts. They don't apply to an enabled plugin's own process or to its children.
2. ADR-0001 clause 4 applies to every git command the app runs. A plugin's own commands are outside it, and the review screen states that the plugin may run commands in the user's repos.
3. The app's lockdown stays as it is. `scripts/check-network-boundaries.mts` still covers all of `src/`, the renderer's Content-Security-Policy still blocks remote connections, and plugin support adds no network call to the app's code (enforced by `pnpm run lint:net`).
4. `e2e/readonly-offline.spec.ts` keeps its existing cases unchanged with default settings. A new case enables the example plugin under `protocol/examples/` with networking blocked and checks that the app makes no request (enforced by `pnpm run test:e2e`).
5. The app never wraps, proxies or sandboxes a plugin's network or file access, and no UI text claims that it does. The review screen's warning is the only statement about what a plugin may do.

## Consequences
The offline guarantee stays testable and unchanged for the app itself, and users see plainly what a plugin may do. In exchange, the app can no longer promise that nothing it shows came from a networked process; that promise now holds only while no plugin is enabled.
