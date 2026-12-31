---
status: accepted
date: 2026-12-25
applies-to: [protocol/**, src/main/plugins/**, test/unit/protocolSchemas.test.ts, test/unit/pluginCheck.test.ts]
relations:
  - kind: amends
    adr: ADR-0058
    clauses: [3]
  - kind: amends
    adr: ADR-0049
    clauses: [11]
  - kind: amends
    adr: ADR-0055
    clauses: [4, 5]
  - kind: related-to
    adr: ADR-0062
  - kind: amended-by
    adr: ADR-0066
    clauses: [3, 4, 8]
  - kind: related-to
    adr: ADR-0067
    clauses: [9]
  - kind: related-to
    adr: ADR-0072
  - kind: related-to
    adr: ADR-0073
---

# Protocol version 1 gains page actions, preset-input run targets, done next steps and select defaults as additive changes, with preset input checked against the approved describe

## Context
R-145 to R-149, R-103 and feedback items 1 to 4 add four parts to protocol version 1. A version 1 plugin that uses none of them must pass validation and work unchanged. ADR-0046 clause 8 bumps the version only for a change that breaks a valid fixture or removes a field, so these additions stay in version 1. R-103 lists the valid action targets. ADR-0049 clause 11, as ADR-0058 clause 3 amends it, allows only a page or a bare run id on a `repo.card` action, and only on the card. A preset-input target `{ "run": id, "input": {...} }` must be checked against the named action's declared inputs. A status or `done` schema cannot see those inputs on its own, so the check needs the approved `describe`. The preset input is plugin output and is hostile. If it reached `--input` without that check, a plugin could slip undeclared fields or wrongly typed values past the user. A select `default` that is not one of its options would leave the form holding a value the user cannot pick. R-166 and R-167 need the example plugin to cover each addition offline, without real load.

## Decision
1. The additions stay in protocol version 1. `protocol/version.json` still lists 0 and 1, no version 2 is added, and every existing version 1 valid fixture under `protocol/fixtures/v1/valid/` still passes (enforced by `test/unit/protocolSchemas.test.ts`).
2. The schemas under `protocol/schemas/v1/` allow at most 8 actions on a `repo.page` or `nav.page` status and keep the limit of 2 on a `repo.card` status. They allow at most 3 next-step actions on a `done` event. Each limit is a `maxItems` in the schema and appears nowhere in app code (enforced by `test/unit/protocolSchemas.test.ts`, with invalid fixtures holding 9 page actions, 3 card actions and 4 next steps).
3. An action in a `repo.card` status, a page status or a `done` event's next steps has one of three targets: `{ "page": id }`, `{ "run": id }` or `{ "run": id, "input": {...} }`. Any other shape fails validation. A version 0 plugin may use only a page target (enforced by `test/unit/protocolSchemas.test.ts`, with one invalid fixture per other shape).
4. `protocol/validate.mjs` checks every `run` target against the plugin's approved `describe`. The id must name a declared action whose scope fits the place the target appears. A `repo.card` or `repo.page` target and a repo job's next steps need repo scope. A `nav.page` target and a no-repo job's next steps need no-repo scope (enforced by `test/unit/protocolSchemas.test.ts` and `test/unit/pluginRunner.test.ts`).
5. `protocol/validate.mjs` checks a preset `input` against the named action's declared input fields. An undeclared field, a value whose type differs from its field, and a `select` value outside its options all fail validation. The whole output is then an error result, as ADR-0047 clause 11 says (enforced by `test/unit/protocolSchemas.test.ts` with one invalid fixture per case).
6. A `select` field's `default` must be one of its options, or the `describe` fails validation (enforced by `test/unit/protocolSchemas.test.ts` with an invalid fixture under `protocol/fixtures/v1/invalid/`).
7. Each addition has a valid and an invalid fixture under `protocol/fixtures/v1/`, its own section in `protocol/SPEC.md`, and an entry in the `protocol/SPEC.md` changelog stating that version 1 plugins without it are unaffected (fixtures enforced by `test/unit/protocolSchemas.test.ts`; a reviewer judges the prose).
8. Identifiers: a preset input was checked against the `describe` the plugin held when it returned that output. Before spawning `run`, `src/main/plugins/pluginIpc.ts` checks the action id and the preset input again, against the latest validated `describe`. An action that is no longer declared, or an input that no longer fits its fields, returns `STALE` and spawns nothing (enforced by `test/unit/pluginJobs.test.ts`).
9. Trust: preset input is hostile plugin output. Only an input that passed the clause 5 check is merged with the user's form values. The merged values reach the plugin only as one `--input` argv element holding `JSON.stringify` of them, as ADR-0057 clause 17 says, and the dialog shows them as text (enforced by `test/unit/pluginJobs.test.ts`).
10. The example plugin under `protocol/examples/example-plugin/` declares a repo page with more than 2 actions, a `run` target with preset input, a `done` event with next steps and a `select` field with a default (enforced by `test/unit/pluginCheck.test.ts`, asserting coverage of each).
11. The e2e cases for these additions drive the app only with page clicks. They emulate time only through the example plugin's time scale or state file and never with real CPU, disk or network load. They never use flow-engine or dev-env.

## Consequences
Plugins can offer one button per finding or task, and next steps after a job, without a protocol bump, and old version 1 plugins keep validating. Validation of a status or `done` output now depends on the approved `describe`, so `protocol/validate.mjs` and `protocol/plugin-check` must pass it in, and a describe change can make a cached page's buttons return `STALE`. Every further addition needs its own fixtures, SPEC section and changelog entry.
