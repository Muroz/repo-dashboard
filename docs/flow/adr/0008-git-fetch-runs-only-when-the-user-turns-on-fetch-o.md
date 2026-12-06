# ADR-0008: Git fetch runs only when the user turns on Fetch on refresh, with every program a repo names switched off

Date: 2026-11-30
Applies to: src/main/git/fetch.ts, src/main/git/repoFilters.ts, src/main/scan/**

## Status
Accepted

## Relations
- Amends [ADR-0001](0001-read-git-state-only-through-allowlisted-read-only-.md) clauses 3 and 4: allows one shape of `git fetch`, only when the user has turned on Fetch on refresh.
- Amends [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) clause 10: adds the paths through which `git fetch` can start a program.
- Related to [ADR-0002](0002-the-app-makes-no-network-requests-any-future-fetch.md)
- Related to [ADR-0009](0009-a-branch-that-is-only-behind-its-upstream-may-be-f.md)
- Amended by [ADR-0013](0013-a-fetch-sets-git-allow-protocol-and-git-proxy-comma.md) clause 6
- Amended by [ADR-0013](0013-a-fetch-sets-git-allow-protocol-and-git-proxy-comma.md) clause 7
- Amended by [ADR-0014](0014-a-fetch-is-refused-when-the-repo-s-config-sets-an-http.md) clause 2
- Related to [ADR-0011](0011-rungit-blocks-every-transport-so-a-promisor-remote-c.md)
- Amended by [ADR-0036](0036-a-fetch-passes-on-the-credential-helpers-username-.md) clause 6
- Related to [ADR-0037](0037-only-an-ssh-publickey-failure-gets-a-friendly-fetc.md)

## Context
Ahead and behind counts come from the last fetch the user ran in a terminal, so they go stale (R-15). QA asked for Refresh to fetch each repo. ADR-0002 clauses 2 to 4 allow a fetch only behind a setting that defaults to off, and only once an ADR amends ADR-0001 clause 4. A fetch reads more of a repo's config than `git status` does, and several of those settings name a program, so ADR-0006's list of closed paths has to grow with it.

## Decision
1. Settings gain `fetchOnRefresh`, a boolean that defaults to `false`. Settings shows it as "Fetch on refresh" with a line saying it contacts each repo's remote.
2. With the setting on, every scan runs one fetch per repo before that repo's `git status`, in the same pool of at most 8 jobs. With it off, no code path runs `git fetch`.
3. The only fetch shape `runGit` accepts is `fetch --quiet --no-recurse-submodules <remote>`, where `<remote>` is the remote the card shows (origin, else the first alphabetically) and matches `^[A-Za-z0-9._-]+$`. No other argument is accepted.
4. A fetch writes only under the repo's `.git` folder: remote-tracking refs, `FETCH_HEAD` and objects. It never changes the work tree, the index or a local branch, so R-19 still holds for every file outside `.git` and for `git status` output.
5. Each fetch runs under a 20-second time limit. On a timeout, an authentication failure or any other error, the app stops that fetch, shows the error on that repo's card and still reads the repo's details.
6. Program paths, added to ADR-0006 clause 10's list. Every fetch also passes:
   - `-c core.sshCommand=ssh -o BatchMode=yes`, so a repo can't name its own ssh program and ssh never waits for a password;
   - `-c core.gitProxy=` and `-c core.askPass=`;
   - `-c protocol.allow=never` plus `-c protocol.<name>.allow=always` for `https`, `ssh` and `git` only, which blocks `ext::` and `file://` remotes, including ones an `insteadOf` rewrite produces;
   - `-c remote.<remote>.uploadpack=git-upload-pack`;
   - `-c core.hooksPath=/dev/null`, so no hook runs, including `reference-transaction`;
   - `-c gc.auto=0` and `-c maintenance.auto=false`;
   - `-c credential.helper=`, followed by each helper the user's global and system config name, read with `git config --global --get-all credential.helper` and `git config --system --get-all credential.helper` run outside any repo. A helper a scanned repo adds is dropped.
7. The environment also sets `SSH_ASKPASS_REQUIRE=never`, on top of ADR-0006 clause 9.

## Consequences
Behind counts and colours reflect the remote as of the last Refresh. A Refresh with the setting on takes longer, bounded by the 20-second limit per repo. Remotes that need an ssh passphrase not held by ssh-agent, or a credential helper only a repo defines, fail with an error on the card instead of prompting. Remotes over `file://` or a local path no longer fetch.
