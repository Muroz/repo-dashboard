---
status: accepted
date: 2026-12-06
applies-to: [src/main/plugins/**, src/main/scan/**, src/main/persistence/jobStore.ts, src/renderer/views/Settings.tsx, scripts/check-plugin-boundaries.mts]
relations:
  - kind: amends
    adr: ADR-0047
    clauses: [6, 9, 13, 14, 16]
  - kind: amends
    adr: ADR-0054
    clauses: [4]
  - kind: related-to
    adr: ADR-0055
  - kind: related-to
    adr: ADR-0056
  - kind: related-to
    adr: ADR-0058
  - kind: amended-by
    adr: ADR-0060
    clauses: [7, 9]
  - kind: amended-by
    adr: ADR-0063
    clauses: [5]
  - kind: amended-by
    adr: ADR-0064
    clauses: [15]
  - kind: related-to
    adr: ADR-0059
---

# Job calls go through the one runner in their own small pool, may leave the plugin's own detached process running, and events polling of user-started running jobs is the only timer-driven plugin call

## Context
R-96 (reworded) lets a version 1 plugin's `run` and `answer` leave the plugin's own detached process working after the runner's call returns. The app never spawns, tracks or kills that process, and jobs and their events live with the plugin. The requirement asks for an ADR that amends ADR-0047. R-99 (reworded) and R-129 make polling `events` for a job the user started the one exception to the never-on-a-timer rule. That rule is in ADR-0047 clause 13, not ADR-0048. R-130 and owner answer 1A run `events`, `answer`, `cancel` and `message` outside the git pool under their own small cap, while launch and Refresh keep sharing it. This conflicts with ADR-0047 clause 14 and ADR-0054 clause 4. R-127 and owner answer 4 block a second job only for the same action and the same input. R-131 covers cancelling. R-139 and answer 3A say that disabling stops polling and never sends `cancel`. R-92 (reworded) extends the review screen. R-101 (reworded) adds the needing-review job to the no-plugin exceptions. R-143 forbids setup checks at enable. Without this decision a contributor could add a timer for some other verb, put polls behind a scan, kill or track plugin processes, or let a double click start duplicate deliveries.

## Decision
1. Every job verb (`run`, `events`, `answer`, `cancel`, `message`) is spawned only by `src/main/plugins/runner.ts`, with an argv array, `shell: false`, the runner's timeout and output cap, and validation against the version 1 schemas, as ADR-0047 clauses 10 and 11 say (enforced by `test/unit/pluginRunner.test.ts`).
2. Job verbs reach the runner only through `src/main/plugins/jobPool.ts`, which a task will create. It runs at most `JOB_CALL_LIMIT` job calls at once, a fixed constant from 2 to 4 defined only there. The runner's import allowlist of ADR-0047 clause 9 gains `jobPool.ts`, and only `jobPool.ts` imports the runner's job-call export, apart from the tests of the two, `test/unit/jobPool.test.ts` and `test/unit/pluginRunner.test.ts` (enforced by the parsed-import rule in `scripts/check-plugin-boundaries.mts`, run as `pnpm run lint:plugins`).
3. Job calls never take a slot in the git pool of `src/main/scan/pool.ts`, and git or plugin launch and Refresh jobs never take a slot in the job pool. Launch and Refresh calls still share the git pool under the ADR-0054 constant (enforced by `src/main/scan/__tests__/orchestrator.test.ts`, asserting that a poll starts while the git pool is full and that git plus launch and Refresh jobs never exceed the constant).
4. The app never spawns, tracks, signals or kills a plugin's detached process. It stores no process id. Only `src/main/plugins/runner.ts` calls `.kill(` on a child process, and only on its own child when the timeout or output cap is hit. No file under `src/` calls `process.kill` (enforced by a new parsed-code rule in `scripts/check-plugin-boundaries.mts`).
5. Job state, events, log lines, decisions and thread messages live with the plugin. The app holds them only in memory for the session and persists nothing about a job except the ADR-0056 record (enforced by `test/unit/jobStore.test.ts`).
6. `run`, `answer`, `cancel` and `message` are called only from an IPC request that a user's press starts in `src/main/plugins/pluginIpc.ts`. `run` follows any confirmation and input form, and `cancel` follows its confirmation (enforced by `test/unit/pluginJobs.test.ts`, which a task will create).
7. The only timer-driven plugin call is `events --job <id> --after <seq>`, made by `src/main/plugins/jobPoller.ts`, which a task will create. It is made for a job in `jobs.json` whose state is `running` or `cancelling` and whose plugin is enabled at its approved hashes. A successful answer sets the record back to `running`, and a successful cancel sets it to `cancelling`, before polling resumes. This is the sole exception to ADR-0047 clause 13 (enforced by `src/main/scan/__tests__/orchestrator.test.ts`, advancing fake timers with only finished, waiting or disabled-plugin jobs and asserting no spawn).
8. No file under `src/main/plugins/` other than `jobPoller.ts` calls `setInterval` or `setTimeout` to start a plugin call. `runner.ts` and `shellEnv.ts` use timers only for their own timeouts, so the rule exempts them too, and every other file there uses no timer at all (enforced by a new parsed-code rule in `scripts/check-plugin-boundaries.mts`).
9. The poll interval is 1 second while the job's page or card is visible and 15 seconds otherwise. Both are constants in `jobPoller.ts`. Polling for a job stops at a `decision` event (`waiting`) and at `done`, `failed` or `cancelled` (enforced by `test/unit/jobPoller.test.ts`, which a task will create).
10. Before spawning `run`, main looks in `jobs.json` for a `running` or `waiting` record with the same plugin path, action id, repo realpath or `null`, and input. Inputs are compared as JSON with sorted keys. If one exists, main returns `DUPLICATE` with that job's id and spawns nothing. The check and the new record go through the jobStore queue, so two quick presses can't both start a job (enforced by `test/unit/pluginJobs.test.ts`).
11. A different input for the same action and repo starts a new job alongside the existing one (enforced by `test/unit/pluginJobs.test.ts`).
12. When a plugin is disabled, by the user or by a hash change (ADR-0047 clause 7), the poller stops all its jobs at once. The app sends no `cancel` and touches no process. The jobs show as needing review until the plugin is approved again, and then polling resumes for its `running` and `cancelling` jobs (enforced by `test/unit/jobPoller.test.ts`).
13. Enabling a plugin runs no setup or health check. A plugin reports its setup needs only in its own `status` output (enforced by `test/unit/pluginRegistry.test.ts`).
14. For a version 1 plugin, the review screen of ADR-0047 clause 6 also lists each declared action with its label and scope. It also states that the plugin starts background processes that keep running after the app's call returns (enforced by `src/renderer/views/Settings.test.tsx`).
15. With no plugin enabled, or only version 0 plugins enabled, no poller timer runs, the job pool spawns nothing and no job UI renders. The only addition to ADR-0047 clause 16's exceptions is a disabled plugin's job, which keeps showing as needing review (enforced by `e2e/readonly-offline.spec.ts` and `e2e/layoutShift.spec.ts` with default settings).
16. Identifiers: a job call names the plugin path and job id. Main re-checks both against `jobs.json` and the stored plugins, and checks the action id against the latest validated `describe` and the repo realpath against the latest scan, returning `STALE` or `NEEDS_REVIEW` and spawning nothing on any mismatch. An `answer` whose decision id is not the job's latest open decision returns `STALE` and sends nothing. The poller asks for events after the highest `seq` it has applied, and drops any event whose `seq` is not higher, along with any event for another job (enforced by `test/unit/pluginJobs.test.ts` and `test/unit/jobPoller.test.ts`).
17. Trust: an approved version 1 plugin at its approved hashes, and every detached process it starts, are trusted to run with the user's rights, as the review screen warns. All their output is hostile: job ids, states, events, log lines, decisions and messages. It reaches the renderer only after the version 1 schema check. A job id is passed only after it matches the `run` schema's pattern. User input, notes and reply text are each passed as one argv element (`--input` holds `JSON.stringify` of the form values) and never through a shell.

## Consequences
Long-running plugin work no longer fights the runner's timeout. Polls stay responsive during scans, and users can't start the same delivery twice. Every other plugin call stays user-triggered. The app can't stop a runaway detached process. It can only ask with `cancel`, and only while the plugin is enabled. Contributors must keep job calls in the job pool and timers in the poller. A second pool means plugin concurrency is no longer one number.
