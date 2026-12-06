# ADR-0037: Only an SSH publickey failure gets a friendly fetch message, matched on ssh's own line, with git's raw lines kept under a disclosure

Date: 2026-12-01
Applies to: src/main/git/fetch.ts, src/renderer/components/repoCard/**

## Status
Accepted

## Relations
- Related to [ADR-0008](0008-git-fetch-runs-only-when-the-user-turns-on-fetch-o.md)
- Related to [ADR-0019](0019-loading-placeholders-reserve-the-loaded-size-and-o.md)
- Amended by [ADR-0039](0039-every-fetch-error-on-a-card-carries-the-fetch-on-r.md) clauses 1, 2

## Context
R-72 (feedback item 5) asks for the publickey failure to show a message saying SSH couldn't use the user's key and that adding it to ssh-agent fixes it, in place of the raw `fatal: Could not read from remote repository` line. Today the card shows only that raw line. The owner limited the change to `Permission denied (publickey)` and kept the raw lines under a details disclosure (Q6 A). ADR-0008 forbids passphrase prompts through `BatchMode=yes` and `SSH_ASKPASS_REQUIRE=never`. Fetch stderr includes `remote:` lines that the remote server controls. Without a decision, a contributor could grow a pattern list or add a passphrase prompt. A hostile server could also print the matched text to change what the card says.

## Decision
1. `src/main/git/fetch.ts` classifies a failed fetch as `SSH_KEY` only when a stderr line that does not start with `remote:` contains `Permission denied (publickey)`. Every other failure keeps the existing error result (enforced by `src/main/git/fetch.test.ts`).
2. A `SSH_KEY` result shows a fixed message saying SSH couldn't use the user's key and that adding the key to ssh-agent fixes it. git's raw stderr lines sit under an inline details disclosure built on `src/renderer/components/Disclosure.tsx`, collapsed by default.
3. No other SSH or git error gets its own message without a new ADR.
4. The app never prompts for a passphrase, never runs `ssh-add` and never removes the `BatchMode=yes` or `SSH_ASKPASS_REQUIRE=never` settings of ADR-0008 and ADR-0013 (enforced by `test/integration/fetch.integration.test.ts`).
5. Trust: fetch stderr comes from git, ssh and the remote server and is treated as hostile text. It only selects between the fixed messages and is otherwise shown as plain text, never as HTML or Markdown.

## Consequences
Users with a key that isn't in ssh-agent see what to do, and the raw error is still one click away. The classifier stays one rule, so other SSH failures still show raw text until someone asks for more.
