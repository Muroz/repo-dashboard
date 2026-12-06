# ADR-0028: When a repo's last linked worktree goes away, its worktree section and row state is forgotten

Date: 2026-12-01
Applies to: src/renderer/components/WorktreeSection.tsx, src/renderer/store/worktreeRowsStore.ts

## Status
Accepted

## Relations
- Related to [ADR-0019](0019-loading-placeholders-reserve-the-loaded-size-and-o.md) clause 5
- Related to [ADR-0020](0020-worktree-rows-reuse-the-repo-card-s-detail-pipelin.md) clause 4
- Related to [ADR-0028](0028-when-a-repo-s-last-linked-worktree-goes-away-its-w.md) clause 3

## Context
R-63, feedback item 6, and the owner's note on T-045. The owner chose option A for question 4. Today the store keeps a card's open worktree section after its worktrees vanish, so when they return the section reopens by itself. That changes the card's height without a user action, which ADR-0019 clause 5 forbids, and the store holds state for rows that no longer exist. While a repo still has a linked worktree, its section stays as the user left it, but an expanded row survives only while its worktree is still listed, as ADR-0028 clause 3 says. The T-033 run declined the fix as beyond its task.

## Decision
1. When a scan or refresh reports zero linked worktrees for a repo, `src/renderer/store/worktreeRowsStore.ts` deletes that repo's section-open flag and its expanded-row entry, and cancels any in-flight worktree detail request for it (enforced by `src/renderer/store/worktreeRowsStore.test.ts`).
2. When worktrees appear again for that repo, `src/renderer/components/WorktreeSection.tsx` renders the section closed, and only a user's expand opens it (enforced by `src/renderer/components/__tests__/WorktreeSection.test.tsx`).
3. While a repo still reports at least one linked worktree, `src/renderer/store/worktreeRowsStore.ts` keeps that repo's section-open flag unchanged across scans and refreshes (enforced by `src/renderer/store/worktreeRowsStore.test.ts`).
4. Identifiers: an expanded-row key held in the store stays expanded only while its worktree path appears in the latest `worktree list` for its repo. A key whose path no longer appears is dropped, never re-applied, and has its detail request cancelled, and no detail result for it is shown, whether or not the repo still has other linked worktrees (enforced by `src/renderer/store/worktreeRowsStore.test.ts`).

## Consequences
Easier: the store holds no state for worktrees that no longer exist, and cards never grow by themselves. Harder: a user who removes and recreates a worktree has to expand the section or row again.
