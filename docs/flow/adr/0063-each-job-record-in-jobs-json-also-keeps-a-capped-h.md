---
status: accepted
date: 2026-12-25
applies-to: [src/main/persistence/jobStore.ts, src/main/plugins/jobPoller.ts, src/main/plugins/pluginIpc.ts, test/unit/jobStore.test.ts]
relations:
  - kind: amends
    adr: ADR-0056
    clauses: [3, 4]
  - kind: amends
    adr: ADR-0057
    clauses: [5]
  - kind: related-to
    adr: ADR-0062
  - kind: related-to
    adr: ADR-0064
---

# Each job record in jobs.json also keeps a capped History audit list and the time the user last opened the job page

## Context
R-126, R-136, R-156, R-157 and feedback item 10 ask for a full History that survives a restart. A job that finished in an earlier session must also open with no `events` call. The owner chose to store audit entries in jobs.json, capped per job, under a new ADR amending ADR-0056. Owner answer 4 also puts the last-opened time on the record, so the red failed badge survives a relaunch. ADR-0056 clause 3 forbids events, log lines, decisions and notes in the record, and ADR-0057 clause 5 persists nothing else about a job. Without a cap, a chatty plugin's log lines would grow jobs.json without bound. Writing once per log line would hammer the disk. History entries also hold hostile plugin text.

## Decision
1. A job record holds the ADR-0056 clause 3 fields plus two more. `history` is an object holding `entries`, the ordered list of audit entries, and `dropped`, the count of entries dropped under clause 3. `lastOpenedAt` is the app-clock time the user last opened the job page, or `null`. No other job data is stored (enforced by `test/unit/jobStore.test.ts`).
2. Each audit entry has a time, an actor (`you`, `plugin` or `app`), a kind (`start`, `log`, `message`, `question`, `answer`, `cancel` or `end`) and data. The start entry holds the input as label and value pairs. A question entry holds its title, options, summary and detail. An answer entry holds the question's decision id and title, the choice and the notes. The end entry holds the outcome. No entry holds a process id or raw event JSON (enforced by `test/unit/jobStore.test.ts`).
3. The cap is one exported constant, `HISTORY_LIMIT` in `src/main/persistence/jobStore.ts`, of 200 entries per job. Past the cap, the start entry and every question and answer entry stay. Log and message entries are dropped oldest first, and a count of dropped entries is stored (enforced by `test/unit/jobStore.test.ts`).
4. Each text value in a plugin entry is cut to a fixed length constant in `src/main/persistence/jobStore.ts` before it is stored (enforced by `test/unit/jobStore.test.ts`).
5. Entries are appended only by `src/main/persistence/jobStore.ts` inside the write queue. Plugin entries come from validated events. `you` entries come from a successful user-pressed `run`, `answer`, `cancel` or `message`. The `app` end entry comes from a validated `done` event. One applied `events` batch makes one write (enforced by `test/unit/jobStore.test.ts`).
6. `lastOpenedAt` is set only through an IPC request sent when the job page opens, through the same queue (enforced by `test/unit/jobStore.test.ts`).
7. Plugin entries keep the plugin's event time as display text only. `you` and `app` entries and `lastOpenedAt` use the app clock, and ordering uses append order. No code compares a plugin time with the app clock, as ADR-0060 clause 12 says (enforced by `test/unit/jobStore.test.ts`).
8. A job that finished in an earlier session renders its job page and History only from its record. No `events` call is made for it (enforced by `test/unit/pluginJobs.test.ts`).
9. With no plugin enabled, or only version 0 plugins enabled, jobs.json is still never created. The only write to an existing jobs.json in this state is the clause 6 `lastOpenedAt` update of a record it already holds. This amends ADR-0056 clause 4 for that one write, and R-144 stands as reworded (enforced by `e2e/readonly-offline.spec.ts` with default settings and `test/unit/jobStore.test.ts`).
10. Identifiers: an open or History request names plugin path and job id. A key no longer in jobs.json, for example one pruned since it was listed, returns `STALE` and writes no `lastOpenedAt` (enforced by `test/unit/jobStore.test.ts`).
11. Trust: entry text from the plugin is hostile. It is stored only after the version 1 schema check, as data, and renders only as React text or ADR-0049 restricted Markdown for a question's summary and detail. The user's notes are stored as entered and render as text.

## Consequences
History and the failed badge survive a relaunch without extra plugin calls. jobs.json grows with each job, up to the cap, and pruning still runs per repo. Very long logs lose their oldest lines from History. Each poll batch now costs a disk write.
