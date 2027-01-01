# Repo Dashboard plugin protocol

This is the protocol between Repo Dashboard and its plugins, in version 0 and in [version 1](#version-1). `protocol/version.json` lists the supported versions in `supported`, and no other file defines them. The protocol version is separate from the app version in `package.json` ([ADR-0046](../docs/flow/adr/0046-plugin-protocol-version-0-lives-in-protocol-as-the.md)).

A plugin is any executable that answers two verbs, `describe` and `status`, as a short-lived process that prints one JSON value. A plugin returns data, never UI. The app draws that data with its own components ([ADR-0049](../docs/flow/adr/0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md)).

The JSON Schemas in `schemas/` are the contract. Where this prose and a schema disagree, the schema wins. `validate.mjs` is the protocol's shared validator. It checks output against the schemas, and runs the [cross-describe checks](#cross-describe-checks) that no schema can express. ADR-0046 clause 4 makes it the one validator for both the app and `plugin-check`, the command that plugin authors run to test a plugin against the protocol.

## Files

| Path | What it holds |
| --- | --- |
| `version.json` | The supported protocol versions, `0` and `1`. |
| `schemas/describe.schema.json` | The output of `describe`. |
| `schemas/status.schema.json` | The output of `status`. |
| `schemas/manifest.schema.json` | The `dashboard-plugin.json` file of a folder plugin. |
| `schemas/primitives/*.schema.json` | One schema per view primitive. |
| `fixtures/valid/`, `fixtures/invalid/` | Example outputs that must pass or fail their schema. |
| `schemas/v1/*.schema.json` | The version 1 files. See [Version 1](#version-1). |
| `fixtures/v1/valid/`, `fixtures/v1/invalid/` | Example version 1 outputs that must pass or fail their schema, and `targets.*.json` inputs for `actionTargetErrors`. See [Cross-describe checks](#cross-describe-checks). |
| `validate.mjs` | The shared validator. It imports only Node built-ins. |

A fixture file is named `<schema>.<case>.json`. For example, `fixtures/invalid/badge.tone.json` is a badge with a tone the schema doesn't allow. `test/unit/protocolSchemas.test.ts` checks that every schema has at least one valid and one invalid fixture, that each valid fixture passes and that each invalid fixture fails.

## Verbs

The app starts the plugin with an argv array and no shell, so arguments reach the plugin exactly as listed here ([ADR-0047](../docs/flow/adr/0047-plugins-are-added-only-by-hand-start-disabled-run-.md) clause 10).

### `describe`

```
<command> describe
```

Prints what the plugin is and where it appears: its id, name, version, protocol version, contributions, settings fields and capabilities. The output must match `describe.schema.json`. See [Describe output](#describe-output).

### `status`

```
<command> status --view <view-id>
<command> status --view <view-id> --repo <realpath>
```

Prints the primitives and actions for one view. `<view-id>` is the `view` of one of the plugin's own contributions. The app adds `--repo` for a view shown for one repo, with the repo's real path from the latest scan as a single argument. The output must match `status.schema.json`. See [Status output](#status-output).

A version 1 page that declares [`inputs`](#page-inputs-in-describe) may also get `--input`:

```
<command> status --view <view-id> [--repo <realpath>] --input <json>
```

`<json>` is one argv element holding `JSON.stringify` of an object of strings, such as `{"task":"t-1"}`. It comes after `--view` and any `--repo` ([ADR-0067](../docs/flow/adr/0067-accepted-page-input-reaches-a-version-1-plugin-s-s.md) clause 1). The app sends it when the user opens the page from a [page target with input](#page-target-with-input), and only after main has checked every key and value against your latest `describe` ([ADR-0066](../docs/flow/adr/0066-a-version-1-page-target-may-carry-input-of-at-most.md) clause 8). These rules apply:

- **Only declared pages.** A page without `inputs`, a version 0 plugin and every other view never get `--input` ([ADR-0067](../docs/flow/adr/0067-accepted-page-input-reaches-a-version-1-plugin-s-s.md) clause 3).
- **No empty input.** A page opened with no input, or with an empty object, gets no `--input` at all (ADR-0067 clause 2).
- **Some keys may be missing.** The object holds some, all or none of the declared keys. The app draws nothing in place of a missing key, so your `status` decides what to show, such as a note that nothing is selected (ADR-0066 clause 7).
- **Data only.** Parse the value with a JSON parser and treat each string as text. The app passes it only as one argv element, never through a shell, an environment variable or a file (ADR-0067 clause 7).

`plugin-check` runs each page that declares `inputs` twice: once without `--input`, and once with an object that maps every declared key to `"sample"`. It validates both outputs (ADR-0067 clause 6).

## Exit code and output

- **Success.** The plugin exits with code 0 and prints exactly one JSON value on stdout, which matches the verb's schema.
- **Failure.** A non-zero exit code is an error, and so is stdout that isn't JSON or JSON that fails the schema. The app then draws an error card in place of the view and draws none of the output.
- **Limits.** The app kills a run that takes more than 10 seconds, or that prints more than 1,048,576 bytes on stdout and stderr combined, and treats it as an error ([ADR-0047](../docs/flow/adr/0047-plugins-are-added-only-by-hand-start-disabled-run-.md) clause 10).
- **stderr.** Free text for people. The app shows at most 4096 characters of it, as plain text in the error card.

Treat every run as independent. The app never calls `describe` or `status` on a timer. It calls them only at launch, on Refresh and when you open one of the plugin's pages ([ADR-0047](../docs/flow/adr/0047-plugins-are-added-only-by-hand-start-disabled-run-.md) clause 13). Only version 1's [`events`](#events) runs on a timer, for a job you started while it runs ([ADR-0057](../docs/flow/adr/0057-job-calls-go-through-the-one-runner-in-their-own-s.md) clause 7).

## Describe output

| Field | Type | Rule |
| --- | --- | --- |
| `id` | string | Matches `^[a-z0-9][a-z0-9-]*$`, at most 64 characters. |
| `name` | string | Not empty. |
| `version` | string | The plugin's own version. Not empty. |
| `protocolVersion` | number | Exactly `0`. |
| `contributions` | array | See [Contributions](#contributions). May be empty. |
| `settingsFields` | array | See [Settings fields](#settings-fields). May be empty. |
| `capabilities` | object | See [Capabilities](#capabilities). |

All seven fields are required. Other top-level keys pass the schema and carry no meaning in version 0.

### Contributions

A contribution is one place in the app where the plugin appears. Each has these fields, and no others:

- **`kind`** (required): one of the four kinds below.
- **`id`** (required): unique among the plugin's contributions, matching `^[a-z0-9][a-z0-9-]*$`, at most 64 characters. An action opens a page by this id.
- **`title`** (required): the text the app shows for the contribution.
- **`view`**: the view id the app passes to `status --view`. Same pattern as `id`, so it can never start with `-` and be read as an option.
- **`statusOnRefresh`**: a boolean. See [statusOnRefresh](#statusonrefresh).
- **`when`**: an object with a `files` list. See [when](#when).

The four kinds:

| Kind | Where it appears |
| --- | --- |
| `repo.card` | A fixed-height slot on each repo card. It shows the first badge and at most two actions of the view's status. |
| `repo.page` | A full page for one repo, opened from its card. |
| `nav.page` | A top-level page in the app's navigation, with a toolbar. |
| `settings.section` | A section in Settings that draws the plugin's settings fields. |

The `repo.card` slot keeps the same height whatever the plugin returns, including errors and loading ([ADR-0049](../docs/flow/adr/0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md) clause 9).

### when

`when.files` lists file or folder names, such as `.flows.yaml` or `package.json`. The contribution shows only on repos whose top folder holds at least one of them. The list needs at least one entry.

Each entry is a bare name that matches `^[^/]+$`, so it holds no `/`. The app compares the entries only with the names that the scanner's `fs.readdir` returns for the repo's top folder. It never opens or reads a file to apply `when` ([ADR-0049](../docs/flow/adr/0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md) clause 13).

A contribution with no `when` applies to every repo.

### statusOnRefresh

By default the app calls `status` for a view at launch and on Refresh. A contribution with `statusOnRefresh: false` is never called then. The app calls it only when you open its page, and keeps the last result in memory for the rest of the session ([ADR-0047](../docs/flow/adr/0047-plugins-are-added-only-by-hand-start-disabled-run-.md) clauses 14 and 15). Use it for slow views.

### Settings fields

Each settings field has these fields, and no others:

- **`id`** (required): unique among the plugin's settings fields, matching `^[a-z0-9][a-z0-9-]*$`, at most 64 characters.
- **`label`** (required): the text next to the input. Not empty.
- **`type`** (required): exactly one of `text`, `boolean`, `number` and `select`.
- **`description`**: help text under the input.
- **`options`**: the choices for a `select` field, at least one string. Required on a `select` field and not allowed on any other type.

The app draws the fields only for a plugin whose `contributions` include a `settings.section`. Without one, the plugin declares no settings, whatever `settingsFields` holds.

Version 0 has no secret field type. The app stores field values in its plain settings file, so a plugin that needs a credential must keep it itself ([ADR-0049](../docs/flow/adr/0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md) clause 12).

### Reading settings values

A plugin receives its declared settings values as JSON in the `DASHBOARD_PLUGIN_SETTINGS` environment variable. The app sets it on every run, for both verbs.

- **Shape.** One JSON object keyed by field id. A `text` or `select` value is a string, a `boolean` value is `true` or `false` and a `number` value is a number.
- **Only declared fields.** The object holds only ids that the plugin's latest valid `describe` declares in its `settingsFields`, alongside a `settings.section` contribution. When your plugin drops a field, the app keeps the user's stored value but leaves it out of the variable. It also leaves out a value that no longer fits its field, such as a string after a field changes to `boolean`, or a select value that is no longer an option.
- **Empty when there are none.** The variable is `{}` when the plugin declares no fields, the user has saved no values, or the app has no `describe` from the plugin yet in this session. The `describe` run that the review screen starts always gets `{}`.
- **No secrets.** Version 0 has no secret field type. Every value comes from the app's plain settings file, so don't ask users to enter a credential in a settings field.

If the environment the app starts plugins with already has `DASHBOARD_PLUGIN_SETTINGS`, the app replaces it, so the plugin sees only the value the app set. Read it like this:

```js
const settings = JSON.parse(process.env.DASHBOARD_PLUGIN_SETTINGS ?? '{}');
```

### Capabilities

`capabilities` requires three booleans, and allows no other keys: `writesFiles`, `usesNetwork` and `runsCommandsInRepos`. The review screen shows them before you enable the plugin. The app can't enforce them, so they describe what the plugin claims to do.

## Status output

| Field | Type | Rule |
| --- | --- | --- |
| `protocolVersion` | number | Exactly `0`. Required. |
| `primitives` | array | Required. Each item matches exactly one primitive schema. May be empty. |
| `actions` | array | Optional. At most 2 items. |

No other top-level keys are allowed.

### Actions

Each action has a `label` (a non-empty string) and a `target`. In version 0 the target has exactly one key, `page`, which names the `id` of a `repo.page` or `nav.page` contribution from the same plugin's `describe`:

```json
{ "label": "Open flow", "target": { "page": "flow-detail" } }
```

Any other target fails the schema, such as `{"url": "https://example.com"}` or `{"command": "ls"}`. The schema checks only the shape. The app's plugin runner also checks that the page id exists in the plugin's latest `describe` ([ADR-0049](../docs/flow/adr/0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md) clause 11).

### Primitives

Every primitive has a `type` that names it. The app draws every string as plain text, never as HTML or markup, except the Markdown in a `document`. No primitive accepts keys beyond those listed here.

| `type` | Required | Optional | What the app draws |
| --- | --- | --- | --- |
| `badge` | `label`, `tone` | | A short label, at most 80 characters, in a status tone. |
| `stats` | `items` | `title` | Label and value pairs. Each item has a string `label` and a string or number `value`. At least one item. |
| `list` | `groups` | `title` | Groups of items. A group has `items` and an optional `title`. An item has a `title` and an optional `tone`, `detail` and `meta`. |
| `table` | `columns`, `rows` | `title` | `columns` is a list of heading strings, at least one. Each row is a list of string or number cells. Give one cell per column; the schema doesn't check the count. |
| `code` | `text` | `title`, `language` | Monospace text with a copy button. |
| `diff` | `text` | `title` | A unified diff, as one string. |
| `document` | `markdown` | `title` | Restricted Markdown. See below. |

A tone is one of `neutral`, `accent`, `success`, `warning` and `error`, the same status tones the app uses for its own badges.

The `document` primitive supports headings, paragraphs, lists, code blocks, tables, bold, italics, block quotes, links and `mermaid` code blocks. The app shows raw HTML as text and drops images. A link opens only if it uses `https:`, and only after you confirm the full URL. Mermaid diagrams render in strict mode, and a diagram that fails to parse shows as its source ([ADR-0049](../docs/flow/adr/0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md) clauses 4 to 8).

## Folder plugins and the manifest

A plugin is either a single executable or a folder that holds a `dashboard-plugin.json` manifest. The manifest holds every [describe field](#describe-output) plus `command`, the path of the executable to run. `command` is relative to the folder, so it must not start with `/`. It must resolve to a file inside the folder, or the app refuses the plugin ([ADR-0047](../docs/flow/adr/0047-plugins-are-added-only-by-hand-start-disabled-run-.md) clause 4).

```json
{
  "id": "flows",
  "name": "Flows",
  "version": "1.2.0",
  "protocolVersion": 0,
  "command": "bin/flows-plugin",
  "contributions": [{ "kind": "repo.card", "id": "flow-badge", "title": "Flow", "view": "summary" }],
  "settingsFields": [],
  "capabilities": { "writesFiles": false, "usesNetwork": true, "runsCommandsInRepos": false }
}
```

The app reads the manifest as data and validates it against `manifest.schema.json` before it shows the review screen. It never acts on a `dashboard-plugin.json` that a scanned repo happens to contain.

### What the approval hashes cover

When you approve a plugin, the app stores a SHA-256 hash of two files only: the command file and, for a folder plugin, `dashboard-plugin.json`. Before each run the app hashes both again. On a mismatch it disables the plugin and runs nothing until you review it again ([ADR-0047](../docs/flow/adr/0047-plugins-are-added-only-by-hand-start-disabled-run-.md) clause 7).

The app starts the plugin by its path. The plugin loads any other file it needs, such as a script or library beside the command, by its own path. The hashes don't cover those files.

The hashes catch a file that changed between one review and the next. They don't catch a program on your machine that swaps a file between the app's check and the spawn. The app doesn't sandbox a plugin: the plugin runs with your full rights ([ADR-0048](../docs/flow/adr/0048-the-network-and-read-only-lockdowns-bind-the-app-s.md) clause 5).

## Version 1

Version 1 adds actions, which start long-running jobs, and three primitives that show a job: `decision`, `progress` and `thread`. Version 0 stays as it is, and the version 0 files keep their paths ([ADR-0055](../docs/flow/adr/0055-protocol-version-1-lives-in-protocol-beside-an-unc.md)).

The version 1 schema set is every version 0 file, with each file in `schemas/v1/` taking the place of the version 0 file of the same name. So in version 1, `describe.schema.json`, `status.schema.json` and `list.schema.json` are the files in `schemas/v1/`, the six other version 0 primitives are unchanged, and `manifest.schema.json` checks a manifest against the version 1 describe. The set also holds the version 0 describe and list under the names `v0/describe.schema.json` and `v0/list.schema.json`. The version 1 describe and list take every version 0 field from them by `$ref`, and the card status uses the version 0 list. Fixture names follow the version 0 rule, under `fixtures/v1/`.

### Which version applies

Your `describe`, or a folder plugin's manifest, declares one version in `protocolVersion`. The app and `plugin-check` validate every output of the plugin against that version's schemas only ([ADR-0055](../docs/flow/adr/0055-protocol-version-1-lives-in-protocol-beside-an-unc.md) clause 6):

- **When you add a plugin.** A version that `version.json` doesn't list is refused, and the app stores nothing. For a folder plugin the manifest's version decides at once. An executable runs `describe` only after you confirm the full-rights warning, so the app refuses it then and removes the record the add made.
- **On approval.** The app stores the version that the reviewed `describe` declared.
- **Later calls.** When a `describe` declares any other version, the app disables the plugin, runs nothing more and shows it as needing review. A plugin approved as version 0 never gets version 1 behaviour without a new review (clause 11).

### Actions in describe

A version 1 `describe` holds every version 0 field, with `protocolVersion` exactly `1`, plus an optional `actions` array. An action is a job that the user can start. Each action has these fields, and no others:

- **`id`** (required): unique among the plugin's actions, matching `^[a-z0-9][a-z0-9-]*$`, at most 64 characters. An action may share an id with a contribution.
- **`label`** (required): the text of the action's button. Not empty.
- **`scope`** (required): `repo` for an action that runs on one repo, or `none` for one that runs without a repo.
- **`inputs`**: form fields the user fills in before the job starts. Each follows the [settings field](#settings-fields) rules, and ids are unique within the action. A `select` input may also take a [`default`](#select-defaults).
- **`confirm`**: text the app shows for confirmation before it starts the job.
- **`cancellable`**: `true` when the app may offer Cancel for a running job.
- **`acceptsText`**: `true` when the job takes typed replies. The reply box itself follows the `acceptsText` of the job's [thread](#thread).
- **`sample`**: `true` on the action that `plugin-check` runs to test the plugin's jobs ([ADR-0055](../docs/flow/adr/0055-protocol-version-1-lives-in-protocol-beside-an-unc.md) clause 8).

`fixtures/v1/valid/describe.actions.json` shows every field.

### The run target

In version 1, a `status` action's `target` holds `page`, as in version 0, or `run`. `{ "run": "<action id>" }` starts the action with that id. Both ids match `^[a-z0-9][a-z0-9-]*$`.

A target has exactly one of four shapes. Any other shape fails the schema ([ADR-0066](../docs/flow/adr/0066-a-version-1-page-target-may-carry-input-of-at-most.md) clause 2, which replaces the list in ADR-0061 clause 3):

| Shape | What it does |
| --- | --- |
| `{ "page": id }` | Opens the page. |
| `{ "page": id, "input": {...} }` | Opens the page with [page input](#page-target-with-input). |
| `{ "run": id }` | Starts the action. |
| `{ "run": id, "input": {...} }` | Starts the action with [preset input](#preset-input-on-a-run-target) values. |

So a target with both `page` and `run` fails, and so does one with neither, such as `{}` or `{ "input": {...} }`. A target with any other key fails too, such as `{ "url": "https://example.com" }` or `{ "page": "task", "input": {...}, "extra": "x" }`. These shapes apply wherever an action appears: a card status, a [page status](#page-actions) and a `done` event's [next steps](#next-steps-on-done). A [list item target](#list-item-targets) takes the same shapes. A card still shows at most two actions, and a page up to eight.

The schema checks only the shape. A `run` id must also name an action in the same plugin's `describe` whose scope fits the place the target appears. A `repo.card` or `repo.page` target needs `repo` scope, and a `nav.page` target needs `none` ([ADR-0061](../docs/flow/adr/0061-protocol-version-1-gains-page-actions-preset-input.md) clause 4). The [cross-describe checks](#cross-describe-checks) enforce this.

### Cross-describe checks

A schema checks one output on its own. Some rules compare an output with the plugin's `describe`. `validate.mjs` exports four functions for these rules. Each function assumes that its arguments already passed the version 1 schemas. `actionTargetErrors`, `listTargetErrors` and `describeErrors` return a list of messages, and an empty list means the output passes. `checkPageInput` returns `{ ok: true }` or `{ ok: false, reason }`.

The checks use two terms:

- **Approved file hashes**: the SHA-256 hashes of the command file and, for a folder plugin, of `dashboard-plugin.json`. The app stores them when you approve the plugin ([What the approval hashes cover](#what-the-approval-hashes-cover)).
- **Approved `describe`**: the `describe` that the checks compare against. In the app, it is the latest `describe` that passed validation while the plugin's files matched their approved file hashes ([ADR-0047](../docs/flow/adr/0047-plugins-are-added-only-by-hand-start-disabled-run-.md) clauses 7 and 8). In `plugin-check`, it is the `describe` output that `plugin-check` gets first in the same run.

`actionTargetErrors(describe, actions, place)` checks the `target` of each action in `actions`. Pass a status's `actions` array or a `done` event's `nextSteps` array. `place` says where the actions appear:

| Where the actions appear | `place` |
| --- | --- |
| A `repo.card` or `repo.page` status, or a repo job's next steps | `"repo"` |
| A `nav.page` status, or a no-repo job's next steps | `"none"` |

It returns one message for each target that the approved `describe` doesn't back. Each message starts with the target's JSON Pointer into `actions`, such as `/2/target`. A target is not backed when any of these holds:

- A `page` target names no `repo.page` or `nav.page` contribution.
- A `run` target names no declared action.
- A `run` target names an action whose `scope` differs from `place`.
- A preset `input` breaks a [preset input](#preset-input-on-a-run-target) rule.
- A `page` target with `input` fails `checkPageInput`.

`checkPageInput(describe, pageId, input, place)` checks one page target's `input` ([ADR-0066](../docs/flow/adr/0066-a-version-1-page-target-may-carry-input-of-at-most.md) clause 6). It fails when any of these holds:

- `pageId` names no `repo.page` or `nav.page` contribution.
- The page's kind doesn't fit `place`. A `"repo"` place needs a `repo.page`, and a `"none"` place needs a `nav.page`. A page target without `input` may open a page of either kind.
- `input` has more keys, or a value with more characters, than `schemas/v1/pageInput.schema.json` allows. The function reads both limits from that file.
- A key is not in the page's [`inputs`](#page-inputs-in-describe), or a value is not a string. A page without `inputs` takes no key.

Input with some, all or none of the declared keys passes. An optional fifth argument, `{ schema }`, takes a parsed `pageInput.schema.json` to read the limits from in place of the shipped file.

`listTargetErrors(describe, primitives, place)` checks the `target` of each [list item](#list-item-targets) in `primitives` with the same rules and `place` values as `actionTargetErrors` ([ADR-0068](../docs/flow/adr/0068-a-version-1-list-item-may-carry-an-action-target-o.md) clause 2). Pass a page status's `primitives` array or a thread message's `body`. It skips primitives other than `list` and items without `target`. Each message starts with the target's JSON Pointer into `primitives`, such as `/1/groups/0/items/2/target`.

`describeErrors(describe)` returns one message for each `select` action input whose `default` is not one of its `options` ([Select defaults](#select-defaults)). Each message starts with the default's JSON Pointer, such as `/actions/0/inputs/1/default`.

When a check returns a message, the whole output is an error, as for output that fails the schema. The app draws an error card and none of the output. When the user presses the button, the app's main process checks the action id and preset input again, against the latest validated `describe`. If the action is gone or the input no longer fits its fields, main returns `STALE` and never calls `run` ([ADR-0061](../docs/flow/adr/0061-protocol-version-1-gains-page-actions-preset-input.md) clause 8).

Each `fixtures/v1/valid/targets.*.json` and `fixtures/v1/invalid/targets.*.json` file holds a `describe`, a `place` and `actions`. `test/unit/protocolSchemas.test.ts` runs `actionTargetErrors` on each one. It expects no message for a valid fixture and at least one for an invalid fixture.

### Page actions

A `repo.page` or `nav.page` view's `status` matches `page-status.schema.json`. It is the version 1 `status` with two changes: `actions` holds up to 8 items, in place of 2, and a `list` item may carry a [target](#list-item-targets). Each action has the same shape as a card action, with the same four [target shapes](#the-run-target). The app draws page actions as buttons above the page's primitives ([ADR-0062](../docs/flow/adr/0062-the-repo-card-slot-shows-waiting-then-recently-fai.md) clause 7).

A `repo.card` view's `status` still matches `status.schema.json`, which keeps the limit of 2. A card output with 3 actions fails, even if the same plugin's page may show more ([ADR-0061](../docs/flow/adr/0061-protocol-version-1-gains-page-actions-preset-input.md) clause 2). `fixtures/v1/valid/page-status.eight-actions.json` shows a page with 8 actions.

### Preset input on a run target

A `run` target may carry `input`, an object of values keyed by the action's input ids, such as `{ "run": "build", "input": { "target": "release" } }`. The app fills the action's form with these values and shows them as read-only text, so one button can start the action with a fixed choice ([ADR-0062](../docs/flow/adr/0062-the-repo-card-slot-shows-waiting-then-recently-fai.md) clause 8).

The schema checks the shape of `input`:

- `input` is an object.
- Each value is a string, number or boolean. An object or array as a value fails.
- A `page` target's `input` follows the stricter [page input](#page-target-with-input) rules instead.

`validate.mjs` checks the rest against the approved `describe`, as [Cross-describe checks](#cross-describe-checks) explains ([ADR-0061](../docs/flow/adr/0061-protocol-version-1-gains-page-actions-preset-input.md) clause 5):

- Each key names an input field of the named action.
- Each value has the type of its field.
- A value for a `select` field is one of its options.

`fixtures/v1/valid/status.run-preset-input.json` shows a preset input.

### Page target with input

A `page` target may carry `input`, an object of strings that tells the page what to show, such as `{ "page": "task", "input": { "task": "t-1" } }`. It works in every place an action appears: a card status, a page status and a `done` event's next steps ([ADR-0066](../docs/flow/adr/0066-a-version-1-page-target-may-carry-input-of-at-most.md)).

The schema checks these limits ([ADR-0066](../docs/flow/adr/0066-a-version-1-page-target-may-carry-input-of-at-most.md) clause 4):

- `input` is an object with at most 8 keys. An empty object is allowed and counts as no input.
- Each key matches the id pattern `^[a-z0-9][a-z0-9-]*$`, at most 64 characters.
- Each value is a string of at most 200 characters. A number, boolean, object or array fails.

`schemas/v1/pageInput.schema.json` holds these limits, and no other file repeats them. Its `$defs.pageTarget` is the page target shape, and `$defs.pageInput` is the `input` object. The version 1 `status.schema.json` takes its page branch from `$defs.pageTarget` by `$ref`, so `page-status.schema.json` and `events.schema.json` get it too. The file as a whole also validates one page target, so `fixtures/v1/` holds `pageInput.*.json` fixtures of its own.

The schema checks only the shape. ADR-0066 clause 6 also requires each key to be one of the [page inputs](#page-inputs-in-describe) that the named page declares, and the page's kind to fit the place the target appears. The [cross-describe checks](#cross-describe-checks) enforce this, and the `fixtures/v1/invalid/targets.page-input-*.json` files show an undeclared key and a page kind that doesn't fit its place.

A version 0 plugin may use only `{ "page": id }`. A version 0 page target with `input` fails the version 0 schema ([ADR-0066](../docs/flow/adr/0066-a-version-1-page-target-may-carry-input-of-at-most.md) clause 3).

`fixtures/v1/valid/status.page-input.json`, `page-status.page-input.json` and `events.done-page-input.json` each show a page target with input. The `fixtures/v1/invalid/pageInput.*.json` files each break one limit, and `fixtures/invalid/status.page-input.json` shows the version 0 refusal.

### Page inputs in describe

In a version 1 `describe`, a `repo.page` or `nav.page` contribution may carry `inputs`, an array of the input keys a page target may give that page, such as `["task"]`. Each key matches the id pattern `^[a-z0-9][a-z0-9-]*$`, at most 64 characters. A page without `inputs` declares none. Any other kind with `inputs` fails the schema, and so does a version 0 contribution with `inputs` ([ADR-0066](../docs/flow/adr/0066-a-version-1-page-target-may-carry-input-of-at-most.md) clause 5).

`fixtures/v1/valid/describe.page-inputs.json` shows `inputs` on a `repo.page` and a `nav.page`, and `fixtures/v1/invalid/describe.page-input-bad-key.json` shows a key outside the id pattern.

### List item targets

In version 1, a `list` item may carry `target`, so the user can open a page or start an action from that row. The target takes one of the four [target shapes](#the-run-target), such as `{ "title": "Fix the login bug", "target": { "page": "task", "input": { "task": "t-1" } } }` ([ADR-0068](../docs/flow/adr/0068-a-version-1-list-item-may-carry-an-action-target-o.md) clause 1). An item without `target` stays as it is.

A list item target is allowed in these places:

- **A page status.** A list in a `repo.page` or `nav.page` view's `status`, which matches `page-status.schema.json`.
- **Job content.** A list in a thread message's `body`, which reaches the app in a `message` event.

These places refuse it:

- **The card slot.** A list in a `repo.card` view's `status`, which matches `status.schema.json` and keeps the version 0 list. A view that backs both a card and a page takes the card schema, so it can't use list item targets either.
- **Version 0.** Any version 0 output, because the version 0 list allows no `target`.

`schemas/v1/list.schema.json` holds the version 1 list. It takes every version 0 field from `v0/list.schema.json` by `$ref`, and its `$defs.target` takes the page branch from `pageInput.schema.json` and the run branches from the action target in `status.schema.json`.

The schema checks only the shape. A list item target also gets every [cross-describe check](#cross-describe-checks) that an action target gets: a `run` id must name a declared action whose scope fits the place, a preset `input` must fit that action's fields, and a page `input` must pass `checkPageInput` ([ADR-0068](../docs/flow/adr/0068-a-version-1-list-item-may-carry-an-action-target-o.md) clause 2). The place is `"repo"` for a `repo.page` status or a repo job's thread, and `"none"` for a `nav.page` status or a no-repo job's thread. `listTargetErrors` runs these checks, and any message makes the whole output an error. When the app holds no `describe` for a job, for example one resumed at launch, it can't check a message's list item targets, so it drops them and keeps the rows.

`fixtures/v1/valid/page-status.list-targets-repo.json`, `page-status.list-targets-nav.json` and `events.message-list-targets.json` each show the four shapes and a row without a target, backed by `describe.list-targets.json`. `fixtures/v1/invalid/status.list-target.json` shows the card refusal, `fixtures/v1/invalid/list.page-number.json` a malformed target, and `fixtures/invalid/status.list-target.json` the version 0 refusal.

### List group collapsed

In version 1, a `list` group may carry `collapsed`, an optional boolean. An absent flag means `false`. When a group with a `title` sets `collapsed: true`, the app first draws it folded, showing only its title and item count ([ADR-0072](../docs/flow/adr/0072-a-version-1-list-group-may-set-collapsed-true-only.md)). For example, `{ "title": "Done", "collapsed": true, "items": [...] }` starts folded.

The flag is ignored on a group with no title: the app always draws such a group open, because only a labelled group has a title the user can press to fold or unfold it. The flag only picks how a labelled group starts. Once the user folds or unfolds the group, the app keeps that choice until it relaunches, even if a later `status` changes `collapsed`.

The flag goes in the same places as a [list item target](#list-item-targets): a `repo.page` or `nav.page` status and a thread message's body. A `repo.card` list and every version 0 list refuse it, because they use the version 0 list. Any value other than `true` or `false` fails the schema.

`fixtures/v1/valid/page-status.list-group-collapsed.json` shows a `Done` group with `collapsed: true`, and `fixtures/v1/invalid/page-status.list-group-collapsed-not-boolean.json` shows the string `"true"`.

### Next steps on done

A `done` event may carry `nextSteps`, an array of up to 3 actions, each with a `label` and a `target` in one of the four [target shapes](#the-run-target). The app draws them as buttons under the job's result, so the user can start the next job from there ([ADR-0062](../docs/flow/adr/0062-the-repo-card-slot-shows-waiting-then-recently-fai.md) clause 7). A `run` id in a repo job's next steps needs `repo` scope, and one in a no-repo job's next steps needs `none` ([ADR-0061](../docs/flow/adr/0061-protocol-version-1-gains-page-actions-preset-input.md) clause 4). `validate.mjs` checks this and any preset input against the approved `describe`, as [Cross-describe checks](#cross-describe-checks) explains.

Only a `done` event takes `nextSteps`. The field on any other kind fails the schema. `fixtures/v1/valid/events.done-next-steps.json` shows a `done` event with three next steps.

### Select defaults

An action's `select` input may take a `default`. It is a string, and the form shows that option selected when it opens. For example, `{ "id": "target", "label": "Target", "type": "select", "options": ["debug", "release"], "default": "release" }` starts at `release`. Any other input type with a `default` fails the schema. Settings fields take no `default`.

The `default` must also be one of the field's `options` ([ADR-0061](../docs/flow/adr/0061-protocol-version-1-gains-page-actions-preset-input.md) clause 6). The schema checks only that it is a string. `describeErrors` in `validate.mjs` checks that it is one of the options ([Cross-describe checks](#cross-describe-checks)). When that check fails, the `describe` is an error, as for one that fails the schema. `fixtures/v1/valid/describe.select-default.json` shows a select default, and `fixtures/v1/invalid/describe.select-default-not-option.json` shows one outside its options.

### Status in version 1

Besides the run target, a version 1 `status` allows `protocolVersion` of exactly `1` and an optional `openDecisions` array. Each entry is an object with two required keys, and no others:

- **`jobId`**: the id of a job waiting for an answer, matching `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`.
- **`decision`**: the [decision](#decision) the job waits on.

When your plugin needs setup before it can work, such as a CLI login, report it in your own `status` output. Show a `badge` with tone `warning` and a `list` item whose title names the fix, such as `Run gh auth login`. The app runs no setup or health check when the user enables a plugin, so your `status` output is the only place your plugin reports its setup needs ([ADR-0057](../docs/flow/adr/0057-job-calls-go-through-the-one-runner-in-their-own-s.md) clause 13). `fixtures/v1/valid/status.setup-needed.json` shows the pattern.

### Decision

A question that a job asks the user, answered by picking one option.

| Field | Required | Rule |
| --- | --- | --- |
| `type` | yes | Exactly `decision`. |
| `id` | yes | Matches `^[a-z0-9][a-z0-9-]*$`, at most 64 characters. |
| `title` | yes | Not empty. Plain text. |
| `summary` | yes | Markdown in the same subset as `document`. |
| `options` | yes | At least one `{ "id", "label" }` object, with unique ids in the `id` pattern and a non-empty label. The first option is the main choice. |
| `discards` | no | Option ids that throw work away, so the user confirms one before the app sends it. |
| `requiresNotes` | no | Option ids that need the user's notes before they can be sent. |
| `detail` | no | A `document` primitive with more detail. |
| `jobName` | no | The name of the job that asks. |

The schema doesn't check that `discards` and `requiresNotes` name ids from `options`. [ADR-0058](../docs/flow/adr/0058-decision-progress-and-thread-render-as-fixed-app-c.md) clause 6 sets how the app draws the options.

### Progress

How far a job has got.

| Field | Required | Rule |
| --- | --- | --- |
| `type` | yes | Exactly `progress`. |
| `phase` | yes | A label for the current step. |
| `fraction` | no | A number from 0 to 1, both included. |
| `lines` | no | Log lines, as strings. |

### Thread

A job's conversation between the plugin and the user.

| Field | Required | Rule |
| --- | --- | --- |
| `type` | yes | Exactly `thread`. |
| `id` | yes | A non-empty string. |
| `acceptsText` | yes | `true` when the app shows a reply box. |
| `messages` | yes | The messages, oldest first. May be empty. |

Each message has four required fields, and no others:

- **`id`**: a non-empty string.
- **`from`**: `plugin` or `user`.
- **`time`**: an ISO 8601 date and time with seconds and a zone, such as `2026-12-06T10:00:00Z` or `2026-12-06T10:00:00.250+01:00`. The schema refuses a month, day, hour, minute, second or zone offset out of range, and a day past the end of its month. It doesn't check leap years, so it accepts 29 February in any year.
- **`body`**: a list of primitives. Each is one of the seven version 0 primitives, a `decision` or a `progress`. A `list` item in a body may carry a [target](#list-item-targets). A body never holds another `thread` ([ADR-0058](../docs/flow/adr/0058-decision-progress-and-thread-render-as-fixed-app-c.md) clause 10).

### Job verbs

A version 1 plugin answers five more verbs, which start and follow jobs: `run`, `events`, `cancel`, `answer` and `message`. The app never sends them to a version 0 plugin ([ADR-0055](../docs/flow/adr/0055-protocol-version-1-lives-in-protocol-beside-an-unc.md) clause 7). Each call follows the [exit code and output](#exit-code-and-output) rules of the version 0 verbs, except that `events` prints one JSON object per line.

The job lives with the plugin. The plugin keeps its state, events, log lines, decisions and thread, and the app holds them only in memory for the session ([ADR-0057](../docs/flow/adr/0057-job-calls-go-through-the-one-runner-in-their-own-s.md) clause 5). Every job verb follows these rules:

- **Thread id.** A job's thread id equals its job id. The `id` of the job's `thread` primitive is the job id, and `message --thread <id>` takes the job id.
- **Detached work.** A `run` or `answer` call must start its long-running work in its own detached process and then return. The call itself still has to finish within the time limit.
- **Limits.** When a call runs past the time limit or the output cap, the app kills only the call's own child process and never a process group. A detached process that the plugin started keeps running.
- **No signals.** The app never signals the plugin's detached process, and stores no process id for it ([ADR-0057](../docs/flow/adr/0057-job-calls-go-through-the-one-runner-in-their-own-s.md) clause 4). To stop a job, the app calls `cancel`.

### `run`

```
<command> run <action> [--repo <realpath>] [--input <json>]
```

Starts a job for one of the plugin's declared actions. `<action>` is the action's `id`. For an action with `repo` scope, the app adds `--repo` with the repo's real path from the latest scan. For an action with inputs, the app adds `--input` with the user's form values as one JSON object keyed by input id. Each value is one argv element ([ADR-0057](../docs/flow/adr/0057-job-calls-go-through-the-one-runner-in-their-own-s.md) clause 17).

The output matches `run.schema.json`: `protocolVersion` exactly `1` and `jobId`, and no other keys. `jobId` matches `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`. `run.schema.json` holds the only copy of this pattern, and every other schema that takes a job id refers to it. The app treats the job id as data and never builds a file path from it ([ADR-0056](../docs/flow/adr/0056-records-of-jobs-the-user-started-live-in-a-third-a.md) clause 9).

### `events`

```
<command> events --job <id> --after <seq>
```

Prints the job's events whose `seq` is greater than `<seq>`, oldest first, one JSON object per line. `--after 0` asks for every event. When no event is newer, the plugin prints nothing and exits with code 0.

Each line matches `events.schema.json`. Every event has these fields:

| Field | Rule |
| --- | --- |
| `seq` | An integer of 1 or more. Each event of a job has a higher `seq` than the one before. |
| `time` | An ISO 8601 date and time, with the same rule as a [thread](#thread) message's `time`. |
| `jobId` | The job's id, in the `run` pattern. |
| `kind` | Exactly one of the five kinds below. |

Each kind adds its own payload fields, and an event holds no payload fields of another kind:

| `kind` | Payload | Meaning |
| --- | --- | --- |
| `progress` | `phase`, and an optional `fraction` from 0 to 1 | How far the job has got. |
| `log` | `line`, a string with no line break | One log line. |
| `decision` | `decision`, a [decision](#decision) primitive | The job waits for the user's answer. |
| `message` | `message`, one thread message with the fields that [thread](#thread) lists | A new message in the job's thread. |
| `done` | `outcome`: `done`, `failed` or `cancelled`. `summary`: a string. Optional [`nextSteps`](#next-steps-on-done): up to 3 actions. | The job has finished. |

The app asks for events after the highest `seq` it has applied. It drops any event whose `seq` is not higher, and any event for another job ([ADR-0057](../docs/flow/adr/0057-job-calls-go-through-the-one-runner-in-their-own-s.md) clause 16).

`events` is the one plugin call that the app makes on a timer, while a job the user started is running or cancelling. It calls once a second while the job's page or card is visible, and every 15 seconds otherwise. It stops at a `decision` event and at a `done` event ([ADR-0057](../docs/flow/adr/0057-job-calls-go-through-the-one-runner-in-their-own-s.md) clauses 7 and 9).

### `cancel`

```
<command> cancel --job <id>
```

Asks the plugin to stop a job. The app calls it only for an action declared `cancellable`, after the user confirms ([ADR-0058](../docs/flow/adr/0058-decision-progress-and-thread-render-as-fixed-app-c.md) clause 8). The plugin stops its own detached process.

The output matches `cancel.schema.json`: `protocolVersion` exactly `1` and `state`, and no other keys. `state` is `cancelling` when the job is still stopping, or `cancelled` when it has stopped. A job that is still cancelling ends with a `done` event.

### `answer`

```
<command> answer --job <id> --decision <id> --choice <x> [--notes <text>]
```

Sends the user's answer to a decision. `--decision` names the job's latest open decision, `--choice` is the `id` of the option the user picked, and `--notes` holds the user's notes, when there are any, as one argv element. The plugin starts the rest of the job in its own detached process and returns. The app then polls `events` again.

The output matches `answer.schema.json`: exactly `{ "protocolVersion": 1 }`, with no other keys.

### `message`

```
<command> message --thread <id> --text <text>
```

Sends the user's reply in a job's thread. `<id>` is the job id, and `--text` holds the reply as one argv element. The app sends `message` only for a thread with `acceptsText: true`. The plugin reports the reply, and anything it says back, as `message` events.

The output matches `message.schema.json`: exactly `{ "protocolVersion": 1 }`, with no other keys.

## Changing the protocol

When a change makes a fixture that used to pass now fail, or removes a field, it is a breaking change. It must do both of these ([ADR-0046](../docs/flow/adr/0046-plugin-protocol-version-0-lives-in-protocol-as-the.md) clause 8):

1. Add a new version to `supported` in `version.json`, with its own schema set beside the existing ones. Existing versions and their schemas stay as they are. The app and `plugin-check` accept the version only after you also change these files:
   - **New schemas.** Each verb schema with a `protocolVersion` property sets it to a `const` of the new number.
   - **`protocol/validate.mjs`.** `loadProtocolSchemas` returns the new set under its number.
   - **`protocol/validate.d.mts`.** The `ProtocolVersion` type includes the number.
   - **`src/main/plugins/protocolSchemas.ts`.** The app's bundled schema map holds the new set under its number.
   - **`src/main/persistence/settingsStore.ts`.** `isPluginRecord` and the read that normalizes plugin records keep a stored `protocolVersion` of the new number.
2. Add a note to the changelog below that names the version and says what an existing plugin must change.

A change that only accepts more, such as a new optional field, keeps the version. A reviewer decides whether a change breaks compatibility.

## Changelog

### Version 1 additions

These additions only accept more, so they stay in version 1 and `version.json` still lists `0` and `1` ([ADR-0061](../docs/flow/adr/0061-protocol-version-1-gains-page-actions-preset-input.md) clause 1). Every version 1 fixture that passed before still passes.

- **Page actions.** A `repo.page` or `nav.page` status may hold up to 8 actions, through the new `page-status.schema.json`. A card keeps its limit of 2. Version 1 plugins whose pages show 2 actions or fewer are unaffected. See [Page actions](#page-actions).
- **Preset input.** A `run` target may carry an `input` object of string, number and boolean values. Version 1 plugins whose targets have no `input` are unaffected. See [Preset input on a run target](#preset-input-on-a-run-target).
- **Done next steps.** A `done` event may carry up to 3 `nextSteps` actions. Version 1 plugins whose `done` events have no `nextSteps` are unaffected. See [Next steps on done](#next-steps-on-done).
- **Select defaults.** A `select` action input may carry a string `default`. Version 1 plugins whose inputs have no `default` are unaffected. See [Select defaults](#select-defaults).
- **Page input.** A `page` target may carry an `input` object of at most 8 string values, and a `repo.page` or `nav.page` contribution may declare `inputs` ([ADR-0066](../docs/flow/adr/0066-a-version-1-page-target-may-carry-input-of-at-most.md)). Version 1 plugins whose page targets have no `input` and whose pages declare no `inputs` are unaffected. See [Page target with input](#page-target-with-input) and [Page inputs in describe](#page-inputs-in-describe).
- **List item targets.** A `list` item on a `repo.page` or `nav.page` status, or in a thread message's body, may carry a `target` in one of the four target shapes, and `validate.mjs` adds `listTargetErrors` to check it against the approved `describe` ([ADR-0068](../docs/flow/adr/0068-a-version-1-list-item-may-carry-an-action-target-o.md)). A `repo.card` list and every version 0 list still refuse `target`. Version 1 plugins whose list items have no `target` are unaffected. See [List item targets](#list-item-targets).
- **List group collapsed.** A `list` group on a `repo.page` or `nav.page` status, or in a thread message's body, may carry a boolean `collapsed`, so a labelled group starts folded ([ADR-0072](../docs/flow/adr/0072-a-version-1-list-group-may-set-collapsed-true-only.md)). A group with no title ignores it. Version 1 plugins without the flag are unaffected. See [List group collapsed](#list-group-collapsed).
- **`--input` on `status`.** The app passes accepted page input to `status` as `--input <json>`, one argv element after `--view` and any `--repo` ([ADR-0067](../docs/flow/adr/0067-accepted-page-input-reaches-a-version-1-plugin-s-s.md)). Plugins that declare no page `inputs` never get it, and neither do version 0 plugins. `plugin-check` runs each page with `inputs` once without `--input` and once with every declared key. See [`status`](#status).

One more addition tightens a rule. `validate.mjs` now exports `actionTargetErrors` and `describeErrors`, which check run targets, preset input and select defaults against the approved `describe`. A `nav.page` run target now needs an action with `none` scope. This still ships as version 1 because a `repo` scope action needs a repo, and a `nav.page` has none to give it ([ADR-0061](../docs/flow/adr/0061-protocol-version-1-gains-page-actions-preset-input.md) clause 4). Version 1 plugins whose run targets name declared actions of the scope their place needs are unaffected. The checks on preset input and select defaults touch only the new fields above. See [Cross-describe checks](#cross-describe-checks).

### Version 1

Version 1 adds jobs: work that a plugin runs in its own detached process after the call that starts it returns ([ADR-0055](../docs/flow/adr/0055-protocol-version-1-lives-in-protocol-beside-an-unc.md)).

- **Verbs.** `run`, `events`, `cancel`, `answer` and `message`. See [Job verbs](#job-verbs).
- **Primitives.** `decision`, `progress` and `thread`.
- **Describe.** An optional `actions` array. See [Actions in describe](#actions-in-describe).
- **Status.** The `run` target and an optional `openDecisions` array. See [The run target](#the-run-target).

Version 0 plugins keep working unchanged. The version 0 schemas and fixtures keep their paths and rules, every version 0 fixture still passes or fails as before, and the app checks each plugin only against the version its `describe` declares. A version 0 plugin gets only `describe` and `status`, so it needs no change.

### Version 0

The first version, with the `describe` and `status` verbs and seven primitives.
