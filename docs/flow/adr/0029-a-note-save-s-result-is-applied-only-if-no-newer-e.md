# ADR-0029: A note save's result is applied only if no newer edit has been confirmed

Date: 2026-12-01
Applies to: src/main/ipc/notesHandlers.ts, src/main/persistence/writeQueue.ts, src/renderer/hooks/useNotes.ts, src/renderer/notes/**

## Status
Accepted

## Relations
- Related to [ADR-0004](0004-settings-and-notes-live-in-two-atomically-written-.md) clause 2

## Context
R-64, feedback items 11 and 12. `src/renderer/hooks/useNotes.ts` sends debounced saves that can complete out of order. Without a rule, a late success for an older edit can overwrite newer confirmed text in the editor. If writes run outside the queue, the same can happen in the notes file, losing what the user typed.

## Decision
1. `src/renderer/hooks/useNotes.ts` gives each save of a note a sequence number one higher than the note's previous save.
2. Identifiers: `settle` applies a save result only when its sequence is higher than that note's newest confirmed sequence. A success or error for an older sequence changes neither the editor text nor the confirmed text (enforced by `src/renderer/hooks/useNotes.test.ts`).
3. `src/main/ipc/notesHandlers.ts` writes notes only through the queue in `src/main/persistence/writeQueue.ts`, in the order the saves arrived. No note write runs outside it or in parallel with another (enforced by `src/main/ipc/notesHandlers.test.ts`).
4. A comment at the sequence check in `settle` states that it guards against an older save's late result replacing newer confirmed text.

## Consequences
Easier: fast typing never loses text to reordered responses. Harder: the hook keeps per-note sequence state, and all note storage stays bound to one serial queue.
