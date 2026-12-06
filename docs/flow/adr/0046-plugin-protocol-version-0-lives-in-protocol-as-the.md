# ADR-0046: Plugin protocol version 0 lives in protocol/ as the only source of its schemas, and the app and plugin-check validate with the same files

Date: 2026-12-05
Applies to: protocol/**, src/main/plugins/**

## Status
Accepted

## Relations
- Related to [ADR-0047](0047-plugins-are-added-only-by-hand-start-disabled-run-.md)
- Related to [ADR-0049](0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md)
- Amended by [ADR-0055](0055-protocol-version-1-lives-in-protocol-beside-an-unc.md) clauses 1, 2, 7, 9

## Context
R-87 to R-90 and R-112 (feedback items 1, 2 and 11) add a public plugin protocol with its own version number. Plugin authors pin `protocol/plugin-check` in their own tests, so it must depend only on the schema files. Without a decision, a contributor could copy a schema into `src/`, or validate in the app with a library that reads a schema differently from plugin-check. A plugin could then pass `plugin-check` and still fail in the app, or the other way round. A breaking schema change could also ship without a protocol version bump.

## Decision
1. The protocol version is defined once, in `protocol/version.json`, which a task will create. It is independent of the app version in `package.json`, and phase 1 ships version 0.
2. `protocol/` holds the prose spec in `protocol/SPEC.md`, one JSON Schema per verb (`describe`, `status`) and one per view primitive under `protocol/schemas/`, and a valid and an invalid example output for each schema under `protocol/fixtures/valid/` and `protocol/fixtures/invalid/`. A task will create all of these.
3. Every schema has at least one valid and one invalid fixture. Every valid fixture passes its schema and every invalid fixture fails it (enforced by `test/unit/protocolSchemas.test.ts`, which a task will create).
4. Validation code lives only in `protocol/validate.mjs`, which a task will create, and uses only Node built-ins. `protocol/plugin-check`, which a task will create, and the app's plugin runner both call it, so the app and plugin authors run the same checker on the same schemas.
5. `protocol/plugin-check` and `protocol/validate.mjs` import only Node built-in modules and files under `protocol/`, and no package from `package.json` (enforced by `scripts/check-plugin-boundaries.mts`, which a task will add, reading the parsed imports and run as `pnpm run lint:plugins` from the `test` script).
6. No file under `src/` contains a copy of a schema. The app loads schemas only from `protocol/schemas/`, which `scripts/build.mts` bundles at build time (enforced by `scripts/check-plugin-boundaries.mts`, which a task will add).
7. `protocol/plugin-check <command>` runs `describe`, then `status --view <id>` for every declared view. It validates each output, prints each mismatch, and exits non-zero on any mismatch or failed run (enforced by `test/unit/pluginCheck.test.ts`, which a task will create, running it against the example plugin and against each invalid fixture).
8. A change that makes a previously valid fixture invalid, or that removes a field, bumps the version in `protocol/version.json` and adds a note to `protocol/SPEC.md`. A reviewer judges whether a change breaks compatibility.
9. `protocol/examples/` holds one example plugin, which a task will create. It uses every phase 1 view primitive and every contribution point, and depends on nothing outside `protocol/` and Node built-ins (enforced by `test/unit/pluginCheck.test.ts`, which a task will create, asserting that the example covers every primitive and contribution schema).
10. The app's e2e tests run against the example plugin only, and never against flow-engine or dev-env (enforced by `pnpm run test:e2e`).
11. Test files: the task that creates the schemas and fixtures also creates `test/unit/protocolSchemas.test.ts`, and the task that creates `protocol/plugin-check` also creates `test/unit/pluginCheck.test.ts` and adds `lint:plugins` to the `test` script in `package.json`. Neither task is done until its test file runs in `pnpm test` (enforced by `pnpm test`).

## Consequences
Plugin authors and the app can't drift apart, and a schema change shows up in the app's own tests. The validator has to be hand-written with Node built-ins, so the schemas can use only the JSON Schema keywords `protocol/validate.mjs` supports, and adding a keyword means extending that file.
