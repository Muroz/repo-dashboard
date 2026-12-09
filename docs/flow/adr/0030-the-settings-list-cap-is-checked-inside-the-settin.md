---
status: accepted
date: 2026-12-01
applies-to: [src/main/persistence/settingsStore.ts, src/main/persistence/writeQueue.ts, src/main/ipc/settingsHandlers.ts]
relations:
  - kind: related-to
    adr: ADR-0004
    clauses: [1, 2]
  - kind: related-to
    adr: ADR-0040
---

# The settings list cap is checked inside the settings store's write queue

## Context
R-65, feedback item 9. `src/main/ipc/settingsHandlers.ts` checks the size of the roots and ignore-pattern lists before queuing the write. Two concurrent or rapid adds can both pass that check and store a list longer than the cap.

## Decision
1. The length check for roots and ignore patterns runs inside the update function that `src/main/persistence/settingsStore.ts` runs in the `src/main/persistence/writeQueue.ts` queue, against the list as it stands when that write runs (enforced by `src/main/persistence/settingsStore.test.ts`).
2. An add that would exceed the cap is rejected, the stored list stays unchanged, and the handler returns the cap error to the renderer (enforced by `src/main/persistence/settingsStore.test.ts`).
3. `src/main/ipc/settingsHandlers.ts` never enforces the cap against a list it read before queuing. It may pre-check for a quick message, but the in-queue check decides.
4. The cap value is defined in one place, `src/main/persistence/settingsStore.ts`, and the handler imports it.

## Consequences
Easier: the cap holds under any timing, and a test with parallel adds proves it. Harder: the store's update API must be able to return a rejection, not only a new value.
