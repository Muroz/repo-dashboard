---
status: accepted
date: 2026-12-06
applies-to: [src/main/persistence/**, src/main/plugins/**, test/unit/jobStore.test.ts]
relations:
  - kind: amends
    adr: ADR-0004
    clauses: [1]
  - kind: related-to
    adr: ADR-0057
  - kind: amended-by
    adr: ADR-0063
    clauses: [3, 4]
  - kind: related-to
    adr: ADR-0060
---

# Records of jobs the user started live in a third atomically written jobs.json in userData, keeping every running or waiting job plus the last 20 finished per repo

## Context
R-126 requires the app to record each job the user started (id, plugin, action, input, repo or none, start time) so that it finds them again after a restart. The owner chose a separate file in userData under an ADR-0004 amendment (answer 2A). ADR-0004 clause 1 says userData holds exactly two files. R-126 caps the records per repo, and for no-repo jobs, at every running or waiting job plus the last 20 finished. R-139 keeps a disabled plugin's job records. R-144 says that with no version 1 plugin enabled nothing changes. R-96 says job events live with the plugin. Without a decision, job data could drift into the settings file, grow without limit, store plugin events or logs, or be written for users who never run a job.

## Decision
1. Besides the settings and notes files of ADR-0004 clause 1, userData holds one more JSON file, `jobs.json`. No other file holds job records, and job records are never stored in the settings file, the notes file or localStorage.
2. `jobs.json` is written only by `src/main/persistence/jobStore.ts`, which a task will create, inside the `src/main/persistence/writeQueue.ts` queue, with ADR-0004 clause 2's temp-file-and-rename write (enforced by `test/unit/jobStore.test.ts`, which the same task creates).
3. Each record holds exactly these fields: job id, plugin absolute path, action id, input JSON, repo realpath or `null`, start time, the last job state the app saw, and, once a `done` event has arrived, that event's outcome and summary. It never holds events, log lines, decisions, notes, thread messages or a process id (enforced by `test/unit/jobStore.test.ts`).
4. A record is created only when a user-pressed `run` returns a valid job id. Its state is updated only in three ways: from validated job events, to `running` after a successful `answer`, and to `cancelling` after a successful `cancel`. Its outcome and summary are set only from a validated `done` event. With no version 1 plugin enabled, `jobs.json` is never created or written (enforced by `test/unit/jobStore.test.ts` and `e2e/readonly-offline.spec.ts` with default settings).
5. Each write prunes in the same queued update, against the records as they stand when that write runs. Per repo realpath, and once for all `null`-repo records, it keeps every `running`, `waiting` or `cancelling` record plus the 20 most recent finished ones by start time, and deletes the rest. The limit is one exported constant in `src/main/persistence/jobStore.ts` (enforced by `test/unit/jobStore.test.ts`).
6. Disabling a plugin, by the user or by a hash change, never deletes or edits its records. The needing-review display is derived from the plugin's stored `enabled` flag and is never written to `jobs.json` (enforced by `test/unit/jobStore.test.ts`).
7. Job records never follow a moved repo. A record whose repo realpath is missing from the latest scan stays stored unchanged and is not reconciled by URL as notes and groups are.
8. Identifiers: a record is keyed by plugin path plus job id, never by job id alone or by list position. An IPC request naming a key that is not in `jobs.json`, for example one pruned since the renderer listed it, returns `STALE` and spawns nothing (enforced by `test/unit/jobStore.test.ts`).
9. Trust: job ids and states come from plugin output and are hostile. They are stored only after the version 1 schema check, as data. A job id must match the pattern in the `run` schema and is never used to build a file path. Input JSON is the user's own form values and is stored as entered.

## Consequences
Jobs survive restarts and the file stays small, while settings stay free of job churn. Users who never run a job see no new file. Contributors must route every job write through jobStore. Finished jobs beyond 20 per repo disappear from the app's lists, even though the plugin may still hold their history. A job on a repo that has moved stops being listed until a scan finds that realpath again.
