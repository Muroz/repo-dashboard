---
status: accepted
date: 2026-12-06
applies-to: [protocol/**, src/main/plugins/**, test/unit/protocolSchemas.test.ts, test/unit/pluginCheck.test.ts, test/unit/pluginRunner.test.ts, e2e/pluginJobs.spec.ts]
relations:
  - kind: amends
    adr: ADR-0046
    clauses: [1, 2, 7, 9]
  - kind: related-to
    adr: ADR-0057
  - kind: related-to
    adr: ADR-0058
  - kind: amended-by
    adr: ADR-0061
    clauses: [4, 5]
  - kind: amended-by
    adr: ADR-0067
    clauses: [5, 7]
  - kind: related-to
    adr: ADR-0072
---

# Protocol version 1 lives in protocol/ beside an unchanged version 0, and each plugin is validated only against the schemas of the version it declares

## Context
R-121 and R-122 add protocol version 1 (verbs `run`, `events`, `cancel`, `answer`, `message`; primitives `decision`, `progress`, `thread`; the `{ "run": "<action id>" }` target; actions in `describe`, R-123) while every version 0 plugin must keep working exactly as today (R-122, R-144). ADR-0046 clause 1 says phase 1 ships version 0, and clause 2 lists only the version 0 verbs and primitives. Feedback item 1 asks for an amendment so both versions sit side by side. R-140 extends `plugin-check` with a job check, and R-141 extends the example plugin with an offline sample job. Without a decision, three things go wrong. Version 1 files could be edited into the version 0 schemas, so a version 0 plugin would start accepting `run` targets or job verbs. Validation could pick the wrong schema set. And a plugin approved as version 0 could start declaring version 1, gaining background processes that the review screen (R-92) never showed.

## Decision
1. `protocol/version.json` lists the supported protocol versions, 0 and 1. A plugin that declares any other version is refused when it is added and returns `NEEDS_REVIEW` at any later call (enforced by `test/unit/pluginRegistry.test.ts`).
2. The version 0 schemas stay at their current paths under `protocol/schemas/` and `protocol/schemas/primitives/`, and their fixtures stay under `protocol/fixtures/valid/` and `protocol/fixtures/invalid/`. Every version 0 valid fixture still passes and every version 0 invalid fixture still fails, including one invalid fixture with a `run` target and one with each job verb's output (enforced by `test/unit/protocolSchemas.test.ts`).
3. Version 1 schemas live under `protocol/schemas/v1/`, with one schema per verb (`describe`, `status`, `run`, `events`, `cancel`, `answer`, `message`) and one per new primitive (`decision`, `progress`, `thread`). They may `$ref` version 0 files but never change them. Their fixtures live under `protocol/fixtures/v1/valid/` and `protocol/fixtures/v1/invalid/`. A task will create all of these.
4. Every version 1 schema has at least one valid and one invalid fixture. The invalid set includes an action missing its id, label or scope, a thread message whose body holds another thread, and a `repo.card` target other than `page` or `run` (enforced by `test/unit/protocolSchemas.test.ts`).
5. `protocol/SPEC.md` has one section for each new verb, primitive and action target, and a changelog section that records the addition of version 1 and the version 0 compatibility promise. A reviewer judges the prose.
6. `protocol/validate.mjs` takes the protocol version as an argument and validates only against that version's schema set. The runner passes the version that the plugin's approved `describe` declared, never a default and never the newest version (enforced by `test/unit/pluginRunner.test.ts`).
7. A version 0 plugin is called only with the version 0 verbs (`describe`, `status`). The app never sends it `run`, `events`, `cancel`, `answer` or `message` (enforced by `test/unit/pluginRunner.test.ts`).
8. For a version 1 plugin, `protocol/plugin-check` runs the ADR-0046 clause 7 checks first. It then runs the action the plugin marks as its sample, follows `events` until a `decision` or `done` event, answers a decision with its first option, validates every output against the version 1 schemas, and exits non-zero on any mismatch or failed run (enforced by `test/unit/pluginCheck.test.ts`, run against the example plugin and the version 1 invalid fixtures).
9. The example plugin under `protocol/examples/example-plugin/` declares version 1. It covers every version 0 and version 1 primitive and contribution point, and has an offline sample job with progress, log lines, one decision and a thread. It still depends on nothing outside `protocol/` and Node built-ins (enforced by `test/unit/pluginCheck.test.ts` and `pnpm run lint:plugins`).
10. The e2e tests drive the example plugin's sample job through a decision and through a cancel, with networking blocked, in `e2e/pluginJobs.spec.ts`, which a task will create. They never use flow-engine or dev-env. The existing cases in `e2e/readonly-offline.spec.ts` and `e2e/layoutShift.spec.ts` stay unchanged (enforced by `pnpm run test:e2e`).
11. Identifiers: the app stores the protocol version that the `describe` confirmed on the review screen declared. A later `describe` that declares a different version stores `enabled: false`, runs nothing more and returns `NEEDS_REVIEW`, so a plugin approved as version 0 never gains version 1 behaviour without a new review (enforced by `test/unit/pluginRunner.test.ts`).
12. Trust: the schema files, `protocol/validate.mjs` and `protocol/plugin-check` are trusted app code. The declared version, like everything else a plugin prints, is hostile. It only selects one of the supported schema sets, and an unsupported value is refused.

## Consequences
Version 0 plugins and their fixtures stay valid without any change, and plugin authors get one checker for both versions. Version 1 is free to add verbs, primitives and fields. Contributors now maintain two schema trees and two fixture trees. Every new version 1 schema needs fixtures and a SPEC section. A plugin that moves from version 0 to version 1 has to go through review again.
