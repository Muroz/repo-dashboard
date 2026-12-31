---
status: accepted
date: 2026-12-30
applies-to: [src/main/plugins/runner.ts, protocol/SPEC.md, protocol/plugin-check, test/unit/pluginRunner.test.ts, test/unit/pluginCheck.test.ts]
relations:
  - kind: amends
    adr: ADR-0055
    clauses: [5, 7]
  - kind: related-to
    adr: ADR-0047
    clauses: [10]
  - kind: related-to
    adr: ADR-0061
    clauses: [9]
  - kind: related-to
    adr: ADR-0066
---

# Accepted page input reaches a version 1 plugin's status call as one --input argv element holding JSON, and no --input is passed when there is none

## Context
R-171 and reworded R-89 extend the `status` verb to `status --view <id> [--repo <realpath>] [--input <json>]` for version 1 only. ADR-0055 clause 7 limits version 0 plugins to the version 0 verbs. ADR-0047 clause 10 makes the runner spawn with an argv array and `shell: false`. ADR-0061 clause 9 sets the same one-element JSON form for `run` input. Without a decision, a contributor could split input into several flags, pass an empty `--input {}`, or send `--input` to a version 0 plugin that never expects it. Each of these breaks the spec or the version 0 compatibility promise.

## Decision
1. `src/main/plugins/runner.ts` passes accepted page input to `status` as exactly two argv elements, `--input` and `JSON.stringify` of the input object, after `--view` and any `--repo` (enforced by `test/unit/pluginRunner.test.ts`).
2. A page opened with no input, or with an empty input object, gets no `--input` argument at all (enforced by `test/unit/pluginRunner.test.ts`).
3. A version 0 plugin's `status` call never receives `--input` (enforced by `test/unit/pluginRunner.test.ts`). This adds to ADR-0055 clause 7.
4. Only input that passed the ADR-0066 clause 8 check reaches the runner. The runner never builds input from renderer strings itself (enforced by `test/unit/pluginRunner.test.ts`).
5. `protocol/SPEC.md` documents `--input` in the `status` verb section and records it in the changelog as a version 1 addition that plugins not declaring page `inputs` never receive. A reviewer judges the prose.
6. For a version 1 plugin whose page declares `inputs`, `protocol/plugin-check` runs that page's `status` once without `--input` and once with an input holding every declared key, and validates both outputs (enforced by `test/unit/pluginCheck.test.ts`).
7. Trust: the input values started as hostile plugin output and are passed only as data inside one argv element, never through a shell, environment variable or file (enforced by `test/unit/pluginRunner.test.ts`, with a value holding shell metacharacters).

## Consequences
Plugins parse one JSON argument for both `run` and `status` input, so one parser serves both verbs. A version 1 plugin that ignores input sees the same argv as before. A future need for typed or nested input must change the spec and this ADR, because the argument holds only the flat string map of ADR-0066.
