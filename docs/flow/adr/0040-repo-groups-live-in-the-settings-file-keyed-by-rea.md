# ADR-0040: Repo groups live in the settings file, keyed by realpath plus normalized origin URL, and follow a moved repo the way notes do

Date: 2026-12-02
Applies to: src/main/persistence/settingsStore.ts, src/main/notes/**, src/renderer/selectors/**, src/renderer/components/repoCard/**

## Status
Accepted

## Relations
- Amends [ADR-0004](0004-settings-and-notes-live-in-two-atomically-written-.md) clauses 4, 5, 6
- Related to [ADR-0030](0030-the-settings-list-cap-is-checked-inside-the-settin.md)
- Related to [ADR-0026](0026-the-git-boundary-check-finds-remote-url-parsing-ou.md)
- Related to [ADR-0045](0045-every-dropdown-in-the-renderer-uses-one-shared-sel.md) clauses 7, 10

## Context
R-75, R-76 and R-77 add named groups. A repo belongs to at most one group. Deleting a group moves its repos to Ungrouped. Groups must survive a rescan and a relaunch. The owner chose the notes key, realpath plus normalized origin URL, so a moved repo keeps its group as a note does under R-28 (Q4 option A). Groups live in the settings file, so the owner asked for an amendment to ADR-0004, whose clauses 4 to 6 cover only notes. Reworded R-34 makes groups the only way to group the list, while tags stay a filter (Q3 option A). Without a decision, a contributor could key membership on the list index or on realpath alone. They could add a third JSON file, write groups outside the write queue so that edits race, or store an origin URL with credentials.

## Decision
1. Groups and membership are stored in the settings JSON file of ADR-0004 clause 1, never in a third file, the notes file or localStorage. They are written only through `src/main/persistence/settingsStore.ts` inside the `src/main/persistence/writeQueue.ts` queue (enforced by `src/main/persistence/settingsStore.test.ts`).
2. Each group has a name and a stable id that the main process creates. A rename changes only the name. Membership refers to the group by id, never by name or list position (enforced by `src/main/persistence/settingsStore.test.ts`).
3. Each membership record stores the repo's realpath and its origin URL. `stripCredentials` from `src/main/git/remoteUrl.ts` strips the URL's credentials before it is stored. The group code never parses a URL itself (enforced by `pnpm run lint:git`).
4. A repo has at most one membership record. Moving a repo into a group replaces its earlier record in the same queued write (enforced by `src/main/persistence/settingsStore.test.ts`).
5. Deleting a group removes the group and all of its membership records in one queued write, so its repos show under Ungrouped (enforced by `src/main/persistence/settingsStore.test.ts`).
6. After a scan, membership is reconciled with the rule ADR-0004 clauses 5 and 6 give notes, using `src/main/notes/reconcile.ts`. A record whose realpath is gone moves only if exactly one current repo has the same normalized URL. Otherwise the record stays stored, and the repo shows under Ungrouped until a later scan finds it (enforced by `src/main/notes/reconcileAfterScan.test.ts`).
7. Identifiers: a request to rename, delete or move into a group id that no longer exists returns an error and changes nothing. A stored membership that names a missing group id is treated as Ungrouped and is never shown under another group (enforced by `src/main/persistence/settingsStore.test.ts`).
8. Sections are built in one place, `src/renderer/selectors/repoList.ts`. It first applies the chosen search, filters and sort. It then splits the result into one section per group and one Ungrouped section, keeping the sorted order within each section (enforced by `src/renderer/selectors/repoList.test.ts`).
9. Tags never create sections. Only groups do (enforced by `src/renderer/selectors/repoList.test.ts`).
10. Trust: group names are text the user wrote and are shown only as text, never as HTML or Markdown. Realpaths and origin URLs come from scanned repos and are hostile. They are used only as comparison keys after `src/main/git/remoteUrl.ts` normalizes them.

## Consequences
Easier: groups survive a rescan, a relaunch and a moved repo, using the matching rules notes already use. Every group edit is serialized. Harder: the settings file grows with membership records, and records for repos that are gone stay stored until the user acts. Reconciliation now has to cover two record kinds.
