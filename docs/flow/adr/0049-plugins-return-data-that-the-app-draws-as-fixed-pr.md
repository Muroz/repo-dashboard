---
status: accepted
date: 2026-12-05
applies-to: [src/renderer/plugins/**, src/main/plugins/**, src/renderer/components/fetchHelpBlocks.ts]
relations:
  - kind: related-to
    adr: ADR-0017
  - kind: related-to
    adr: ADR-0019
  - kind: related-to
    adr: ADR-0038
  - kind: related-to
    adr: ADR-0041
  - kind: related-to
    adr: ADR-0042
  - kind: related-to
    adr: ADR-0046
  - kind: related-to
    adr: ADR-0047
  - kind: amended-by
    adr: ADR-0058
    clauses: [1, 9, 11]
  - kind: amended-by
    adr: ADR-0060
    clauses: [13]
  - kind: amended-by
    adr: ADR-0061
    clauses: [11]
  - kind: amended-by
    adr: ADR-0062
    clauses: [9]
  - kind: related-to
    adr: ADR-0059
  - kind: related-to
    adr: ADR-0066
    clauses: [14]
  - kind: amended-by
    adr: ADR-0068
    clauses: [1]
  - kind: related-to
    adr: ADR-0070
  - kind: related-to
    adr: ADR-0071
  - kind: related-to
    adr: ADR-0072
---

# Plugins return data that the app draws as fixed primitives with its own components, as plain text except a restricted Markdown and strict Mermaid document

## Context
R-102 to R-111 (feedback items 7 to 10, and owner answers 4 to 6) let plugins appear on cards, pages, the nav and Settings. Plugin strings may echo hostile repo content such as commit messages. Without a decision, a contributor could render plugin HTML, use a full Markdown library, open a link straight from the renderer, fetch Mermaid or render HTML labels, or let a plugin's badge resize a card in breach of ADR-0019. Each of these turns plugin output into script injection, network access or layout shift.

## Decision
1. Plugin views render only through components under `src/renderer/plugins/`, which a task will create, with one component per primitive (badge, stats, list, table, code, diff, document). They take colours, spacing and type from semantic tokens (enforced by `pnpm run lint:styles` and `pnpm run lint:vars`).
2. No file under `src/renderer/plugins/` uses `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML` or `insertAdjacentHTML`. The one exception is `src/renderer/plugins/MermaidBlock.tsx`, which a task will create, inserting the SVG that Mermaid returns (enforced by a new rule in `scripts/check-renderer-boundaries.mts` that reads the parsed TSX, run as `pnpm run lint:renderer`).
3. Every plugin string is rendered as a React text child, never as markup, except Markdown inside a document primitive.
4. Document Markdown is parsed by `src/renderer/plugins/documentBlocks.ts`, which a task will create on top of `src/renderer/components/fetchHelpBlocks.ts`. It supports only headings, paragraphs, lists, code blocks, tables, bold, italics, block quotes, links and mermaid code blocks. Raw HTML becomes text and images are dropped (enforced by `test/unit/pluginDocumentBlocks.test.ts`, which a task will create, with hostile-HTML and image rows).
5. No Markdown package is added as a dependency (enforced by `scripts/check-forbidden-deps.mts`).
6. A plugin link opens only through `src/main/plugins/openPluginLink.ts`, which a task will create. It refuses any scheme other than `https:`, shows a main-process confirmation with the full URL, and calls `shell.openExternal` only after the user confirms (enforced by `test/unit/openPluginLink.test.ts`, which a task will create). The renderer never calls `window.open` or `shell` for it (enforced by `scripts/check-renderer-boundaries.mts`).
7. Mermaid is a bundled dependency imported only by `src/renderer/plugins/MermaidBlock.tsx`, and is never loaded from a URL (enforced by `scripts/check-renderer-boundaries.mts`). It is initialised with `securityLevel: 'strict'`, `htmlLabels: false` and theme variables read from the design tokens (enforced by `test/unit/mermaidBlock.test.tsx`, which a task will create).
8. A Mermaid parse failure shows the block's source as a code primitive in place of the diagram.
9. Each card reserves one `repo.card` slot whose height comes from a token. The slot shows on every card while at least one enabled plugin declares a `repo.card` contribution, and is empty when none applies. It shows the first applicable plugin's badge, at most two actions, and a +N control for the others. Data, errors and loading never change its height (enforced by `e2e/layoutShift.spec.ts` with the example plugin enabled).
10. The slot appears or disappears only when the user enables or disables a plugin in Settings. A plugin that a hash change disables keeps its slot space and shows the `NEEDS_REVIEW` error card until the next launch.
11. In phase 1, a `repo.card` action's only valid target is a `repo.page` or `nav.page` id from the same plugin's `describe`. Any other target fails validation (enforced by `test/unit/protocolSchemas.test.ts`, which ADR-0046's task creates, with an invalid fixture per other target).
12. Phase 1 schemas define no secret field type for `settings.section` (enforced by `test/unit/protocolSchemas.test.ts`, which ADR-0046's task creates). Field values are stored in the settings JSON file through `src/main/persistence/settingsStore.ts` (enforced by `src/main/persistence/settingsStore.test.ts`).
13. A `when` rule lists bare file names with no `/`. It is matched only against the scanner's `fs.readdir` names for the repo's top folder, as ADR-0041 clause 8 does, and never reads a file's contents (enforced by `test/unit/pluginRegistry.test.ts`, which ADR-0047's task creates).
14. Identifiers: the renderer opens a plugin page by plugin path, page id and repo realpath. Main re-checks all three against the stored plugins, the latest `describe` and the latest scan. When any no longer matches, it returns `STALE` without spawning (enforced by `test/unit/pluginRunner.test.ts`, which ADR-0047's task creates).
15. Test files: the task that creates `src/renderer/plugins/documentBlocks.ts` also creates `test/unit/pluginDocumentBlocks.test.ts`, the task that creates `src/main/plugins/openPluginLink.ts` also creates `test/unit/openPluginLink.test.ts`, and the task that creates `src/renderer/plugins/MermaidBlock.tsx` also creates `test/unit/mermaidBlock.test.tsx`. None of these tasks is done until its test file runs in `pnpm test` (enforced by `pnpm test`).
16. Trust: every value a plugin returns is hostile, including URLs, Markdown, Mermaid source and table cells. It reaches the user only as text, as restricted Markdown, as a strict Mermaid SVG, or as an https URL the user confirmed. The app's components, tokens and bundled Mermaid are trusted.

## Consequences
Plugins look native, follow both themes, and can't inject script, load remote content or shift card layout. Plugin authors get only the fixed primitives, and a new kind of view means a protocol change plus a new component. The app takes on the ongoing work of maintaining the Markdown subset and keeping Mermaid in strict mode.
