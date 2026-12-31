---
status: accepted
date: 2026-12-25
applies-to: [src/main/persistence/settingsStore.ts, src/main/ipc/**, src/renderer/selectors/repoList.ts, src/renderer/components/**]
relations:
  - kind: amends
    adr: ADR-0040
    clauses: [5]
  - kind: related-to
    adr: ADR-0045
  - kind: related-to
    adr: ADR-0072
---

# Group order and folded sections live in the settings file, and only the newest group change can be undone, from a main-process snapshot for 10 seconds

## Context
R-161 to R-165 and feedback items 14 to 17 add bulk moves, new groups from a dialog, rename, reorder, fold state that survives a relaunch, and Undo for every move, new group and deletion. ADR-0040 clause 5 deletes a group and its memberships with no way back. ADR-0040 clause 2 keys membership by group id. A restore must therefore bring back the same id, or memberships and fold state would point at nothing. The owner chose newest-only Undo: a newer message replaces the old one. Scan reconciliation (ADR-0040 clause 6) also writes memberships. An Undo that blindly restored an old snapshot could erase that write.

## Decision
1. Group order is the order of the groups array in the settings file. Move up and Move down reorder it in one queued write through `src/main/persistence/settingsStore.ts`, and `src/renderer/selectors/repoList.ts` builds sections in that order with Ungrouped last (enforced by `src/main/persistence/settingsStore.test.ts` and `src/renderer/selectors/repoList.test.ts`).
2. Ungrouped is not a stored group. It cannot be renamed, moved or deleted, and its section header has no menu (enforced by `src/renderer/selectors/repoList.test.ts`).
3. The folded sections are stored as a set of group ids plus one fixed Ungrouped key, in the list preferences in the settings file, through `src/main/persistence/settingsStore.ts`. They are never kept in localStorage (enforced by `src/main/persistence/settingsStore.test.ts`).
4. A bulk move, a new group with its first members, and a deletion each run as one queued write (enforced by `src/main/persistence/settingsStore.test.ts`).
5. Each move, new-group or delete write returns a change token. Main keeps, in memory only, the snapshot taken just before that write: the groups, their order, the memberships and the folded set. It keeps the newest snapshot alone, and a new change replaces it (enforced by `src/main/persistence/settingsStore.test.ts`).
6. Undo restores that snapshot exactly in one queued write, with the deleted group's original id, so memberships and fold state match again (enforced by `src/main/persistence/settingsStore.test.ts`).
7. Undo is accepted for 10 seconds after its change, a constant in `src/main/persistence/settingsStore.ts`. The bottom-of-window message uses the same constant (enforced by `src/main/persistence/settingsStore.test.ts`).
8. Identifiers: an Undo with a token that is not the newest returns `STALE` and changes nothing. So does an expired token, or one after any other groups write such as scan reconciliation or a rename (enforced by `src/main/persistence/settingsStore.test.ts`).
9. A folded id naming a missing group is ignored when sections are built (enforced by `src/renderer/selectors/repoList.test.ts`).
10. Trust: group names are user text and show only as text (ADR-0040 clause 10). An Undo restores only state the app wrote itself.

## Consequences
Group edits become safe to try, and order and folds persist. Undo is lost at relaunch and after any other groups write, and there is no multi-step history. Every new kind of group change must decide whether it takes a snapshot.
