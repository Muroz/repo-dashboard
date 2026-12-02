# Git and hostile repos

Every repo the app scans may have been written by an attacker: its `.git/config`, the files that config includes, its `.gitattributes` and its submodules (ADR-0006 clause 1). The user's own global, system and XDG git config are trusted. Review found most of this project's security blockers in code that let a repo's config reach a program, a file outside `.git`, or the user's credentials. This checklist names the paths found so far, so a change meets them before review does.

## Any change that runs git

- **Only through `runGit`.** Every git call goes through `runGit` in `src/main/git/runGit.ts`, with an argument shape its allowlist accepts (ADR-0001). Never spawn git directly, and never pass a global option such as `-c` from a caller.
- **No program a repo names.** No call may start a program that the repo's config, attributes or submodules name (ADR-0006 clause 2). The known paths are:
  - `core.fsmonitor`, cleared on every call (ADR-0006 clause 4);
  - `gpg.program` through `log.showSignature` and `%G` log formats (ADR-0006 clause 5), and through `merge.verifySignatures` (ADR-0015 clause 2);
  - filter drivers, each one the repo defines cleared before `git status` (ADR-0006 clauses 6 and 7);
  - submodule filters, kept out with `--ignore-submodules=dirty` (ADR-0006 clause 8) and `submodule.recurse=false` (ADR-0015 clause 4);
  - every transport and remote helper, which a promisor lazy fetch could start, blocked with `protocol.*.allow=never` (ADR-0011) and `GIT_NO_LAZY_FETCH=1` (ADR-0012);
  - hooks, including `reference-transaction`, turned off with `core.hooksPath=/dev/null` on a fetch (ADR-0008 clause 6).
- **No inherited git environment.** `runGit` drops every inherited `GIT_*` variable and sets `GIT_TERMINAL_PROMPT=0` (ADR-0006 clause 9).
- **A new path needs an ADR.** The lists in ADR-0006 clause 10, ADR-0008 clause 6 and ADR-0013 are meant to be complete. A path missing from them is a bug: close it in `runGit` and write an ADR that amends the list.

## A fetch

- **One shape.** Only `fetch --quiet --no-recurse-submodules <remote>`, with a remote name matching `^[A-Za-z0-9._-]+$`, and only when the user turned on Fetch on refresh (ADR-0008 clauses 2 and 3).
- **Its own options.** `core.sshCommand=ssh -o BatchMode=yes`, `core.gitProxy=`, `core.askPass=`, `protocol.allow=never` with only `https`, `ssh` and `git` allowed, `remote.<remote>.uploadpack=git-upload-pack`, `gc.auto=0`, `maintenance.auto=false` (ADR-0008 clause 6), `core.alternateRefsCommand=`, `GIT_ALLOW_PROTOCOL=https:ssh:git` and an empty `GIT_PROXY_COMMAND` (ADR-0013), and `SSH_ASKPASS_REQUIRE=never` (ADR-0008 clause 7).
- **Refused when the repo shapes the connection.** Any `http` key, with or without a URL, and any `proxy` or `proxyAuthMethod` key refuses the fetch before git starts (ADR-0014). So does a `credential.username` or `credential.useHttpPath` key in the repo's config (ADR-0036 clause 4).
- **Credentials from the user only.** Helpers, `username` and `useHttpPath` come from `git config --system|--global --get-urlmatch credential <url>`, run outside any repo, after `-c credential.helper=` clears the list. Never `--local`, `--worktree`, `--file` or `--includes` against the repo (ADR-0036). The remote URL goes in as one argv element, and only when it starts with `https://`.
- **Never cached.** Resolve the helpers again on every fetch (ADR-0036 clause 7).

## A credential fill

- **One shape, one caller.** Only `credential fill`, never `approve`, `reject` or `store`, and only `src/main/hosts/hostCounts.ts` imports `src/main/git/credentialFill.ts` (ADR-0044 clause 1, enforced by `pnpm run lint:git`).
- **No repo in reach.** git runs in a new empty folder from `fs.mkdtemp`, with `GIT_CEILING_DIRECTORIES` set to its parent. `runGit` refuses a folder that is not empty (ADR-0044 clause 2).
- **The user's keys only.** `-c credential.helper=` and then the helpers, username and useHttpPath that the ADR-0036 lookup resolves for `https://<host>/<path>`.
- **No prompt.** `GIT_TERMINAL_PROMPT=0`, an empty `GIT_ASKPASS` and `core.askPass`, and `SSH_ASKPASS_REQUIRE=never` (ADR-0044 clause 3).
- **The password stays in memory.** Never log it, cache it or send it to the renderer (ADR-0044 clause 5).

## A fast-forward

- **One shape.** Only `merge --ff-only --quiet @{upstream}`, with `merge.verifySignatures=false`, `merge.autoStash=false` and `submodule.recurse=false` (ADR-0015).
- **Refused when the repo could steer a trusted program.** Any `lfs` key, `remote.<name>.lfsurl` or `lfspushurl`, `core.sshCommand`, `core.askPass`, any `credential` key and every ADR-0014 key refuses the update (ADR-0016 clause 1). A globally installed filter such as git-lfs reads the repo's own config, so the user's trusted program can still be steered by the repo.
- **Only the repo's own folder.** `rev-parse --show-toplevel` must resolve, after `fs.realpath`, to exactly the scanned repo's realpath. A subfolder, a parent or any other folder is refused with `WORK_TREE` (ADR-0032).

## Reading the repo's config yourself

- **Read, never write.** Code may read the repo's `config` and `config.worktree`, and the files they include, only to find keys to clear or refuse (ADR-0006 clause 7, ADR-0014 clause 1).
- **Err toward refusing.** Count a key even where git would read the line differently, such as a second section header on one line (ADR-0014 clause 3).

## Tests

- **Prove the path is real first.** Each row in `test/integration/fetch.integration.test.ts` and `test/integration/fastForward.integration.test.ts` first shows that plain git runs the planted program or uses the repo's setting, then shows the app doesn't (ADR-0013 clause 5, ADR-0014 clause 5, ADR-0016 clause 4).
- **Keep ordinary input working.** A test that a check refuses hostile input also shows that an ordinary repo, remote URL or config still works.
