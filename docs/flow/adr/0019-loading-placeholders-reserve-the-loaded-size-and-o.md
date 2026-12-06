# ADR-0019: Loading placeholders reserve the loaded size, and only a user's expand or collapse changes a card's height, inline with a token-timed transition

Date: 2026-11-30
Applies to: src/renderer/components/**, e2e/layoutShift.spec.ts

## Status
Accepted

## Relations
- Related to [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md) clauses 5, 6
- Related to [ADR-0017](0017-every-style-value-comes-from-semantic-tokens-in-on.md)
- Related to [ADR-0020](0020-worktree-rows-reuse-the-repo-card-s-detail-pipelin.md)
- Amended by [ADR-0022](0022-the-layout-shift-test-lives-in-the-playwright-specs.md) clause 8
- Related to [ADR-0028](0028-when-a-repo-s-last-linked-worktree-goes-away-its-w.md) clause 5
- Related to [ADR-0037](0037-only-an-ssh-publickey-failure-gets-a-friendly-fetc.md)
- Related to [ADR-0041](0041-project-types-are-detected-from-a-fixed-marker-fil.md)
- Related to [ADR-0045](0045-every-dropdown-in-the-renderer-uses-one-shared-sel.md) clauses 5, 6
- Related to [ADR-0049](0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md)
- Related to [ADR-0051](0051-the-scanner-upgrade-is-measured-first-by-a-committ.md)
- Related to [ADR-0058](0058-decision-progress-and-thread-render-as-fixed-app-c.md)

## Context
R-54 requires placeholders for git details, worktree rows, commit lists and note previews to reserve the size of the content that replaces them, and the Refresh control to keep its size while busy, so nothing moves when content arrives. R-55 requires expanding sections to open inline with a short transition from the motion scale, pushing down only what is below, and to open without animation under macOS Reduce motion. Feedback item 2 says layout shifts a lot as content loads. ADR-0003 clauses 5 and 6 stream names first and details later, so each card fills in after it first appears, which causes the shifting unless placeholders match. Owner answer Q5 A chose reserved-size placeholders and inline expansion over fixed-height cards with dialogs.

## Decision
1. Each loading region (git details, worktree rows, commit lists, note previews) has a skeleton component in `src/renderer/components/skeletons/` whose height comes from the same tokens and row heights as the loaded content, not from a separate guess.
2. A loaded region never grows past its skeleton because of data length: long paths, branch names, subjects and note text truncate with an ellipsis on one line, and the full text is in a tooltip or the expanded view.
3. An error result replaces the skeleton in the same reserved space.
4. The Refresh control has a fixed width from a token and keeps its label slot in its busy state. A spinner replaces the icon in place, never adding or removing text.
5. A card's height changes only when the user expands or collapses a section. Streaming results, refreshes and background updates never insert or remove rows in a card that is already shown.
6. Expanding sections open inline, below their trigger, and use `--motion-duration-*` and `--motion-easing-*` tokens. No section opens in a dialog, popover or overlay instead.
7. Under `@media (prefers-reduced-motion: reduce)`, `tokens.css` sets every motion duration token to `0ms`, so components need no reduced-motion code of their own.
8. `test/e2e/layoutShift.e2e.test.ts` records bounding boxes of the list entries and the Refresh control during a scan and a refresh, and fails if any moves when no section was toggled.

## Consequences
The list stays still while details stream in, so users can read and click during a scan. Every new loading region needs a matching skeleton, and content must be designed to fit a fixed row height, which forces truncation of long values. The e2e test adds a check that a contributor must keep passing when changing row layouts.
