---
status: proposed
date: 2026-12-20
applies-to: [src/main/plugins/jobPoller.ts, src/main/plugins/pluginIpc.ts, src/main/appIpc.ts]
relations:
  - kind: amends
    adr: ADR-0047
    clauses: [13, 14]
    note: A job record reaching done, failed or cancelled through a validated done event is a new trigger that runs that plugin's repo.card views once, in the git pool, for the job's repo only.
  - kind: amends
    adr: ADR-0059
    clauses: [1, 3, 10]
    note: Approval is no longer the only trigger besides launch, Refresh and a page open; a finished job is one too, and it re-reads its one repo's top-folder names with one readdir.
  - kind: amends
    adr: ADR-0057
    clauses: [7, 9]
    note: A poll that applies a done event may start the plugin's repo.card status calls for the job's repo, so events polling is no longer the only plugin call a timer leads to; polling stops only at a decision that is the last event of its batch and that the user has not already answered or cancelled.
  - kind: amends
    adr: ADR-0049
    clauses: [13]
    note: For the card views a finished job runs, when rules match names from one fresh fs.readdir of that repo's top folder, not the names the scanner kept.
  - kind: related-to
    adr: ADR-0054
  - kind: related-to
    adr: ADR-0056
---

# A finished job runs its plugin's card views once

## Context
A job often changes the repo it runs on. For example, the flow-engine plugin's Set up flows job writes `.flows.yaml`. The repo card still shows the plugin's result from the last launch or Refresh, so it keeps offering the action the job just did. ADR-0047 clause 13 allows plugin calls only at launch, on Refresh, on a page open and, after ADR-0059, on approval. The user has to press Refresh, which re-reads every repo with git, to see one card change.

The app knows when a job ends: the job poller applies a validated `done` event and writes the finished state to `jobs.json` (ADR-0056 clause 4, ADR-0057 clause 9). It also knows the job's plugin and repo from the record. Running that plugin's card views for that one repo, once, at that moment, brings the card up to date with no folder walk (the scan's search for repos), no git and no timer of its own.

A `when` rule matches a repo's top-folder names (ADR-0049 clause 13). The job may have just added the very file a rule looks for, so the names the last scan kept are out of date for this repo. One `readdir` of that one folder is cheap and reads no file contents.

A job must first be seen to end. After a restart the poller reads a job's events from seq 0. Once the user answers the open decision, the next batch holds that answered decision and then the later events, such as `done`. ADR-0057 clause 9 stops polling at any `decision`, so the poller set the record back to `waiting` and never read the `done`. When the first batch after the answer ends at the answered decision, because the job has printed nothing since, the batch alone can't tell that decision from an open one.

## Decision
1. A job record that reaches `done`, `failed` or `cancelled` through a validated `done` event, once the jobStore write succeeds, is a plugin call trigger, besides launch, Refresh, opening a page and approval. The trigger rides on the poll that read the event; no timer, interval or file watcher starts these calls on its own.
2. On that trigger, main calls each `repo.card` view of the job's plugin once for the job's repo, when one of the view's contributions applies to it. It calls no other plugin and no other repo. A view declared with `statusOnRefresh: false` is not called.
3. The repo must be in `ScanResult.repos` of the last finished scan, matched by realpath. Main does one `fs.readdir` of that repo's top folder and matches `when` rules against those fresh names. It runs no walk and no git command, and starts no scan.
4. With a `null` repo, a repo missing from the last finished scan, or no finished scan, main calls nothing. A failed `readdir` also calls nothing.
5. The calls run in the git pool of `src/main/scan/pool.ts`, under the ADR-0054 constant, the same pool scans and approval calls use.
6. The describe is the one `registry.resolveDescribe` gives. The trigger adds no `describe` call of its own.
7. Each result goes on the `pluginCardResult` channel, tagged with the last finished scan's id, plugin path, view id and repo realpath, only to the window that started that scan. Before each send, main checks that the plugin is still stored, enabled and at the hashes it had when the calls started, and drops the result otherwise.
8. In one `events` batch, after the poller drops stale and foreign events (ADR-0057 clause 16), a `decision` followed by any later event counts as answered. The poller keeps it in the job's events, writes no `waiting` and reads on. Polling stops only at the last `decision` with no later event, which sets `waiting`, or at `done`. Events after `done` are dropped.
9. A decision that came from `status` recovery has no seq, because `status` output carries none. So before main sends an `answer` or `cancel` for such a job, it reads the job's events once. It makes one `events` call from seq 0 through the job pool. The user's press starts this call, not a timer.
10. From that read, main notes the seq of the newest `decision` event with the open decision's id and the job's id. If the read fails, main returns the failure and sends no `answer` or `cancel`. If it finds no such event, main notes nothing.
11. After the answer or cancel succeeds, a `decision` event with that id and a seq at or below the noted seq counts as answered, even when it ends its batch. The poller keeps it, writes no `waiting` and keeps polling. A `decision` event with that id and a higher seq is the job asking again, and clause 8 applies to it.
12. The note lasts until the poller applies events up to the noted seq, or a `done`. A batch whose state write fails, or finds the record gone, applies nothing and leaves the note in place. The poller never compares a plugin event's `time` with the app's clock.
13. A poll that applies a `done` event may lead to the `status` calls of clause 2. Besides `events` polling, these are the only plugin calls that follow from a timer (amends ADR-0057 clause 7).
14. For these calls only, `when` rules match the names from clause 3's fresh `fs.readdir`, not the scanner's names. They still read no file contents (amends ADR-0049 clause 13).

## Consequences
After a restart, an answered job now reaches `done` and its decision buttons turn off, so you can't answer a job that has already ended. A card reflects what a job did as soon as the job ends, with no Refresh. Each finished job costs one `readdir` and one `status` call per applicable view, for one repo. The renderer treats these results like any other card result of the newest scan, so a Refresh that starts meanwhile still wins. Any further trigger still needs its own ADR that amends ADR-0047 clause 13 again.
