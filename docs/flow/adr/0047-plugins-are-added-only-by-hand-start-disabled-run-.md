# ADR-0047: Plugins are added only by hand, start disabled, run only after a review pinned to file hashes, and are spawned only by one main-process runner

Date: 2026-12-05
Applies to: src/main/plugins/**, src/renderer/views/**, src/preload/**, scripts/check-plugin-boundaries.mts

## Status
Accepted

## Relations
- Related to [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md)
- Related to [ADR-0004](0004-settings-and-notes-live-in-two-atomically-written-.md)
- Related to [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md)
- Related to [ADR-0046](0046-plugin-protocol-version-0-lives-in-protocol-as-the.md)
- Related to [ADR-0048](0048-the-network-and-read-only-lockdowns-bind-the-app-s.md)
- Related to [ADR-0049](0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md)
- Related to [ADR-0054](0054-the-git-detail-pool-size-is-one-constant-from-4-to.md)
- Amended by [ADR-0057](0057-job-calls-go-through-the-one-runner-in-their-own-s.md) clauses 6, 9, 13, 14, 16

## Context
R-91 to R-99 and R-101 (feedback items 3, 4 and 6, and owner answers 1 to 3) let the user run third-party executables with full user rights. Without a decision, the app could auto-load a `dashboard-plugin.json` that a hostile scanned repo ships, run `describe` from an unreviewed binary before the user agrees, keep running a plugin whose files changed after approval, or spawn plugins from a second code path without a timeout, an output cap or validation. It could also read the login shell for users who have no plugins. Any of these turns a scanned repo, or a swapped file, into code execution.

## Decision
1. Plugins enter the app only through the Settings add flow in `src/renderer/views/Settings.tsx`, from a file picker the user drives. They are stored by absolute path, with `enabled: false`, in the settings JSON file of ADR-0004 clause 1, written through `src/main/persistence/settingsStore.ts` inside the `src/main/persistence/writeQueue.ts` queue (enforced by `src/main/persistence/settingsStore.test.ts`).
2. No code path discovers, scans for or loads a plugin. The scanner and `src/main/project/detectProjectTypes.ts` never read or act on a `dashboard-plugin.json` inside a scanned repo (enforced by `test/unit/pluginRegistry.test.ts`, which a task will create, with a fixture repo that ships a manifest).
3. A plugin path the user picks may be anywhere, including inside a scanned repo. Being inside a scanned repo neither blocks the path nor loads it by itself.
4. For a folder plugin, the app reads `dashboard-plugin.json` as JSON data and validates it against the protocol schemas before showing the review screen. Its command must resolve, through `fs.realpath`, to a file inside that folder, or the add is refused (enforced by `test/unit/pluginRegistry.test.ts`, which a task will create).
5. For a bare executable, the app first shows the full-rights warning and the executable's absolute path. It spawns the executable for `describe` only after the user confirms that screen, and spawns nothing before (enforced by `test/unit/pluginRegistry.test.ts`, which a task will create).
6. A plugin can be enabled only from the review screen. That screen shows the name, version, where the plugin appears and every declared capability, including network use. It also warns that the plugin runs with the user's full rights and that the app can't enforce its claims (enforced by `src/renderer/views/Settings.test.tsx`).
7. On approval, the app stores a SHA-256 of the command file and, for folder plugins, of `dashboard-plugin.json`. Before every spawn, `src/main/plugins/runner.ts`, which a task will create, hashes both again. On any mismatch it stores `enabled: false`, runs nothing and returns `NEEDS_REVIEW` (enforced by `test/unit/pluginRunner.test.ts`, which a task will create).
8. Identifiers: a plugin is identified by its stored absolute path. A request naming a path that is no longer stored, is no longer enabled, is missing on disk or fails its hashes returns `STALE` or `NEEDS_REVIEW` and spawns nothing. A view or page id that the latest validated `describe` doesn't declare returns `STALE` (enforced by `test/unit/pluginRunner.test.ts`, which a task will create).
9. Only `src/main/plugins/runner.ts` spawns a plugin. The only files that import it are `src/main/scan/orchestrator.ts`, `src/main/plugins/registry.ts` and `src/main/plugins/pluginIpc.ts`; a task will create or change each of them. No renderer or preload file can reach a spawn (enforced by `scripts/check-plugin-boundaries.mts`, which a task will add, reading the parsed imports).
10. The runner spawns with an argv array and `shell: false`. It passes `--repo` as one argv element holding a realpath from the latest scan. It applies a timeout and a combined stdout and stderr cap, both defined as constants in `src/main/plugins/runner.ts`, and kills the process when either is hit (enforced by `test/unit/pluginRunner.test.ts`, which a task will create).
11. The runner validates every stdout with `protocol/validate.mjs`. A timeout, a non-zero exit, a cap overrun, output that isn't JSON or output that breaks the schema yields an error result, which the slot or page shows as an error card. No partial output is drawn (enforced by `test/unit/pluginRunner.test.ts`, which a task will create).
12. `src/main/plugins/shellEnv.ts`, which a task will create, reads the login shell environment at most once per session: at launch when at least one plugin is enabled, or at the first enable later. It passes that environment to every plugin process. With no plugin enabled, it never spawns the shell (enforced by `test/unit/pluginShellEnv.test.ts`, which a task will create).
13. Plugins are called only at launch, on Refresh and when the user opens one of their pages. No timer, interval or file watcher triggers a call (enforced by `src/main/scan/__tests__/orchestrator.test.ts`, which advances fake timers with no Refresh and asserts that no plugin spawns, and by the import rule in `scripts/check-plugin-boundaries.mts`).
14. Launch and Refresh calls run in the git pool of `src/main/scan/pool.ts` under the ADR-0003 clause 6 limit. Page-open calls run when the page opens. A view declared with `statusOnRefresh: false` is never called at launch or on Refresh (enforced by `src/main/scan/__tests__/orchestrator.test.ts`).
15. The last `statusOnRefresh: false` result and its time are kept in main-process memory for the session, keyed by plugin path, view id and repo realpath. They are never written to disk.
16. With no plugin enabled, no plugin process and no shell-environment process is spawned, and no plugin slot, page or nav entry renders. The only exceptions are the one `describe` that clause 5 runs after the user confirms the full-rights warning while adding a bare executable, and the `repo.card` slot that ADR-0049 clause 10 keeps for a plugin a hash change disabled, until the next launch (enforced by `e2e/readonly-offline.spec.ts` and `e2e/layoutShift.spec.ts` running with default settings).
17. Test files: the task that creates `src/main/plugins/registry.ts` also creates `test/unit/pluginRegistry.test.ts`, the task that creates `src/main/plugins/runner.ts` also creates `test/unit/pluginRunner.test.ts`, and the task that creates `src/main/plugins/shellEnv.ts` also creates `test/unit/pluginShellEnv.test.ts`. None of these tasks is done until its test file runs in `pnpm test` (enforced by `pnpm test`).
18. Trust: an approved plugin at its approved hashes, and the user's login shell, are trusted to run with the user's rights. Everything else from a plugin is hostile: an unapproved manifest, any `dashboard-plugin.json` inside a scanned repo, and all stdout and stderr, which may echo hostile repo content. Output reaches the renderer only after schema validation, and stderr only as capped plain text in the error card.

## Consequences
Plugins can't arrive with a repo or change silently after review. A broken plugin degrades to one error card, and users without plugins pay nothing. Users must add every plugin by hand, and an update to a plugin's files disables it until they review it again. Slow views show nothing after launch until their page is opened. A new plugin call site means editing the boundary check's import allowlist.
