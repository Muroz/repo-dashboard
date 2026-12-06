# ADR-0031: An unaccepted Xcode licence on the git shim is reported as missing git

Date: 2026-12-01
Applies to: src/main/git/runGit.ts

## Status
Accepted

## Relations
- Related to [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md) clause 1

## Context
R-66, feedback items 15 and 16. On macOS, `/usr/bin/git` can be the Xcode command-line shim. When the Xcode licence has not been accepted, it exits with a licence message instead of running git. `src/main/git/runGit.ts` reports this as an ordinary git error on every repo, while a missing git gets one clear app-level message. Both mean that no usable git is installed.

## Decision
1. When git fails and its stderr contains the Xcode licence-agreement message, `src/main/git/runGit.ts` returns the same missing-git result it returns when spawning git fails with `ENOENT` (enforced by `test/run-git.test.ts`).
2. The detection depends on the message, not on the binary's path. Test titles in `test/run-git.test.ts` name the git each case actually uses.
3. The app never runs `xcodebuild`, `sudo` or any licence-accepting command, and never retries git after this result.
4. Trust: the system git and its shim are trusted programs. Their stderr is matched only against the fixed licence text, and a non-matching failure keeps the existing per-repo error path. No scanned repo's content changes this classification, because the shim fails before it reads any repo.

## Consequences
Easier: users with an unaccepted licence see the one missing-git message, not an error on every card. Harder: the match depends on Apple's wording, and a changed message falls back to per-repo errors until the pattern is updated.
