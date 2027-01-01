---
status: accepted
date: 2026-12-31
applies-to: [protocol/**, src/renderer/plugins/**, src/renderer/store/pluginListFoldStore.ts, scripts/check-renderer-boundaries.mts, test/unit/pluginList.test.tsx]
relations:
  - kind: related-to
    adr: ADR-0049
  - kind: related-to
    adr: ADR-0055
  - kind: related-to
    adr: ADR-0061
  - kind: related-to
    adr: ADR-0065
  - kind: related-to
    adr: ADR-0071
  - kind: related-to
    adr: ADR-0076
---

# A version 1 list group may set collapsed: true, only a labelled group folds, and the user's fold lives only in renderer memory for the session

## Context
R-191 adds an optional `collapsed` flag to a list group in protocol version 1. It needs a schema, fixtures, a SPEC.md section and a changelog entry. The schema description and SPEC.md must say `collapsed` is ignored on a group with no title. Version 1 plugins that don't use the flag must keep working unchanged.

R-192 draws a labelled group with `collapsed: true` folded, with its label, an item count and a fold arrow, like the folded sections of R-165. An unlabelled group always draws open, whatever its `collapsed` value. The owner's note on the RD-215 and RD-216 conflict settles this: only a labelled list group can fold. R-192 also requires the example plugin to set the flag on one labelled group, and an e2e test that folds and unfolds that group offline. The flow-engine plugin will fold its Done group.

The owner chose to keep a user's fold or unfold in memory for the session only, reset to the plugin's value on relaunch (question 2, answer A). The repo list's folded sections are stored in the settings file (ADR-0065 clause 3), so a contributor could copy that pattern and persist plugin folds by mistake.

The group label, the flag and the items all come from the plugin and are hostile (ADR-0049 clause 16). A fold kept for a group that later disappears or is renamed needs a defined outcome. An unlabelled group has no label to show or to key a fold on, so folding it would hide its rows behind a bare arrow.

## Decision
1. `collapsed` is an optional boolean on a list group in the schemas under `protocol/schemas/v1/` only, and an absent flag means `false`. `protocol/version.json` still lists 0 and 1, the version 0 schemas don't change, and every existing valid fixture under `protocol/fixtures/v1/valid/` still passes (enforced by `test/unit/protocolSchemas.test.ts`).
2. The addition has a valid fixture under `protocol/fixtures/v1/valid/` with `collapsed: true` on a labelled group and an invalid one under `protocol/fixtures/v1/invalid/` with a non-boolean value. It also gets its own section in `protocol/SPEC.md` and a changelog entry there stating that version 1 plugins without it are unaffected. The schema's `description` of `collapsed` and the `SPEC.md` section both say the flag is ignored on a group with no title (fixtures enforced by `test/unit/protocolSchemas.test.ts`; a reviewer judges the prose).
3. For a labelled group, the list component under `src/renderer/plugins/` draws the group's label element (ADR-0071 clause 5) with one button inside it. The button shows the label, an item count the app computes from the items it received, and a fold arrow icon from `src/renderer/components/icons/`. It is in the Tab order and has the ADR-0017 clause 7 focus ring. An unlabelled group renders no fold button and no fold arrow (enforced by `test/unit/pluginList.test.tsx` and `pnpm run lint:styles`).
4. Fold state lives only in `src/renderer/store/pluginListFoldStore.ts`, which a task creates, as an in-memory map. Its key is the plugin path, view id, repo realpath (or none) and group label, and its value is the user's last fold or unfold. An unlabelled group never gets an entry.
5. Fold state is never sent to main or written to the settings, notes or jobs files. It is never kept in `localStorage` or `sessionStorage` (enforced by a case a task adds to `scripts/check-renderer-boundaries.mts`, which refuses storage APIs and IPC imports in `src/renderer/store/pluginListFoldStore.ts`).
6. A labelled group with `collapsed: true` and no store entry starts folded, and one without the flag starts open. A labelled group with an entry uses the user's choice until the app relaunches, even when a later status result changes `collapsed`. An unlabelled group always shows open, whatever its `collapsed` value (enforced by `test/unit/pluginList.test.tsx`).
7. Identifiers: a store entry whose key matches no group in the latest status result for its plugin, view and repo is ignored when rendering. A later result with a group under the same label uses that entry again. Disabling or removing a plugin deletes its entries (enforced by `test/unit/pluginList.test.tsx`).
8. Folding or unfolding a group calls no plugin and spawns nothing (enforced by `test/unit/pluginList.test.tsx`).
9. The example plugin under `protocol/examples/example-plugin/` returns one labelled list group with `collapsed: true` (enforced by `test/unit/pluginCheck.test.ts`, asserting coverage). An e2e case folds and unfolds that group offline with page clicks only.
10. Trust: the `collapsed` flag, group labels and items are hostile plugin output. The flag only picks the initial fold of a labelled group, labels render as React text children, and the displayed count never comes from a plugin field (enforced by `test/unit/pluginList.test.tsx` and `pnpm run lint:renderer`).

## Consequences
Easier:
- Plugins can tame long lists with one additive flag.
- Folding costs nothing on disk and makes no plugin call.
- The plugin's default fold is respected after every relaunch.
- Every folded group always shows a label and count, so no rows hide behind a bare arrow.

Harder:
- Users lose their plugin list folds on relaunch by design, unlike the repo list's persisted sections.
- A plugin that renames a group label loses the user's in-session fold for that group.
- A plugin that wants a folded group must give it a title. `collapsed` on an unlabelled group passes validation but does nothing.
