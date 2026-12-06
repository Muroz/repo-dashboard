# ADR-0044: Counts requests get credentials from `git credential fill` run outside any repo with only the user's own helpers, and never prompt

Date: 2026-12-02
Applies to: src/main/hosts/**, src/main/git/credentialFill.ts

## Status
Accepted

## Relations
- Amends [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md) clause 3
- Related to [ADR-0036](0036-a-fetch-passes-on-the-credential-helpers-username-.md)
- Related to [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md)
- Related to [ADR-0043](0043-issue-and-pull-request-counts-contact-only-github-.md)

## Context
R-81 says each counts request uses the credentials the user's own git config resolves for the remote's URL, as R-71 and ADR-0036 do for fetch, never a repo's config, and never prompts. Getting those credentials means running `git credential fill`, which ADR-0001 clause 3's allowlist does not include, and which runs the helper programs the config names. ADR-0006 treats a scanned repo's config as hostile, and ADR-0036 limits helpers to the user's system and global config. Without a decision, a contributor could run `credential fill` inside the repo so its helpers run, let git prompt on the terminal or in a GUI, store or log the token, or send a GitHub token to GitLab.

## Decision
1. `runGit` accepts `credential fill` as one more allowlisted shape, used only by `src/main/hosts/hostCounts.ts`. `credential approve`, `credential reject` and `credential store` are never run (enforced by `test/git-allowlist.test.ts`).
2. `credential fill` runs with its working directory outside any repo, with `-c credential.helper=` followed by the helpers, `credential.username` and `credential.useHttpPath` that ADR-0036 clauses 1 to 3 resolve for the request's `https://<host>/<path>` URL, and never with `--local`, `--worktree`, `--file` or a repo as its working directory (enforced by `test/unit/hostCounts.test.ts`).
3. The call keeps every ADR-0006 option and sets `GIT_TERMINAL_PROMPT=0`, `GIT_ASKPASS=` with `-c core.askPass=`, and `SSH_ASKPASS_REQUIRE=never`, so git never prompts. When no helper returns a credential, the request runs unauthenticated (enforced by `test/integration/fetch.integration.test.ts`, with a row where no helper answers and no prompt appears).
4. The stdin given to `credential fill` holds only `protocol=https` and the supported host from ADR-0043 clause 4, plus `path=` when `credential.useHttpPath` is true. The returned password is sent only as an `Authorization` header to that same host's API base (enforced by `test/unit/hostCounts.test.ts`).
5. Identifiers: the credential is looked up again for each request and held only in that request's memory. It is never cached across requests or scans, never written to the settings or notes file, never sent to the renderer over IPC and never logged (enforced by `test/unit/hostCounts.test.ts`).
6. Trust: the user's system, global and XDG git config and the helper programs they name are trusted, as in ADR-0036 clause 6. Every scanned repo's config, and any helper it names, is hostile and never runs. The remote URL is hostile and reaches the helper only as the fixed host and the path ADR-0043 clause 5 validated.

## Consequences
Easier: users who already have a credential helper or a keychain entry for GitHub or GitLab get counts with no extra setup, and the app never stores a token. Harder: `runGit` grows one more allowlisted shape, and every helper run costs a process spawn per request. Users without a helper only get unauthenticated counts, which public API rate limits may turn into unavailable labels.
