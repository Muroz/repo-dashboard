---
status: accepted
date: 2026-12-01
applies-to: [src/main/ipc/fastForward.ts, src/main/git/fetch.ts, test/integration/fastForward.integration.test.ts]
relations:
  - kind: amends
    adr: ADR-0014
    clauses: [2]
    note: "`runGit` runs `rev-parse` to find the repo's config files before it refuses a fetch."
  - kind: amends
    adr: ADR-0016
    clauses: [4]
    note: names the rows that "a row for each" means.
  - kind: related-to
    adr: ADR-0016
    clauses: [1]
  - kind: related-to
    adr: ADR-0032
    clauses: [2]
---

# A refused fetch still runs `rev-parse` first, and the fast-forward test names its filter, work-tree and subfolder rows

## Context
ADR-0014 clause 2 says `runGit` refuses a fetch "before it reads the credential helpers or starts git". To find the repo's `config` and `config.worktree`, `runGit` first runs `rev-parse --git-dir --git-common-dir` in the repo. So git does start once, with the read-only options every command gets, before a refused fetch. A reader who trusts the clause could miss that call when tracing what a hostile repo can reach.

ADR-0016 clause 4 says the fast-forward integration test "has a row for each" without naming the rows. ADR-0016's Consequences name only git-lfs keys and a per-repo credential helper as blockers, while clause 1 lists more kinds of key. Accepted ADRs are not edited, so this ADR records the exact wording.

## Decision
1. Before a fetch, `runGit` runs `rev-parse --git-dir --git-common-dir` through itself, with the options and environment every read-only command gets, to find the repo's config files. It then reads them and, if it finds a key ADR-0014 clause 1 lists, refuses the fetch before it reads the credential helpers or starts the fetch.
2. `test/integration/fastForward.integration.test.ts` has these rows for ADR-0016 and ADR-0032:
   - the filter row, where a stand-in for git-lfs in the user's global config reads `lfs.standalonetransferagent` and `lfs.customtransfer.<name>.path`;
   - the work-tree rows, where `core.worktree` names the parent folder or an unrelated folder;
   - the subfolder row, where `core.worktree` names a subfolder of the scanned folder.
3. Each row in clause 2 first shows that plain git runs the planted program or writes into the folder `core.worktree` names.

## Consequences
A refused fetch costs one `rev-parse` call per scan. That call reads the repo's config the way every other read-only command does, so it adds nothing a hostile repo can reach.

Every kind of update key from ADR-0016 clause 1 blocks a fast-forward:

- any key in an `lfs` section, with or without a subsection;
- `remote.<name>.lfsurl` and `remote.<name>.lfspushurl`;
- `core.sshCommand` and `core.askPass`;
- any key in a `credential` section, with or without a URL;
- every key ADR-0014 clause 1 lists: any key in an `http` section, and any `proxy` or `proxyAuthMethod` key.

A repo that sets any of these in its own config can't be updated from the app, and the user updates it in a terminal.
