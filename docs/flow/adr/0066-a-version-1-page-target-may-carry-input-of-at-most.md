---
status: proposed
date: 2026-12-30
applies-to: [protocol/**, src/main/plugins/**, test/unit/protocolSchemas.test.ts, test/unit/pluginRunner.test.ts]
relations:
  - kind: amends
    adr: ADR-0061
    clauses: [3, 4, 8]
  - kind: related-to
    adr: ADR-0049
    clauses: [14]
  - kind: related-to
    adr: ADR-0058
    clauses: [3]
  - kind: related-to
    adr: ADR-0067
  - kind: related-to
    adr: ADR-0068
  - kind: related-to
    adr: ADR-0069
---

# A version 1 page target may carry input of at most 8 declared string keys, which main checks against the page's declared inputs before spawning

## Context
R-168 adds `{ "page": id, "input": {...} }` to protocol version 1, and reworded R-103 lets a `repo.card` action, a page status action or a `done` next step use it. R-170 lets a page declare the input keys it takes, such as `inputs: ["task"]`. Main must refuse undeclared keys and over-limit values before spawning, as it does for run input under ADR-0061 clause 8. R-170 and owner answer 5 also require main to call a page opened with some, all or none of its declared keys. ADR-0061 clause 3 lists exactly three target shapes, so without a new decision a contributor would either reject the new shape or accept it without limits. Without limits, hostile plugin output could push arbitrary keys and unbounded strings into a later `status` call. A version 1 plugin that doesn't use page input must keep passing validation and working unchanged.

## Decision
1. The addition stays in protocol version 1. `protocol/version.json` still lists 0 and 1, and every existing valid fixture under `protocol/fixtures/v1/valid/` still passes (enforced by `test/unit/protocolSchemas.test.ts`).
2. An action in a `repo.card` status, a page status or a `done` event's next steps has one of four targets: `{ "page": id }`, `{ "page": id, "input": {...} }`, `{ "run": id }` or `{ "run": id, "input": {...} }`. Any other shape fails validation (enforced by `test/unit/protocolSchemas.test.ts`, with one invalid fixture per other shape). This replaces the list in ADR-0061 clause 3.
3. A version 0 plugin may use only `{ "page": id }`. A page target with `input` in a version 0 plugin fails validation (enforced by `test/unit/protocolSchemas.test.ts`, with an invalid fixture under `protocol/fixtures/invalid/`).
4. A page target's `input` has at most 8 keys. Each key matches the protocol's id pattern, and each value is a string of at most 200 characters. These limits are `maxProperties`, `propertyNames` and `maxLength` in the schemas under `protocol/schemas/v1/` and appear nowhere in app code (enforced by `test/unit/protocolSchemas.test.ts`, with invalid fixtures holding 9 keys, a key outside the id pattern, a non-string value and a 201-character value).
5. A version 1 page's entry in `describe` may carry `inputs`, an array of keys matching the id pattern. A page without `inputs` declares none (enforced by `test/unit/protocolSchemas.test.ts`, with a valid fixture with `inputs` and an invalid one with a malformed key).
6. `protocol/validate.mjs` checks every page target with `input` against the plugin's approved `describe`. The page id must be declared, every key must be in that page's `inputs`, and the page's kind must fit the place the target appears, as ADR-0061 clause 4 requires for `run` targets. An undeclared key makes the whole output an error result, as ADR-0047 clause 11 says (enforced by `test/unit/protocolSchemas.test.ts` and `test/unit/pluginRunner.test.ts`).
7. Main calls a page opened with some, all or none of its declared keys. A missing declared key is never a refusal, and the app draws no placeholder for it, leaving the plugin to decide what to draw (enforced by `test/unit/pluginRunner.test.ts`).
8. Identifiers: a page input was checked against the `describe` the plugin held when it returned the target. Before spawning `status`, `src/main/plugins/pluginIpc.ts` checks the plugin path, page id, repo realpath and every input key and value again, against the stored plugins, the latest validated `describe` and the latest scan. A key the page no longer declares, a value past the clause 4 limits, or a page, plugin or repo that no longer matches returns `STALE` and spawns nothing (enforced by `test/unit/pluginRunner.test.ts`).
9. Trust: page input and the declared `inputs` are hostile plugin output. Input reaches the plugin only after the clause 8 check, and reaches the user only as text.
10. The addition has valid and invalid fixtures under `protocol/fixtures/v1/`, its own section in `protocol/SPEC.md`, and a `protocol/SPEC.md` changelog entry stating that version 1 plugins without it are unaffected (fixtures enforced by `test/unit/protocolSchemas.test.ts`; a reviewer judges the prose).

## Consequences
A plugin can link straight to a page about one item, such as a task's walkthrough, without a job. The schema owns every limit, so the app and `plugin-check` agree on them. Main now re-checks page opens against declared inputs, which adds one more `STALE` path for the UI to handle. Any later change to the target shapes must amend clause 2 rather than ADR-0061 clause 3.
