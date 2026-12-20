---
status: proposed
date: 2026-12-20
applies-to: [src/main/plugins/pluginIpc.ts, src/main/scan/**, src/main/scanAndNotesIpc.ts, src/main/appIpc.ts, src/renderer/store/pluginStore.ts, src/renderer/views/**, src/renderer/App.tsx]
relations:
  - kind: amends
    adr: ADR-0047
    clauses: [13, 14]
    note: A successful approval on the review screen is a new trigger that runs the plugin's repo.card views once, in the git pool, for the last finished scan's repos.
  - kind: related-to
    adr: ADR-0003
  - kind: related-to
    adr: ADR-0049
  - kind: related-to
    adr: ADR-0053
  - kind: related-to
    adr: ADR-0054
  - kind: related-to
    adr: ADR-0057
  - kind: amended-by
    adr: ADR-0060
    clauses: [1, 3, 10]
---

# Approval runs the plugin's card views once

## Context
ADR-0047 clause 13 lets the app call a plugin only at launch, on Refresh and when the user opens one of its pages. Clause 14 puts launch and Refresh calls in the git pool. So a user who enables a plugin in Settings sees its `repo.card` slot appear empty, and it stays empty until they press Refresh. The cards look broken, and the fix is a step the user has no reason to know about.

The app already holds what those calls need. The last finished scan found each repo's realpath and read its top-folder names, which a `when` rule matches against (ADR-0049 clause 13). The approval reads a validated describe. Running the plugin's card views once, at the moment the user approves it, fills the slots with no walk, no git and no timer.

The other half is the reverse. Disabling or removing a plugin should empty its slots at once. Today the slots wait for the renderer's contributions reload, and keep stale results if that reload fails.

## Decision
1. A successful approval on the review screen is a plugin call trigger, besides launch, Refresh and opening a page. "Successful" means `registry.approve` returned `ok: true`. No timer, interval or file watcher triggers these calls.
2. On approval, main calls each `repo.card` view of the plugin once per repo of the last finished scan that one of the view's contributions applies to. A view declared with `statusOnRefresh: false` is not called; it still waits for its page to open.
3. The repos are those of `ScanResult.repos`, so no grouped linked worktree. Main keeps each one's realpath and top-folder names, and the scan id, in memory from the end of the scan. The approval runs no walk, no `readdir` and no git command.
4. If a scan is running when the approval succeeds, main waits for it to end and uses its repos and id. With no finished scan, the approval calls nothing. An approval never starts a scan.
5. Approval calls run in the git pool of `src/main/scan/pool.ts`, under the ADR-0054 constant. Main creates one pool and passes it to every scan and to approval calls, so git jobs and approval calls together never exceed the constant.
6. The describe is the one `registry.resolveDescribe` gives once the approval succeeds. The approval adds no `describe` call of its own and runs no setup or health check (ADR-0057 clause 13). The runner may still run `describe` before a `status` call when it holds none at the approved hashes, as it does for every `status` call (ADR-0047 clause 8).
7. Each result goes on the `pluginCardResult` channel, tagged with the scan id, plugin path, view id and repo realpath, only to the window that started that scan. Before sending, main checks that the plugin is still stored, enabled and at the hashes approved when the calls started, and drops the result otherwise.
8. The renderer holds a result that arrives for a plugin pending approval until its contributions list that plugin, then applies it. It discards held results when the contributions leave the plugin out, and when the user disables or removes it. A result from a scan older than the newest is still dropped (ADR-0053 clause 9).
9. A successful disable or remove in Settings clears the plugin's slot results in the renderer before any contributions reload, so the slots empty even when that reload fails.
10. Changing a plugin's settings fields, the roots or the skip list runs no card view. Only approval does, once.

## Consequences
The slots fill right after the user presses Enable, and clear right after Disable, with no Refresh. Approval costs one `status` call per applicable view and repo, the same as that plugin's share of a Refresh, and holds no more pool slots than a scan would. A plugin approved before any scan has finished shows its results only after the next scan. Main now keeps the last finished scan's realpaths, top-folder names and id in memory; it already kept the realpaths in `scannedRepos.ts`. Any further trigger, such as a settings change, needs its own ADR that amends ADR-0047 clause 13 again.
