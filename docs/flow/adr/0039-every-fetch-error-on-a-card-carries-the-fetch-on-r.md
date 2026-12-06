# ADR-0039: Every fetch error on a card carries the Fetch on refresh help link, while only SSH publickey failures get their own message

Date: 2026-12-02
Applies to: src/main/git/fetch.ts, src/renderer/components/repoCard/**

## Status
Accepted

## Relations
- Amends [ADR-0037](0037-only-an-ssh-publickey-failure-gets-a-friendly-fetc.md) clauses 1, 2
- Related to [ADR-0038](0038-fetch-on-refresh-help-opens-the-bundled-readme-sec.md)

## Context
Feedback item 2 and R-74 ask every fetch error a card shows to link to the same help as the Settings hint. Reworded R-72 says the same. ADR-0037 clauses 1 and 2 say that every failure other than `SSH_KEY` keeps its existing error result, and they define `SSH_KEY` without a link. The owner chose to link every fetch error under a new ADR (Q2 option A). That covers SSH publickey failures, other authentication failures including HTTPS, timeouts and other errors. Without this ADR, a contributor could add the link only to the friendly SSH message. Another could use the link as a reason to write new per-error messages, which ADR-0037 clause 3 still forbids.

## Decision
1. Every fetch failure a card shows renders the ADR-0038 `FetchHelpLink`. This covers `SSH_KEY`, any other authentication failure including HTTPS, the 20-second timeout of ADR-0008 clause 5, any other fetch error, and the `git fetch skipped:` refusal of ADR-0014 clause 2 (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx`, with one case per kind).
2. The card shows the link because the result is a fetch failure, never because of the stderr text. Hostile stderr can't remove the link, add a second one or change where it points (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx`).
3. Apart from the link, each failure's message stays as ADR-0037 clauses 1 and 2 define it. `SSH_KEY` keeps its fixed message and its collapsed raw-lines disclosure. Every other failure keeps its existing text (enforced by `src/main/git/fetch.test.ts`).
4. ADR-0037 clause 3 still holds: adding the link gives no other error its own message.
5. The link sits inside the space ADR-0019 clause 3 reserves for the error. It adds no row that appears or disappears after the card is shown (enforced by `e2e/layoutShift.spec.ts`).
6. Errors from read-only git commands and from the fast-forward never show this link. The link is for fetch failures only (enforced by `src/renderer/components/repoCard/RepoCard.test.tsx`).

## Consequences
Easier: the user goes from any fetch error to the fix in one click. The rule is easy to check because it does not depend on the error text. Harder: each new fetch failure kind needs a test case showing the link. The error area has to make room for the link without changing the card's height.
