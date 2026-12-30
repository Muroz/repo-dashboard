---
status: proposed
date: 2026-12-30
applies-to: [src/renderer/plugins/**, src/renderer/views/RepoPage.tsx, src/main/plugins/pageInputCache.ts, test/unit/pluginPage.test.tsx, test/unit/pageTitle.test.ts, test/unit/pageInputCache.test.ts]
relations:
  - kind: related-to
    adr: ADR-0064
    clauses: [6, 7]
  - kind: related-to
    adr: ADR-0047
    clauses: [13, 15]
  - kind: related-to
    adr: ADR-0066
  - kind: related-to
    adr: ADR-0068
---

# A page opened with input is its own history entry under the breadcrumb, reached back only by system back navigation, and its last 20 results per plugin, view and repo are kept in memory only

## Context
R-172 shows a page opened with input as its own page, with a breadcrumb of Repos, the repo, the source page and a derived plain-text title (owner answer 4). R-173 returns to the source page on the system back gesture, Cmd+[ and the mouse back button, with no visible Back control (owner answer 1, R-159, ADR-0064 clause 6). R-174 shows the last result for the same input at once with its age, then calls `status` again (R-99, owner answer 2). It keeps results only in memory, keyed by plugin, view, repo and input, for the last 20 inputs per plugin, view and repo (owner answer 3). Without a decision, a contributor could add a Back button, persist results to disk, key the cache by list position, or let it grow without bound.

## Decision
1. Opening a page with input pushes one in-app history entry. The system back gesture, Cmd+[ and the mouse back button return to the view it was opened from. No component renders a visible Back control (enforced by `test/unit/pluginPage.test.tsx`).
2. The breadcrumb of a page opened with input reads Repos, the repo, the plugin page it was opened from, then the page's title. Clicking an earlier crumb returns to that view (enforced by `test/unit/pluginPage.test.tsx`).
3. The title is computed only by `src/renderer/plugins/pageTitle.ts`, which a task will create. It takes the heading of the first primitive when that is a document with a heading, the label when it is a badge, and otherwise the input values joined with ' · ' (enforced by `test/unit/pageTitle.test.ts`, which the same task creates).
4. The title renders as a React text child on one line, truncated with an ellipsis through token-based styles (enforced by `pnpm run lint:renderer` and `pnpm run lint:styles`).
5. Results for pages opened with input are held only in main-process memory in `src/main/plugins/pageInputCache.ts`, which a task will create. They are keyed by plugin path, view id, repo realpath and the input serialized with keys sorted (enforced by `test/unit/pageInputCache.test.ts`, which the same task creates).
6. The cache keeps at most `PAGE_INPUT_CACHE_LIMIT = 20` inputs per plugin, view and repo, a constant exported from `src/main/plugins/pageInputCache.ts`, and drops the oldest first (enforced by `test/unit/pageInputCache.test.ts`).
7. The cache is never written to `jobs.json`, the settings or notes files, or any other file, so nothing survives a relaunch (enforced by `test/unit/pageInputCache.test.ts`).
8. Opening a page with an input that has a cached result shows that result with its age at once, then calls `status` again because the user opened the page. A newer result replaces the shown one without moving the breadcrumb (enforced by `test/unit/pluginPage.test.tsx`).
9. Identifiers: a cached result is shown only while its plugin is still stored and enabled at the hashes it had when the result was cached, and its page still declares every key in the cached input. Otherwise main drops the entry and shows nothing cached. Disabling or removing a plugin clears its entries (enforced by `test/unit/pageInputCache.test.ts`).
10. Trust: cached results are hostile plugin output, held only as validated data, and drawn through the ADR-0049 components like any fresh result.

## Consequences
Users can move between a list and item pages and back with familiar gestures, and revisits feel instant. The cache costs bounded memory and no disk. Keyboard users rely on Cmd+[ and the breadcrumb, since no Back button exists. A request for persisted page results or a visible Back control needs a new ADR that amends this one or ADR-0064.
