# Repo Dashboard plugin protocol

This is the protocol between Repo Dashboard and its plugins, in version 0 and in [version 1](#version-1). `protocol/version.json` lists the supported versions in `supported`, and no other file defines them. The protocol version is separate from the app version in `package.json` ([ADR-0046](../docs/flow/adr/0046-plugin-protocol-version-0-lives-in-protocol-as-the.md)).

A plugin is any executable that answers two verbs, `describe` and `status`, as a short-lived process that prints one JSON value. A plugin returns data, never UI. The app draws that data with its own components ([ADR-0049](../docs/flow/adr/0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md)).

The JSON Schemas in `schemas/` are the contract. Where this prose and a schema disagree, the schema wins. `validate.mjs` checks output against them, and ADR-0046 clause 4 makes it the one validator for both the app and `plugin-check`.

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
| `fixtures/v1/valid/`, `fixtures/v1/invalid/` | Example version 1 outputs that must pass or fail their schema. |
| `validate.mjs` | The validator. It imports only Node built-ins. |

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

## Exit code and output

- **Success.** The plugin exits with code 0 and prints exactly one JSON value on stdout, which matches the verb's schema.
- **Failure.** A non-zero exit code is an error, and so is stdout that isn't JSON or JSON that fails the schema. The app then draws an error card in place of the view and draws none of the output.
- **Limits.** The app kills a run that takes more than 10 seconds, or that prints more than 1,048,576 bytes on stdout and stderr combined, and treats it as an error ([ADR-0047](../docs/flow/adr/0047-plugins-are-added-only-by-hand-start-disabled-run-.md) clause 10).
- **stderr.** Free text for people. The app shows at most 4096 characters of it, as plain text in the error card.

Treat every run as independent. The app calls `describe` and `status` only at launch, on Refresh and when you open one of the plugin's pages, never on a timer ([ADR-0047](../docs/flow/adr/0047-plugins-are-added-only-by-hand-start-disabled-run-.md) clause 13). The one call the app makes on a timer is version 1's [`events`](#events), for a job you started while it runs ([ADR-0057](../docs/flow/adr/0057-job-calls-go-through-the-one-runner-in-their-own-s.md) clause 7).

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

The version 1 schema set is every version 0 file, with each file in `schemas/v1/` taking the place of the version 0 file of the same name. So in version 1, `describe.schema.json` and `status.schema.json` are the files in `schemas/v1/`, the seven version 0 primitives are unchanged, and `manifest.schema.json` checks a manifest against the version 1 describe. The set also holds the version 0 describe under the name `v0/describe.schema.json`, and the version 1 describe takes every version 0 field from it by `$ref`. Fixture names follow the version 0 rule, under `fixtures/v1/`.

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
- **`inputs`**: form fields the user fills in before the job starts. Each follows the [settings field](#settings-fields) rules, and ids are unique within the action.
- **`confirm`**: text the app shows for confirmation before it starts the job.
- **`cancellable`**: `true` when the app may offer Cancel for a running job.
- **`acceptsText`**: `true` when the job takes typed replies. The reply box itself follows the `acceptsText` of the job's [thread](#thread).
- **`sample`**: `true` on the action that `plugin-check` runs to test the plugin's jobs ([ADR-0055](../docs/flow/adr/0055-protocol-version-1-lives-in-protocol-beside-an-unc.md) clause 8).

`fixtures/v1/valid/describe.actions.json` shows every field.

### The run target

In version 1, a `status` action's `target` holds exactly one key: `page`, as in version 0, or `run`. `{ "run": "<action id>" }` starts the action with that id. Both ids match `^[a-z0-9][a-z0-9-]*$`. A target with both keys, with neither or with any other key fails the schema, such as `{ "url": "https://example.com" }`. A card still shows at most two actions.

The schema checks only the shape. A `run` id must also name an action with `repo` scope in the same plugin's `describe` ([ADR-0058](../docs/flow/adr/0058-decision-progress-and-thread-render-as-fixed-app-c.md) clause 3). The schema can't check this, so the app checks it against the plugin's latest `describe` and shows an error card when it fails.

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
- **`body`**: a list of primitives. Each is one of the seven version 0 primitives, a `decision` or a `progress`. A body never holds another `thread` ([ADR-0058](../docs/flow/adr/0058-decision-progress-and-thread-render-as-fixed-app-c.md) clause 10).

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
| `done` | `outcome`, one of `done`, `failed` and `cancelled`, and `summary`, a string | The job has finished. |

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

### Version 1

Version 1 adds jobs: work that a plugin runs in its own detached process after the call that starts it returns ([ADR-0055](../docs/flow/adr/0055-protocol-version-1-lives-in-protocol-beside-an-unc.md)).

- **Verbs.** `run`, `events`, `cancel`, `answer` and `message`. See [Job verbs](#job-verbs).
- **Primitives.** `decision`, `progress` and `thread`.
- **Describe.** An optional `actions` array. See [Actions in describe](#actions-in-describe).
- **Status.** The `run` target and an optional `openDecisions` array. See [The run target](#the-run-target).

Version 0 plugins keep working unchanged. The version 0 schemas and fixtures keep their paths and rules, every version 0 fixture still passes or fails as before, and the app checks each plugin only against the version its `describe` declares. A version 0 plugin gets only `describe` and `status`, so it needs no change.

### Version 0

The first version, with the `describe` and `status` verbs and seven primitives.
